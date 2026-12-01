"""Read-only closure evidence: real test outputs, scans and live infrastructure.

Never imports a model client, sends mail, trains or prints secrets/private input.
"""
import json
import hashlib
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import datetime,timezone
from pathlib import Path
from dotenv import dotenv_values
from psycopg import connect
import httpx

ROOT=Path(__file__).resolve().parents[1]
EVALUATION=ROOT/'ml/evaluation'


def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def read(path):
    data=path.read_bytes()
    return json.loads(data.decode('utf-16' if data.startswith(b'\xff\xfe') else 'utf-8-sig'))


def main():
    live=read(EVALUATION/'security_live_results.json')
    previous=read(EVALUATION/'security_live_attempt1.json')
    suites=[]
    for name in ('unit','gmail','memory','documents','tasks','calendar','automations','assistant','security','e2e'):
        file=ROOT/f'.data/phase11_api_{name}.json';data=read(file)
        suites.append({'name':name,'passed':data['numPassedTests'],'failed':data['numFailedTests'],'pending':data['numPendingTests'],
            'success':data['success'],'report_sha256':sha(file)})
    file=ROOT/'.data/phase11_python_tests.xml';attrs=ET.parse(file).getroot().find('testsuite').attrib
    python={k:int(attrs[k]) for k in ('tests','errors','failures','skipped')};python['passed']=python['tests']-python['errors']-python['failures']-python['skipped'];python['report_sha256']=sha(file)
    initial=read(ROOT/'.data/phase11-node-all-audit.json');node=read(ROOT/'.data/phase11-node-all-audit-final.json');pyaudit=read(ROOT/'.data/phase11-python-audit.json')
    dependencies={'node_initial':initial['metadata']['vulnerabilities'],'node_final':node['metadata']['vulnerabilities'],
        'python_pinned_packages_checked':len(pyaudit['dependencies']),'python_known_advisories':sum(len(p.get('vulns',[])) for p in pyaudit['dependencies']),
        'node_initial_advisories':[{'package':a['module_name'],'severity':a['severity'],'url':a['url']} for a in initial['advisories'].values()],
        'scope':'Known-advisory databases, not proof of absence of vulnerabilities; Python scan covers the listed pinned requirements.',
        'reports':{name:sha(ROOT/'.data'/name) for name in ('phase11-node-all-audit.json','phase11-node-all-audit-final.json','phase11-python-audit.json')}}
    files=subprocess.run(['git','ls-files','--cached','--others','--exclude-standard','-z'],cwd=ROOT,check=True,capture_output=True).stdout.decode().split('\0')
    patterns={'google_api_key':re.compile(r'AIza[0-9A-Za-z_-]{35}'),'github_token':re.compile(r'gh[pousr]_[A-Za-z0-9]{36,}'),
        'private_key':re.compile(r'-----BEGIN(?: RSA| EC| OPENSSH)? PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{80,}')}
    findings=[];scanned=0;skipped=[]
    for name in files:
        if not name:continue
        path=ROOT/name
        if not path.is_file():continue
        if path.stat().st_size>5*1024*1024:skipped.append(name);continue
        try:content=path.read_text(encoding='utf-8')
        except UnicodeError:skipped.append(name);continue
        scanned+=1
        for kind,pattern in patterns.items():
            for match in pattern.finditer(content):findings.append({'file':name,'line':content.count('\n',0,match.start())+1,'kind':kind})
    tracked_env=[n for n in files if n and Path(n).name=='.env']
    history=subprocess.run(['git','log','--all','--format=','--name-only','--','.env','apps/api/.env','apps/ai-service/.env'],cwd=ROOT,check=True,capture_output=True,text=True).stdout.strip()
    whitespace=subprocess.run(['git','-c','core.whitespace=trailing-space,space-before-tab,cr-at-eol','diff','--check'],cwd=ROOT,capture_output=True,text=True)
    report={'version':'phase11-final-closure-v1','generated_at':datetime.now(timezone.utc).isoformat(),'status':'STARTED','phase12_started':False,
        'tests':{'api':suites,'python':python,'total_passed':sum(s['passed'] for s in suites)+python['passed']},'dependencies':dependencies,
        'secret_scan':{'files_checked':scanned,'findings':findings,'skipped':skipped,'tracked_env_files':tracked_env,'env_paths_found_in_git_history':bool(history),
            'scope':'Pattern scan of Git-visible working-tree text and env path history, not a forensic scan of all historical blob contents.'},
        'environment_changes':read(ROOT/'.data/phase11-environment-change.json'),'whitespace_exit':whitespace.returncode,
        'live_evidence_sha256':sha(EVALUATION/'security_live_results.json'),'initial_live_attempt_sha256':sha(EVALUATION/'security_live_attempt1.json'),
        'lint_log_sha256':sha(ROOT/'.data/phase11-lint.txt'),'provider_calls_this_closure':0}
    settings=dotenv_values(ROOT/'apps/ai-service/.env');key=settings['INTERNAL_API_KEY']
    ids=[*live['fixtureUserIds'],*previous['fixtureUserIds']]
    with connect(settings['DATABASE_URL'],connect_timeout=3) as conn:
        remaining=conn.execute('SELECT count(*) FROM "User" WHERE id=ANY(%s)',(ids,)).fetchone()[0]
        rows=conn.execute('SELECT status,count(*) FROM "AccountDeletion" WHERE "userId"=ANY(%s) GROUP BY status',(ids,)).fetchall()
        migrations=conn.execute('SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL').fetchone()[0]
        temporary=conn.execute("SELECT count(*) FROM pg_namespace WHERE nspname ~ '^(security_test_|security_cp_|circuit_test_|observations_test_|budget_test_)[a-f0-9]+$'").fetchone()[0]
        calls=conn.execute('SELECT COALESCE(sum(calls),0) FROM "GeminiDailyUsage" WHERE scope=\'default\'').fetchone()[0]
        observation_count=conn.execute('SELECT count(*) FROM "ModelObservation"').fetchone()[0]
        gmail=conn.execute('SELECT count(*) FROM "GmailMessage"').fetchone()[0]
    health={}
    with httpx.Client(timeout=10,trust_env=False,follow_redirects=False) as client:
        for name,url,headers in [('api_live','http://127.0.0.1:3001/api/health/live',{}),('api_ready','http://127.0.0.1:3001/api/health/ready',{}),
                ('ai_live','http://127.0.0.1:18000/health/live',{}),('ops_no_key','http://127.0.0.1:3001/api/internal/operations/metrics',{})]:
            response=client.get(url,headers=headers);health[name]=response.status_code
        response=client.get('http://127.0.0.1:18000/internal/status',headers={'x-internal-api-key':key});health['ai_status']=response.status_code
        health['private_ai_allowed']=response.json().get('private_ai_allowed');health['release']=response.json().get('release')
    report.update(http=health,applied_migrations=migrations,temporary_schemas=temporary,fixture_users_remaining=remaining,
        fixture_deletion_receipts={status:count for status,count in rows},gmail_messages_preserved=gmail,
        current_total_local_reservations=int(calls),model_observations=observation_count)
    report['checks']={
        'actual_live_validation_passed':live['status']=='PASSED' and live['fixtureCleanedUp'],
        'all_api_tests_passed':all(s['success'] and s['failed']==0 for s in suites),
        'all_python_tests_passed':python['errors']==0 and python['failures']==0,
        'no_known_dependency_advisories':sum(node['metadata']['vulnerabilities'].values())==0 and dependencies['python_known_advisories']==0,
        'no_pattern_secrets_or_tracked_env':not findings and not tracked_env and not history,
        'fixtures_and_test_schemas_cleaned':remaining==0 and temporary==0 and all(s=='COMPLETED' for s,_ in rows),
        'no_additional_gemini_reservations':int(calls)==live['before']['totalDefaultReservations'] and observation_count==live['before']['modelObservations'],
        'original_gmail_count_preserved':gmail==live['before']['counts']['GmailMessage'],
        'healthy_local_services':all(health[n]==200 for n in ('api_live','api_ready','ai_live','ai_status')),
        'free_tier_private_data_blocked':health['private_ai_allowed'] is False and settings['GEMINI_DATA_HANDLING']=='unpaid',
        'operator_endpoint_protected':health['ops_no_key']==401,
        'lint_and_whitespace_passed':not (ROOT/'.data/phase11-lint.txt').read_text().strip() and whitespace.returncode==0,
        'migrations_applied':migrations==29,
    }
    report['status']='PASSED' if all(report['checks'].values()) else 'FAILED'
    (EVALUATION/'security_final_checks.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
    (EVALUATION/'security_dependency_results.json').write_text(json.dumps(dependencies,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:report[k] for k in ('status','checks','tests','http','fixture_users_remaining','current_total_local_reservations')},indent=2))
    return 0 if report['status']=='PASSED' else 1

if __name__=='__main__':sys.exit(main())
