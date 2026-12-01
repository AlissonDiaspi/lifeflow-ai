"""Capture frontend checks without PowerShell's stderr/exit-code redirection ambiguity."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[1]
def junit_counts():
    root=ET.parse(ROOT/'.data/phase12-web-unit.xml').getroot()
    cases=list(root.iter('testcase'))
    return {'tests':len(cases),'failures':len(list(root.iter('failure'))),'errors':len(list(root.iter('error'))),'skipped':len(list(root.iter('skipped')))}
def main():
    if '--report-only' in sys.argv:
        path=ROOT/'.data/phase12-checks.json'
        data=json.loads(path.read_text(encoding='utf-8'))
        data['unitTests']=junit_counts()
        path.write_text(json.dumps(data,indent=2)+'\n',encoding='utf-8')
        print('unit report refreshed: '+str(data['unitTests']['tests'])+' tests; no tests repeated')
        return 0
    pnpm=shutil.which('pnpm.cmd' if os.name=='nt' else 'pnpm')
    env={**os.environ,'NEXT_TELEMETRY_DISABLED':'1'}
    checks=[('build',[pnpm,'run','build']),('typecheck',[pnpm,'run','typecheck']),('lint',[pnpm,'run','lint']),('unit',[pnpm,'exec','tsx','--test','--test-reporter=junit','tests/policy.test.ts','tests/session.test.ts','tests/sse.test.ts'])]
    results=[]
    for name,command in checks:
        logfile=ROOT/('.data/phase12-web-unit.xml' if name=='unit' else f'.data/phase12-web-{name}.log')
        with logfile.open('wb') as stream:
            result=subprocess.run(command,cwd=ROOT/'apps/web',env=env,stdout=stream,stderr=subprocess.STDOUT)
        results.append({'check':name,'exitCode':result.returncode,'logSha256':hashlib.sha256(logfile.read_bytes()).hexdigest()})
        print(name+' exit='+str(result.returncode),flush=True)
        if result.returncode:break
    counts={}
    if results[-1]['check']=='unit' and results[-1]['exitCode']==0:
        counts=junit_counts()
    source=hashlib.sha256()
    for path in sorted((ROOT/'apps/web/src').rglob('*')):
        if path.is_file():source.update(str(path.relative_to(ROOT)).replace('\\','/').encode()+b'\0'+path.read_bytes())
    data={'generatedAt':datetime.now(timezone.utc).isoformat(),'status':'PASSED' if len(results)==4 and all(r['exitCode']==0 for r in results) else 'FAILED','checks':results,'unitTests':counts,'frontendSourceSha256':source.hexdigest()}
    (ROOT/'.data/phase12-checks.json').write_text(json.dumps(data,indent=2)+'\n',encoding='utf-8')
    return 0 if data['status']=='PASSED' else 1
if __name__=='__main__':sys.exit(main())
