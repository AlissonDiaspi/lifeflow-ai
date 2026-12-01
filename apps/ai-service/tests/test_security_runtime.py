"""Controlled security regressions; no provider requests or private user data."""
import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4
import pytest
from fastapi.testclient import TestClient
from psycopg import AsyncConnection,sql
from psycopg.conninfo import make_conninfo
from app.main import app
from app.core.config import settings
from app.core.config import Settings
from app.core.request_runtime import request_id,internal_headers
from app.services.model_observations import model_scope
from app.services.gemini_budget import BudgetedModels,reserve_request
from app.services.gemini_circuit import complete
from app.services.gemini_runtime import GeminiFailure


def test_internal_key_checked_before_body_and_browser_origin_rejected(monkeypatch):
    monkeypatch.setattr(settings,'INTERNAL_API_KEY','security-test-key')
    with TestClient(app) as client:
        assert client.post('/internal/chat/',content=b'{bad json').status_code==401
        assert client.get('/internal/status',headers={'x-internal-api-key':'security-test-key','Origin':'https://evil.test'}).status_code==403
        assert client.get('/health/live').status_code==200


def test_body_bounds_apply_before_json_validation(monkeypatch):
    monkeypatch.setattr(settings,'INTERNAL_API_KEY','security-test-key')
    with TestClient(app) as client:
        response=client.post('/internal/chat/',content=b'x'*(512*1024+1),headers={'x-internal-api-key':'security-test-key'})
        assert response.status_code==413


def test_validation_never_returns_private_values_and_request_ids_are_scoped(monkeypatch):
    monkeypatch.setattr(settings,'INTERNAL_API_KEY','security-test-key')
    identifier=str(uuid4());marker='PRIVATE_PASSWORD_NOT_FOR_LOGS'
    with TestClient(app) as client:
        response=client.post('/internal/gmail/analyze',json={'messages':marker},headers={'x-internal-api-key':'security-test-key','x-request-id':identifier})
        assert response.status_code==422 and marker not in response.text
        assert response.headers['x-request-id']==identifier
        assert client.get('/health/live',headers={'x-request-id':identifier}).headers['x-request-id']!=identifier


def test_nested_tool_headers_preserve_agent_correlation_and_restore_context():
    identifier=str(uuid4());execution=str(uuid4());token=request_id.set(identifier)
    try:
        with model_scope('agent-tool-v1',execution_id=execution):
            headers=internal_headers('synthetic-capability')
            assert headers['x-request-id']==identifier and headers['x-agent-execution-id']==execution
        assert 'x-agent-execution-id' not in internal_headers('synthetic-capability')
    finally:request_id.reset(token)


def test_configuration_hides_secret_values_and_rejects_untrusted_origins():
    from pydantic import ValidationError
    marker='PRIVATE_CONFIG_MARKER'
    arguments={'_env_file':None,'DATABASE_URL':'postgresql://synthetic:synthetic@localhost/test','INTERNAL_API_KEY':marker,'GEMINI_API_KEY':marker}
    value=Settings(**arguments)
    assert marker not in repr(value)
    with pytest.raises(ValidationError) as failure:Settings(**arguments,BACKEND_API_URL='http://user:'+marker+'@evil.test')
    assert marker not in str(failure.value)


@pytest.mark.asyncio
async def test_http_boundary_drops_trusted_cli_public_scope():
    from app.core.request_runtime import RequestRuntimeMiddleware
    from app.services.model_observations import context
    values=[]
    async def inner(scope,receive,send):
        values.append(context.get()['public_data'])
        await send({'type':'http.response.start','status':200,'headers':[]});await send({'type':'http.response.body','body':b'ok'})
    async def receive():return {'type':'http.request','body':b'','more_body':False}
    async def send(message):pass
    with model_scope('public-fixture',public_data=True):
        await RequestRuntimeMiddleware(inner)({'type':'http','path':'/health/live','method':'GET','headers':[]},receive,send)
        assert context.get()['public_data'] is True
    assert values==[False]


def test_service_key_alone_cannot_read_checkpoint_or_supply_approval_context(monkeypatch):
    monkeypatch.setattr(settings,'INTERNAL_API_KEY','security-test-key')
    with TestClient(app) as client:
        for path in ('recover-turn','abandon-turn'):
            response=client.post('/internal/chat/'+path,headers={'x-internal-api-key':'security-test-key'},
                json={'conversation_id':str(uuid4()),'request_id':str(uuid4())})
            assert response.status_code==401


@pytest.mark.asyncio
async def test_backend_authorization_must_match_checkpoint_conversation(monkeypatch):
    import httpx
    from fastapi import HTTPException
    from app.agents.gmail_tools import verify_conversation_context
    class ControlledClient:
        def __init__(self,**kwargs):pass
        async def __aenter__(self):return self
        async def __aexit__(self,*args):pass
        async def post(self,*args,**kwargs):return httpx.Response(200,json={'conversationId':'another-conversation'})
    monkeypatch.setattr('app.agents.gmail_tools.httpx.AsyncClient',ControlledClient)
    with pytest.raises(HTTPException) as failure:await verify_conversation_context('synthetic-capability',str(uuid4()))
    assert failure.value.status_code==401


