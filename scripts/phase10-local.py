"""Run LifeFlow against its existing DB on alternate ports, without changing .env.

Use the project's apps/ai-service/.venv Python. Does not stop other projects.
PostgreSQL must already be running on --db-port (see docs/ML_EVALUATION.md).
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
from urllib.parse import urlsplit, urlunsplit
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]


def environment(directory, port, ai_port):
    env = {**os.environ, **{k:v for k,v in dotenv_values(directory/'.env').items() if v is not None}}
    url = urlsplit(env['DATABASE_URL'])
    if url.hostname not in ('localhost','127.0.0.1') or url.path != '/lifeflow_db':
        raise ValueError('Expected the existing local LifeFlow database')
    host = url.netloc.rsplit('@',1)[0]+'@127.0.0.1:'+str(port)
    env['DATABASE_URL'] = urlunsplit((url.scheme,host,url.path,url.query,url.fragment))
    env['PORT'] = str(ai_port if directory.name == 'ai-service' else 3001)
    env['AI_SERVICE_URL'] = 'http://127.0.0.1:'+str(ai_port)
    env['BACKEND_API_URL'] = 'http://127.0.0.1:3001/api'
    for key in ('GMAIL_SYNC_WORKER_ENABLED','GMAIL_PROCESSING_WORKER_ENABLED','GMAIL_DIGEST_WORKER_ENABLED',
            'DOCUMENT_WORKER_ENABLED','PRODUCTIVITY_WORKER_ENABLED','CALENDAR_SYNC_WORKER_ENABLED','AUTOMATION_WORKER_ENABLED'):
        env[key] = 'false'
    env['RUN_GEMINI_BUDGET_DB'] = '1'
    return env


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('target',choices=['migrate','api','ai','python-tests','api-tests','report','live','audit'])
    parser.add_argument('--db-port',type=int,default=15432); parser.add_argument('--ai-port',type=int,default=18000)
    args = parser.parse_args()
    if not 1024 <= args.db_port <= 65535 or not 1024 <= args.ai_port <= 65535: raise ValueError('Invalid ports')
    api = ROOT/'apps/api'; ai = ROOT/'apps/ai-service'; python = str(ai/'.venv/Scripts/python.exe') if os.name=='nt' else str(ai/'.venv/bin/python')
    pnpm = shutil.which('pnpm.cmd' if os.name=='nt' else 'pnpm')
    directory = api if args.target in ('migrate','api','api-tests') else ai
    env = environment(directory,args.db_port,args.ai_port)
    if args.target == 'ai':
        # Direct, explicitly requested features; API workers remain off.
        for key in ('GMAIL_AI_ENABLED','MEMORY_AI_ENABLED','DOCUMENT_AI_ENABLED'): env[key] = 'true'
    (ROOT/'.data').mkdir(exist_ok=True)
    if args.target == 'migrate': commands = [[pnpm,'exec','prisma','migrate','deploy']]
    elif args.target == 'api': commands = [['node','dist/src/main.js']]
    elif args.target == 'ai': commands = [[python,'run.py']]
    elif args.target == 'report': commands = [[python,'scripts/model_report.py','--output',str(ROOT/'ml/evaluation/model_observation_results.json')]]
    elif args.target == 'live': commands = [[python,str(ROOT/'ml/evaluation/phase10_live.py')]]
    elif args.target == 'audit': commands = [[python,str(ROOT/'ml/evaluation/phase10_final_audit.py')]]
    elif args.target == 'python-tests': commands = [[python,'-m','pytest','-q','-p','no:cacheprovider','--tb=short','--junitxml='+str(ROOT/'.data/phase10_python_tests.xml')]]
    else:
        commands = [[pnpm,'exec','jest','--config',config,'--runInBand','--silent','--json','--outputFile='+str(ROOT/('.data/phase10_api_'+name+'.json'))]
            for name,config in [('unit','jest.config.cjs'),('gmail','test/jest-gmail-integration.cjs'),
                ('memory','test/jest-memory-integration.cjs'),('documents','test/jest-documents-integration.cjs'),
                ('tasks','test/jest-tasks-integration.cjs'),('calendar','test/jest-calendar-integration.cjs'),
                ('automations','test/jest-automations-integration.cjs'),('assistant','test/jest-assistant-integration.cjs'),('e2e','test/jest-e2e.cjs')]]
    for command in commands:
        result = subprocess.run(command,cwd=directory,env=env)
        if result.returncode: return result.returncode
    return 0


if __name__ == '__main__': sys.exit(main())
