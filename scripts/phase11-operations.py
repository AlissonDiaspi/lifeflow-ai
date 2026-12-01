"""Local operator commands; key in header only, no SDK or external messaging."""
import argparse
import json
import sys
from pathlib import Path
from uuid import UUID
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'apps/ai-service'))
import httpx
from app.core.config import settings

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--deletions',action='store_true');parser.add_argument('--retry-deletion',type=UUID);parser.add_argument('--maintenance',action='store_true');args=parser.parse_args()
    route='metrics';method='GET'
    if args.deletions:route='account-deletions'
    if args.retry_deletion:route='account-deletions/'+str(args.retry_deletion)+'/retry';method='POST'
    if args.maintenance:route='maintenance';method='POST'
    with httpx.Client(timeout=10,trust_env=False,follow_redirects=False) as client:
        response=client.request(method,settings.BACKEND_API_URL.rstrip('/')+'/internal/operations/'+route,
            headers={'x-internal-api-key':settings.INTERNAL_API_KEY})
    print(json.dumps({'http':response.status_code,'result':response.json()},ensure_ascii=False,indent=2))
    return 0 if response.is_success else 1
if __name__=='__main__':sys.exit(main())