@pytest.mark.asyncio
async def test_unpaid_private_data_blocked_before_any_reservation_or_dispatch(monkeypatch):
    monkeypatch.setattr(settings,'GEMINI_DATA_HANDLING','unpaid')
    reserve=AsyncMock();monkeypatch.setattr('app.services.gemini_budget.reserve_request',reserve)
    provider=SimpleNamespace(generate_content=AsyncMock(),embed_content=AsyncMock());models=BudgetedModels(provider)
    for method in (models.generate_content,models.embed_content):
        with pytest.raises(GeminiFailure,match='PRIVATE_AI_POLICY_REQUIRED'):await method(model='test',contents='Private fixture')
    reserve.assert_not_called();provider.generate_content.assert_not_called();provider.embed_content.assert_not_called()


@pytest.mark.asyncio
async def test_explicit_trusted_nonpersonal_fixture_scope_still_respects_daily_quota(monkeypatch):
    monkeypatch.setattr(settings,'GEMINI_DATA_HANDLING','unpaid')
    reserve=AsyncMock(side_effect=GeminiFailure('LOCAL_DAILY_BUDGET',True));monkeypatch.setattr('app.services.gemini_budget.reserve_request',reserve)
    provider=SimpleNamespace(generate_content=AsyncMock())
    with model_scope('synthetic-test',public_data=True):
        with pytest.raises(GeminiFailure,match='LOCAL_DAILY_BUDGET'):await BudgetedModels(provider).generate_content(model='test')
    assert reserve.await_count==1;provider.generate_content.assert_not_called()


@pytest.mark.asyncio
async def test_http_admission_is_bounded_with_concurrent_real_asgi_requests():
    from app.core.request_runtime import RequestRuntimeMiddleware,measurements
    ready=asyncio.Event();release=asyncio.Event();received=0
    async def inner(scope,receive,send):
        nonlocal received
        received+=1
        if received==4:ready.set()
        await release.wait()
        await send({'type':'http.response.start','status':200,'headers':[]})
        await send({'type':'http.response.body','body':b'ok'})
    middleware=RequestRuntimeMiddleware(inner)
    async def invoke():
        sent=[]
        async def receive():return {'type':'http.request','body':b'','more_body':False}
        async def send(value):sent.append(value)
        await middleware({'type':'http','path':'/health','method':'GET','headers':[]},receive,send)
        return sent[0]['status']
    tasks=[asyncio.create_task(invoke()) for _ in range(4)]
    try:
        await asyncio.wait_for(ready.wait(),2)
        assert await invoke()==503 and measurements['active']==4
    finally:release.set();await asyncio.gather(*tasks)
    assert measurements['active']==0


@pytest.mark.asyncio
@pytest.mark.skipif(os.getenv('RUN_GEMINI_BUDGET_DB')!='1',reason='PostgreSQL integration opt-in')
async def test_shared_circuit_blocks_without_spending_quota_and_fences_half_open_probe(monkeypatch):
    namespace='circuit_test_'+uuid4().hex;url=settings.DATABASE_URL
    async with await AsyncConnection.connect(url) as admin:await admin.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(namespace)))
    try:
        monkeypatch.setattr(settings,'DATABASE_URL',make_conninfo(url,options='-c search_path='+namespace))
        monkeypatch.setattr(settings,'GEMINI_DAILY_REQUEST_LIMIT',20)
        root=Path(__file__).resolve().parents[2]/'api/prisma/migrations'
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            for migration in ('20261128000000_gemini_daily_budget','20261129050000_gemini_circuit'):
                await conn.execute((root/migration/'migration.sql').read_text())
        first=await reserve_request(with_circuit=True);second=await reserve_request(with_circuit=True)
        await complete(first,GeminiFailure('PROVIDER_UNAVAILABLE',True,status_code=503))
        await complete(second,GeminiFailure('PROVIDER_TIMEOUT',True,status_code=504))
        outcomes=await asyncio.gather(*(reserve_request(with_circuit=True) for _ in range(8)),return_exceptions=True)
        assert all(isinstance(e,GeminiFailure) and e.code=='PROVIDER_CIRCUIT_OPEN' for e in outcomes)
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            assert (await (await conn.execute('SELECT calls FROM "GeminiDailyUsage"')).fetchone())[0]==2
            await conn.execute('UPDATE "GeminiCircuit" SET "openUntil"=NOW()-INTERVAL \'1 second\'')
        probes=await asyncio.gather(*(reserve_request(with_circuit=True) for _ in range(8)),return_exceptions=True)
        admitted=[p for p in probes if isinstance(p,dict)]
        assert len(admitted)==1
        # An old completed request cannot close the circuit/probe from a newer epoch.
        await complete(first,None)
        with pytest.raises(GeminiFailure,match='PROVIDER_CIRCUIT_OPEN'):await reserve_request(with_circuit=True)
        await complete(admitted[0],None)
        assert isinstance(await reserve_request(with_circuit=True),dict)
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            assert (await (await conn.execute('SELECT calls FROM "GeminiDailyUsage"')).fetchone())[0]==4
    finally:
        async with await AsyncConnection.connect(url) as admin:await admin.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(namespace)))
