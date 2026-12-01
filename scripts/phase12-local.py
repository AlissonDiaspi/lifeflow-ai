"""Local frontend runner. Reuses LifeFlow data, never changes .env or enables AI calls."""
import argparse
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('local_environment', ROOT / 'scripts/phase10-local.py')
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('target', choices=['api', 'ai', 'web', 'seed', 'cleanup', 'audit', 'api-tests', 'api-security'])
    parser.add_argument('--workers', action='store_true', help='Enable deterministic workers for explicit user requests; no generative AI worker.')
    parser.add_argument('--production', action='store_true', help='Run the compiled frontend locally; requires a successful web build.')
    args = parser.parse_args()
    directory = ROOT / ('apps/ai-service' if args.target == 'ai' else 'apps/web' if args.target == 'web' else 'apps/api')
    env = local.environment(ROOT / ('apps/ai-service' if args.target == 'ai' else 'apps/api'), 15432, 18000)
    env['GEMINI_DATA_HANDLING'] = 'unpaid'
    env['NEXT_TELEMETRY_DISABLED'] = '1'
    env['LIFEFLOW_API_URL'] = 'http://127.0.0.1:3001/api'
    env['LIFEFLOW_WEB_ORIGIN'] = 'http://127.0.0.1:3000'
    env['LIFEFLOW_SECURE_COOKIES'] = 'false'
    env['PRIVACY_WORKER_ENABLED'] = 'true' if args.target == 'api' else 'false'
    if args.target == 'api':
        env['DOCUMENT_WORKER_ENABLED'] = 'true'  # EXTRACT/PURGE only; indexing has a separate worker.
        if args.workers:
            for name in ['GMAIL_SYNC_WORKER_ENABLED', 'PRODUCTIVITY_WORKER_ENABLED', 'CALENDAR_SYNC_WORKER_ENABLED', 'AUTOMATION_WORKER_ENABLED']:
                env[name] = 'true'
    python = str(ROOT / 'apps/ai-service/.venv/Scripts/python.exe') if os.name == 'nt' else str(ROOT / 'apps/ai-service/.venv/bin/python')
    pnpm = shutil.which('pnpm.cmd' if os.name == 'nt' else 'pnpm')
    if args.target == 'api': command = ['node', 'dist/src/main.js']
    elif args.target == 'ai':
        for name in ['GMAIL_AI_ENABLED', 'MEMORY_AI_ENABLED', 'DOCUMENT_AI_ENABLED']:
            env[name] = 'true'
        command = [python, 'run.py']
    elif args.target == 'web':
        env['NODE_ENV'] = 'production' if args.production else 'development'
        for name in list(env):
            if any(marker in name for marker in ['SECRET', 'TOKEN', 'DATABASE_URL', 'GEMINI_API_KEY', 'INTERNAL_API_KEY', 'ENCRYPTION_KEY']):
                env.pop(name, None)
        command = [pnpm, 'start' if args.production else 'dev']
    elif args.target in ['seed', 'cleanup', 'audit']: command = ['node', 'dist/scripts/frontend-live-fixture.js', args.target]
    else:
        configs = [('security','test/jest-security-integration.cjs')] if args.target == 'api-security' else [
            ('unit','jest.config.cjs'),('gmail','test/jest-gmail-integration.cjs'),
            ('memory','test/jest-memory-integration.cjs'),('documents','test/jest-documents-integration.cjs'),
            ('tasks','test/jest-tasks-integration.cjs'),('calendar','test/jest-calendar-integration.cjs'),
            ('automations','test/jest-automations-integration.cjs'),('assistant','test/jest-assistant-integration.cjs'),
            ('security','test/jest-security-integration.cjs'),('e2e','test/jest-e2e.cjs')]
        for name, config in configs:
            command = [pnpm, 'exec', 'jest', '--config', config, '--runInBand', '--silent', '--json', '--outputFile='+str(ROOT/f'.data/phase12_api_{name}.json')]
            with (ROOT/f'.data/phase12-api-{name}.log').open('wb') as log:
                result = subprocess.run(command,cwd=directory,env=env,stdout=log,stderr=subprocess.STDOUT)
            print('suite='+name+' exit='+str(result.returncode),flush=True)
            if result.returncode:return result.returncode
        return 0
    return subprocess.run(command, cwd=directory, env=env).returncode


if __name__ == '__main__':
    sys.exit(main())
