"""Read-only final phase-10 audit. No SDK, Google API, email send or training."""
import asyncio
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'apps/ai-service'))
sys.path.insert(0,str(ROOT/'apps/ai-service/scripts'))
sys.path.insert(0,str(Path(__file__).parent))
import httpx
from psycopg import AsyncConnection
from app.core.config import settings
from app.services.gemini_budget import budget_window
from app.services.model_observations import artifact_hash
from model_report import aggregate

DIRECTORY=Path(__file__).parent


def read(file): return json.loads((DIRECTORY/file).read_text(encoding='utf-8'))
def sha(file): return hashlib.sha256(file.read_bytes()).hexdigest()


def tests():
    suites=[]
    for name in ('unit','gmail','memory','documents','tasks','calendar','automations','assistant','e2e'):
        path=ROOT/f'.data/phase10_api_{name}.json'
        result=json.loads(path.read_text(encoding='utf-8'))
        suites.append({'suite':name,'passed':result['numPassedTests'],'failed':result['numFailedTests'],
            'pending':result['numPendingTests'],'success':result['success'],'report_sha256':sha(path)})
    path=ROOT/'.data/phase10_python_tests.xml'
    suite=ET.parse(path).getroot().find('testsuite')
    attrs=suite.attrib
    python={'tests':int(attrs['tests']),'failures':int(attrs['failures']), 'errors':int(attrs['errors']),
            'skipped':int(attrs['skipped']),'report_sha256':sha(path)}
    python['passed']=python['tests']-python['failures']-python['errors']-python['skipped']
    return {'api':suites,'python':python,'total_passed':sum(x['passed'] for x in suites)+python['passed']}


async def main():
    live=read('phase10_live_results.json'); offline=read('offline_ai_results.json'); public=read('public_email_results.json')
    report={'version':'phase10-final-audit-v1','generated_at':datetime.now(timezone.utc).isoformat(),
        'status':'STARTED','provider_calls_this_audit':0,'phase11_started':False,'tests':tests(),
        'artifacts':{name:sha(DIRECTORY/name) for name in ('phase10_live_results.json','public_email_results.json',
            'public_email_manifest.json','offline_ai_results.json','model_observation_results.json')},
        'current_application_artifact_hash':artifact_hash()}
    day,_=budget_window()
    async with await AsyncConnection.connect(settings.DATABASE_URL,connect_timeout=3) as conn:
        usage=await (await conn.execute('SELECT "calls" FROM "GeminiDailyUsage" WHERE "scope"=\'default\' AND "day"=%s',(day,))).fetchone()
        counts={}
        for table in live['before']['counts']:
            counts[table]=(await (await conn.execute('SELECT count(*) FROM "'+table+'"')).fetchone())[0]
        migrations=(await (await conn.execute('SELECT count(*) FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL')).fetchone())[0]
        applied=(await (await conn.execute('SELECT count(*) FROM "_prisma_migrations" WHERE "migration_name"=\'20261129030000_model_observations\' AND "finished_at" IS NOT NULL')).fetchone())[0]
        schemas=(await (await conn.execute("SELECT count(*) FROM pg_namespace WHERE nspname ~ '^(observations_test_|budget_test_|gmail_test_|memory_test_|documents_test_|tasks_test_|calendar_test_|automations_test_|assistant_test_)[a-f0-9]+$'")).fetchone())[0]
        cursor=await conn.execute('SELECT "model","operation","releaseVersion","artifactHash","configHash","executionId","status","metadata" FROM "ModelObservation" ORDER BY "createdAt" LIMIT 10000')
        columns=[c.name for c in cursor.description]
        observations=[dict(zip(columns,row)) for row in await cursor.fetchall()]
    report.update(local_budget={'day_pacific':day,'reservations':usage[0] if usage else 0,'maximum_configured':settings.GEMINI_DAILY_REQUEST_LIMIT},
        application_counts=counts,application_counts_unchanged=counts==live['before']['counts'],
        applied_migrations=migrations,new_migration_applied=applied==1,temporary_test_schemas=schemas,
        model_observations=aggregate(observations),current_source_matches_registry=artifact_hash()==offline['registry']['static_application_artifact_sha256'],
        benchmark_source_matches_report=sha(DIRECTORY/'public_email_benchmark.py')==public['training_script_sha256'])
    async with httpx.AsyncClient(timeout=10,trust_env=False) as client:
        health={}
        for name,url in [('api','http://127.0.0.1:3001/api/health'),('ai','http://127.0.0.1:18000/health')]:
            response=await client.get(url); health[name]={'http':response.status_code,'body':response.json()}
        response=await client.get('http://127.0.0.1:18000/internal/status')
        health['ai_without_internal_key']=response.status_code
        response=await client.get('http://127.0.0.1:18000/internal/status',headers={'X-Internal-API-Key':settings.INTERNAL_API_KEY})
        health['ai_with_internal_key']=response.status_code
        response=await client.post('http://127.0.0.1:3001/api/internal/assistant/plan',json={})
        health['assistant_without_capability']=response.status_code
    report['http']=health
    report['checks']={
        'api_tests_passed':all(x['success'] and x['failed']==0 for x in report['tests']['api']),
        'python_tests_passed':report['tests']['python']['failures']==0 and report['tests']['python']['errors']==0,
        'one_new_gemini_reservation':live['new_local_reservations']==1,
        'no_further_reservations':day==live['after']['day_pacific'] and report['local_budget']['reservations']==live['after']['reserved_calls'],
        'actual_public_analysis_passed':live['status']=='PASSED',
        'metadata_persisted':len(observations)==1 and observations[0]['status']=='RETURNED' and observations[0]['metadata'].get('input_tokens')==live['input_tokens'],
        'no_fixtures_left':schemas==0,
        'data_counts_preserved':report['application_counts_unchanged'],
        'migration_applied':report['new_migration_applied'],
        'source_versions_verified':report['current_source_matches_registry'] and report['benchmark_source_matches_report'],
        'services_healthy':all(health[k]['http']==200 for k in ('api','ai')),
        'internal_auth_verified':health['ai_without_internal_key'] in (401,403) and health['ai_with_internal_key']==200 and health['assistant_without_capability'] in (401,403),
    }
    report['status']='PASSED' if all(report['checks'].values()) else 'FAILED'
    (DIRECTORY/'phase10_final_checks.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:report[k] for k in ('status','checks','tests','local_budget','application_counts','http')},indent=2))
    return 0 if report['status']=='PASSED' else 1


if __name__=='__main__':
    if sys.platform=='win32': asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    sys.exit(asyncio.run(main()))
