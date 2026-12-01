"""Phase 11 runner: alternate local ports, no .env edits or Gemini evaluation."""
import argparse
import importlib.util
from pathlib import Path
import os
import shutil
import subprocess
import sys
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('local_environment',ROOT/'scripts/phase10-local.py')
local=importlib.util.module_from_spec(spec);spec.loader.exec_module(local)

def main():
    parser=argparse.ArgumentParser();parser.add_argument('target',choices=['migrate','api','ai','python-tests','api-tests','security-tests','audit','operations'])
    args=parser.parse_args();api=ROOT/'apps/api';ai=ROOT/'apps/ai-service'
    directory=api if args.target in ('migrate','api','api-tests','security-tests','audit') else ai
    env=local.environment(directory,15432,18000);env['PRIVACY_WORKER_ENABLED']='true' if args.target=='api' else 'false'
    # Confirmed by the owner during phase 11. Does not enable billing.
    env['GEMINI_DATA_HANDLING']='unpaid'
    python=str(ai/('.venv/Scripts/python.exe' if os.name=='nt' else '.venv/bin/python'))
    pnpm=shutil.which('pnpm.cmd' if os.name=='nt' else 'pnpm')
    if args.target=='migrate':commands=[[pnpm,'exec','prisma','migrate','deploy']]
    elif args.target=='api':commands=[['node','dist/src/main.js']]
    elif args.target=='ai':
        for key in ('GMAIL_AI_ENABLED','MEMORY_AI_ENABLED','DOCUMENT_AI_ENABLED'):env[key]='true'
        commands=[[python,'run.py']]
    elif args.target=='python-tests':commands=[[python,'-m','pytest','-q','-p','no:cacheprovider','--tb=short','--junitxml='+str(ROOT/'.data/phase11_python_tests.xml')]]
    elif args.target=='audit':commands=[['node','dist/scripts/security-final-audit.js']]
    elif args.target=='operations':commands=[[python,str(ROOT/'scripts/phase11-operations.py')]]
    else:
        configs=[('security','test/jest-security-integration.cjs')] if args.target=='security-tests' else [
            ('unit','jest.config.cjs'),('gmail','test/jest-gmail-integration.cjs'),('memory','test/jest-memory-integration.cjs'),
            ('documents','test/jest-documents-integration.cjs'),('tasks','test/jest-tasks-integration.cjs'),('calendar','test/jest-calendar-integration.cjs'),
            ('automations','test/jest-automations-integration.cjs'),('assistant','test/jest-assistant-integration.cjs'),
            ('security','test/jest-security-integration.cjs'),('e2e','test/jest-e2e.cjs')]
        commands=[[pnpm,'exec','jest','--config',config,'--runInBand','--silent','--json','--outputFile='+str(ROOT/f'.data/phase11_api_{name}.json')] for name,config in configs]
    for command in commands:
        if args.target in ('api-tests','security-tests','python-tests'):
            label=next((name for name,config in configs if config in command),'python') if args.target!='python-tests' else 'python'
            logfile=ROOT/f'.data/phase11_{label}_run.log'
            with logfile.open('wb') as output:result=subprocess.run(command,cwd=directory,env=env,stdout=output,stderr=subprocess.STDOUT)
            print('suite='+label+' exit='+str(result.returncode)+' log='+str(logfile.relative_to(ROOT)),flush=True)
        else:result=subprocess.run(command,cwd=directory,env=env)
        if result.returncode:return result.returncode
    return 0
if __name__=='__main__':sys.exit(main())
