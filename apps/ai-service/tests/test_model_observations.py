import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4
import pytest
from psycopg import AsyncConnection, sql
from psycopg.conninfo import make_conninfo
from app.core.config import settings
from app.services.gemini_budget import BudgetedModels
from app.services.gemini_runtime import GeminiFailure
from app.services import model_observations as observations


def response():
    return SimpleNamespace(usage_metadata=SimpleNamespace(prompt_token_count=100, candidates_token_count=30,
        thoughts_token_count=10, cached_content_token_count=20, total_token_count=140), model_version='gemini-test-001')


def test_config_does_not_capture_content_system_schema_tools_or_unknown_strings():
    private = 'PRIVATE secret@example.test password'
    config = observations.safe_config({'contents':private,'config':{'system_instruction':private,
        'response_json_schema': {'description':private}, 'tools':[private], 'temperature':.3,
        'max_output_tokens':2048, 'task_type':private, 'response_mime_type':private}})
    assert private not in json.dumps(config)
    assert config['temperature'] == .3 and config['max_output_tokens'] == 2048


def test_configuration_distinguishes_declared_tool_sets_without_recording_arguments():
    config = observations.safe_config({'config':{'tools':[{'function_declarations':[
        {'name':'gmail_search','parameters':{'private':'hidden'}}, {'name':'private@example.test'}]}]}})
    assert config['declared_tools'] == ['gmail_search']
    assert 'hidden' not in json.dumps(config) and 'private@' not in json.dumps(config)


def test_tokens_missing_stay_unknown_instead_of_invented_zero():
    assert all(value is None for value in observations.token_usage(SimpleNamespace()).values())


def test_cost_unknown_without_tariff_and_model_specific_estimate(monkeypatch):
    usage = observations.token_usage(response())
    monkeypatch.setattr(settings,'AI_PRICING_VERSION','unconfigured')
    assert observations.cost_estimate(settings.GEMINI_MODEL,usage)['estimated_usd'] is None
    for key,value in {'AI_PRICING_VERSION':'test-only', 'AI_INPUT_USD_PER_MILLION':1.,
            'AI_OUTPUT_USD_PER_MILLION':4., 'AI_CACHED_INPUT_USD_PER_MILLION':.1}.items(): monkeypatch.setattr(settings,key,value)
    assert observations.cost_estimate(settings.GEMINI_MODEL,usage)['estimated_usd'] == pytest.approx(.000242)
    assert observations.cost_estimate('embedding-other',usage)['estimated_usd'] is None


@pytest.mark.asyncio
async def test_scope_is_restored_and_isolated_between_concurrent_operations():
    async def run(name):
        with observations.model_scope(name):
            await asyncio.sleep(0)
            return observations.context.get()['operation']
    assert await asyncio.gather(run('one'),run('two')) == ['one','two']
    assert observations.context.get() == {}


@pytest.mark.asyncio
async def test_failure_to_start_does_not_dispatch(monkeypatch):
    method = AsyncMock()
    monkeypatch.setattr(observations,'begin_observation', AsyncMock(side_effect=GeminiFailure('METRICS_UNAVAILABLE',True)))
    with pytest.raises(GeminiFailure): await observations.observed_call(method,'generate',{'model':'test'})
    method.assert_not_called()


@pytest.mark.asyncio
async def test_terminal_failure_does_not_discard_success_or_retry_paid_call(monkeypatch):
    result = response(); method = AsyncMock(return_value=result)
    monkeypatch.setattr(observations,'begin_observation',AsyncMock(return_value=('test', 'test')))
    monkeypatch.setattr(observations,'finish_observation',AsyncMock(side_effect=RuntimeError('secret diagnostic')))
    assert await observations.observed_call(method,'generate',{}) is result
    assert method.await_count == 1


@pytest.mark.asyncio
async def test_cancellation_records_unknown_outcome_without_second_dispatch(monkeypatch):
    method = AsyncMock(side_effect=asyncio.CancelledError)
    finish = AsyncMock()
    monkeypatch.setattr(observations,'begin_observation',AsyncMock(return_value=('test','test')))
    monkeypatch.setattr(observations,'finish_observation',finish)
    with pytest.raises(asyncio.CancelledError): await observations.observed_call(method,'embed',{})
    assert method.await_count == 1
    assert finish.call_args.args[1] == 'CANCELLED'


@pytest.mark.asyncio
@pytest.mark.skipif(os.getenv('RUN_GEMINI_BUDGET_DB')!='1',reason='PostgreSQL opt-in')
async def test_real_postgres_records_success_failure_and_shared_budget_without_private_content(monkeypatch):
    monkeypatch.setattr(settings,'GEMINI_DATA_HANDLING','no_training')
    schema = 'observations_test_'+uuid4().hex; url = settings.DATABASE_URL
    async with await AsyncConnection.connect(url) as admin:
        await admin.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))
    try:
        monkeypatch.setattr(settings,'DATABASE_URL',make_conninfo(url,options='-c search_path='+schema))
        monkeypatch.setattr(settings,'GEMINI_DAILY_REQUEST_LIMIT',2)
        root = Path(__file__).resolve().parents[2]/'api/prisma/migrations'
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            for migration in ('20261128000000_gemini_daily_budget','20261129030000_model_observations','20261129050000_gemini_circuit'):
                await conn.execute((root/migration/'migration.sql').read_text())
        # Controlled SDK, real PostgreSQL. This verifies failure mechanics, not model quality.
        class Unavailable(Exception): code=503
        provider = SimpleNamespace(generate_content=AsyncMock(side_effect=[response(),Unavailable('PRIVATE error')]))
        models = BudgetedModels(provider); execution = str(uuid4())
        with observations.model_scope('agent-reason-v1',execution_id=execution):
            await models.generate_content(model='test',contents='PRIVATE user message',config={'system_instruction':'PRIVATE memory'})
            with pytest.raises(Unavailable): await models.generate_content(model='test',contents='PRIVATE user message')
            with pytest.raises(GeminiFailure,match='LOCAL_DAILY_BUDGET'): await models.generate_content(model='test')
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            records = await (await conn.execute('SELECT "status","metadata","executionId" FROM "ModelObservation" ORDER BY "createdAt"')).fetchall()
            assert (await (await conn.execute('SELECT "calls" FROM "GeminiDailyUsage"')).fetchone())[0] == 2
        assert [r[0] for r in records] == ['RETURNED','FAILED']
        assert all(r[2] == execution for r in records)
        assert records[0][1]['input_tokens'] == 100 and records[1][1]['http_status'] == 503
        assert records[1][1]['error_code'] == 'PROVIDER_UNAVAILABLE'
        assert 'PRIVATE' not in json.dumps(records)
        assert provider.generate_content.await_count == 2
    finally:
        async with await AsyncConnection.connect(url) as admin:
            await admin.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))


def test_report_keeps_missing_token_and_cost_coverage_explicit():
    import importlib.util
    path = Path(__file__).resolve().parents[1]/'scripts/model_report.py'
    spec = importlib.util.spec_from_file_location('model_report',path); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    row = {'model':'test','operation':'generate','releaseVersion':'test','artifactHash':'x','configHash':'y','status':'STARTED','metadata':{}}
    report = module.aggregate([row])
    assert report['totals']['estimated_usd'] == {'known_sum':None,'known_samples':0,'unknown_samples':1}
    assert report['totals']['p95_ms'] is None
