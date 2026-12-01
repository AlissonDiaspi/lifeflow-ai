"""Read-only phase 12 closure. Uses executed test reports, private fixtures and local health.

No model SDK, provider call, email send or migration is imported/executed.
"""
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from dotenv import dotenv_values
import httpx
import psycopg

ROOT=Path(__file__).resolve().parents[1]
def read(path):
    raw=path.read_bytes()
    return json.loads(raw.decode('utf-16' if raw.startswith(b'\xff\xfe') else 'utf-8-sig'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
    local=read(ROOT/'.data/phase12-checks.json')
    suites=[]
    for name in ['unit','gmail','memory','documents','tasks','calendar','automations','assistant','security','e2e']:
        path=ROOT/f'.data/phase12_api_{name}.json';data=read(path)
        suites.append({'name':name,'passed':data['numPassedTests'],'failed':data['numFailedTests'],'skipped':data['numPendingTests'],'success':data['success'],'reportSha256':sha(path)})
    browser=read(ROOT/'.data/phase12-browser-results.json')
    audit=read(ROOT/'.data/phase12-node-audit.json')
    live=read(ROOT/'ml/evaluation/frontend_live_results.json')
    source=hashlib.sha256()
    for path in sorted((ROOT/'apps/web/src').rglob('*')):
        if path.is_file():source.update(str(path.relative_to(ROOT)).replace('\\','/').encode()+b'\0'+path.read_bytes())
    files=subprocess.run(['git','ls-files','--cached','--others','--exclude-standard','-z'],cwd=ROOT,check=True,capture_output=True).stdout.decode().split('\0')
    patterns={'google_api_key':re.compile(r'AIza[0-9A-Za-z_-]{35}'),'github_token':re.compile(r'gh[pousr]_[A-Za-z0-9]{36,}'),'private_key':re.compile(r'-----BEGIN(?: RSA| EC| OPENSSH)? PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{80,}')}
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
    # Check public browser chunks against configured secret values without displaying values.
    secret_values={}
    for file in ['.env','apps/api/.env','apps/ai-service/.env']:
        for key,value in dotenv_values(ROOT/file).items():
            if value and len(value)>=12 and re.search(r'SECRET|PASSWORD|TOKEN|API_KEY|DATABASE_URL|ENCRYPTION_KEY',key):secret_values[key]=value
    leaked=[];assets=0
    for path in (ROOT/'apps/web/.next/static').rglob('*.js'):
        assets+=1;data=path.read_bytes()
        for key,value in secret_values.items():
            if value.encode() in data:leaked.append({'file':str(path.relative_to(ROOT)).replace('\\','/'),'configurationName':key})
    whitespace=subprocess.run(['git','-c','core.whitespace=trailing-space,space-before-tab,cr-at-eol','diff','--check'],cwd=ROOT,capture_output=True,text=True)
    env=dotenv_values(ROOT/'apps/ai-service/.env')
    with httpx.Client(timeout=5,trust_env=False,follow_redirects=False) as client:
        page=client.get('http://127.0.0.1:3000/login')
        csp=page.headers.get('content-security-policy','')
        health={'frontend':page.status_code,'api':client.get('http://127.0.0.1:3001/api/health/live').status_code,'ai':client.get('http://127.0.0.1:18000/health/live').status_code,'bffWithoutSession':client.get('http://127.0.0.1:3000/api/backend/tasks').status_code,'internalToolThroughBff':client.get('http://127.0.0.1:3000/api/backend/internal/assistant/context').status_code,'untrustedMutationOrigin':client.post('http://127.0.0.1:3000/api/auth/login',headers={'Origin':'https://untrusted.example'},json={}).status_code}
        status=client.get('http://127.0.0.1:18000/internal/status',headers={'X-Internal-API-Key':env['INTERNAL_API_KEY']})
        private_allowed=status.json().get('private_ai_allowed') if status.status_code==200 else None
    with psycopg.connect(env['DATABASE_URL'],connect_timeout=3) as conn:
        temporary=conn.execute("SELECT count(*) FROM pg_namespace WHERE nspname ~ '^(security_test_|security_cp_|circuit_test_|observations_test_|budget_test_)[a-f0-9]+$'").fetchone()[0]
        migrations=conn.execute('SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL').fetchone()[0]
    unit=local['unitTests'];stats=browser['stats']
    total=sum(s['passed'] for s in suites)+unit['tests']-unit['failures']-unit['errors']-unit['skipped']+stats['expected']
    checks={'frontendBuildTypesLintUnitPassed':local['status']=='PASSED','sourceMatchesCheckedBuild':source.hexdigest()==local['frontendSourceSha256'],'allApiSuitesPassed':all(s['success'] and s['failed']==0 for s in suites),'desktopMobileBrowserPassed':stats['expected']==22 and stats['unexpected']==0 and stats['skipped']==0 and stats['flaky']==0,'originalRowsAndFixtureCleanupPassed':live['status']=='PASSED','dependencyKnownAdvisoriesZero':all(v==0 for v in audit['metadata']['vulnerabilities'].values()),'noPatternSecretsOrTrackedEnv':not findings and not any(Path(n).name=='.env' for n in files if n),'noConfiguredSecretsInPublicChunks':not leaked and assets>0,'productionCspWithoutUnsafeEval':"'nonce-" in csp and "'unsafe-eval'" not in csp,'noTemporarySchemas':temporary==0,'migrationsUnchanged':migrations==29,'localServicesHealthy':health['frontend']==200 and health['api']==200 and health['ai']==200,'bffAuthenticationAndCsrf':health['bffWithoutSession']==401 and health['internalToolThroughBff']==404 and health['untrustedMutationOrigin']==403,'freePrivateAiBlocked':private_allowed is False,'whitespacePassed':whitespace.returncode==0}
    report={'version':'phase12-final-checks-v1','generatedAt':datetime.now(timezone.utc).isoformat(),'status':'PASSED' if all(checks.values()) else 'FAILED','phase13Started':False,'checks':checks,'tests':{'api':suites,'frontendUnit':unit,'browser':{k:stats[k] for k in ['expected','unexpected','skipped','flaky','duration']},'totalPassed':total},'frontendChecks':local,'dependencies':{'knownAdvisories':audit['metadata']['vulnerabilities'],'lockfileSha256':sha(ROOT/'pnpm-lock.yaml'),'auditSha256':sha(ROOT/'.data/phase12-node-audit.json'),'scope':'Known advisory databases, not a guarantee that dependencies are vulnerability-free.'},'secretScan':{'gitVisibleTextFilesChecked':scanned,'findings':findings,'skipped':skipped,'publicJsChunksChecked':assets,'publicSecretFindings':leaked,'scope':'Working-tree patterns and configured secrets in public JS chunks; not forensic Git-history or operating-system scanning.'},'http':health,'privateAiAllowed':private_allowed,'migrations':migrations,'temporarySchemas':temporary,'geminiCallsThisPhase':0 if live['checks']['noAdditionalGeminiReservations'] and live['checks']['noAdditionalModelObservations'] else None,'evidenceSha256':{'live':sha(ROOT/'ml/evaluation/frontend_live_results.json'),'browser':sha(ROOT/'.data/phase12-browser-results.json'),'unit':sha(ROOT/'.data/phase12-web-unit.xml')}}
    (ROOT/'ml/evaluation/frontend_final_checks.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':report['status'],'totalPassed':total,'checks':checks}))
    return 0 if report['status']=='PASSED' else 1
if __name__=='__main__':sys.exit(main())
