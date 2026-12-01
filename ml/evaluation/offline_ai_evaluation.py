"""Re-evaluate deterministic routing and recorded retrieval without SDK/network.

Separates synthetic regressions, historical real-provider runs, and public mail
training. Does not manufacture production labels or evaluate an LLM with mocks.
"""
import ast
import hashlib
import json
import math
import os
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DIRECTORY = Path(__file__).parent
sys.path.insert(0,str(ROOT/'apps/ai-service'))
sys.path.insert(0,str(DIRECTORY))
# Registry imports need Settings, but this evaluator must work without real
# credentials and must not be able to reserve a paid call accidentally.
os.environ['DATABASE_URL']='postgresql://offline:offline@127.0.0.1:1/offline'
os.environ['GEMINI_API_KEY']='offline-no-provider'
os.environ['INTERNAL_API_KEY']='offline-no-capabilities'
os.environ['GEMINI_DAILY_REQUEST_LIMIT']='0'


def sha(data): return hashlib.sha256(data).hexdigest()


def read(name): return json.loads((DIRECTORY/name).read_text(encoding='utf-8'))


def retrieval():
    from gmail_evaluation import FIXTURES, QUERIES, retrieval_metrics, tfidf_rankings
    evidence = read('gmail_embedding_results.json')
    semantic = evidence['live']['rankings']
    lexical = tfidf_rankings()
    vocabulary = set()
    import re
    docs = [Counter(re.findall(r'\w+',x['text'].lower())) for x in FIXTURES]
    vocabulary.update(word for doc in docs for word in doc)
    idf = {w:math.log((1+len(docs))/(1+sum(w in doc for doc in docs)))+1 for w in vocabulary}
    vectors = [{w:n*idf[w] for w,n in doc.items()} for doc in docs]
    def cosine(a,b):
        norm = math.sqrt(sum(v*v for v in a.values())*sum(v*v for v in b.values()))
        return sum(v*b.get(w,0) for w,v in a.items())/norm if norm else 0
    fused, reranked = [], []
    for (question,_), dense, sparse in zip(QUERIES,semantic,lexical):
        score = {item: 1/(60+dense.index(item)+1)+1/(60+sparse.index(item)+1) for item in dense}
        fused.append(sorted(dense,key=lambda item:(-score[item],item)))
        query = {w:n*idf.get(w,0) for w,n in Counter(re.findall(r'\w+',question.lower())).items()}
        values = {case['id']:cosine(query,vector) for case,vector in zip(FIXTURES,vectors)}
        # Actual second-stage reranking: only the top five recorded semantic candidates.
        candidates = dense[:5]
        reranked.append(sorted(candidates,key=lambda item:(-values[item],dense.index(item))) + dense[5:])
    return {'scope':'Three hand-authored Portuguese queries and eight synthetic emails from phase 3; recorded real embeddings, no fresh provider calls.',
        'recorded_embedding_evidence_sha256':sha((DIRECTORY/'gmail_embedding_results.json').read_bytes()),
        'recorded_provider_time':evidence['generated_at'],'historical_embedding_model':evidence['live']['embedding_model'],
        'variants':{name:{'metrics':retrieval_metrics(ranks),'rankings':ranks} for name,ranks in
            [('tfidf',lexical),('recorded_gemini_embedding',semantic),('rrf60',fused),('lexical_rerank_top5',reranked)]},
        'decision':'Keep existing hybrid RRF. No default lexical reranker or production-quality gain claim from three queries.',
        'rag_answer_quality':'Not measured here. Existing literal citations/schema and isolation regression tests are not human semantic faithfulness labels.'}


def routes():
    from app.agents.supervisor import dispatch
    from app.agents.tools import TOOLS_BY_NAME
    from app.agents.tool_permissions import requires_tool_approval, get_tool_policy, ToolPermission
    fixture = read('agent_regression_cases.json'); results=[]
    for index,case in enumerate(fixture['cases']):
        started=time.perf_counter()
        result=dispatch([{'role':'user','content':case['text']}],set(TOOLS_BY_NAME))
        results.append({'case':index+1,'expected_route':case['route'],'observed_route':result['route'],
            'route_match':result['route']==case['route'],'required_tool_available':case['tool'] in result['tools'],
            'model_calls':result['modelCallsForRouting'],'duration_ms':(time.perf_counter()-started)*1000})
    permissions=[]
    for name in sorted(TOOLS_BY_NAME):
        policy=get_tool_policy(name)
        expected=policy is None or policy.permission in (ToolPermission.WRITE,ToolPermission.SENSITIVE) or policy.requires_approval
        permissions.append({'tool':name,'approval_required':requires_tool_approval(name),'policy_consistent':requires_tool_approval(name)==expected})
    return {'version':fixture['version'],'origin':fixture['origin'],
        'fixture_sha256':sha((DIRECTORY/'agent_regression_cases.json').read_bytes()),
        'cases':results,'exact_route_matches':sum(r['route_match'] for r in results),
        'required_tool_available':sum(r['required_tool_available'] for r in results),'total_cases':len(results),
        'permission_matrix':permissions,'unknown_tools_require_approval':requires_tool_approval('unknown_tool'),
        'argument_correctness_and_execution':'Not inferred from routing. See real prior case receipts and controlled PostgreSQL/graph regression suites.',
        'known_limit':'English inbox and implicit financial requests fall back to general, exposing the full registry. Backend ownership/approval still apply; this is a scope-reduction limitation.'}


def history():
    records=[]
    for file in ('automation_chat_live_results.json','assistant_live_results.json'):
        data=read(file)
        records.append({'artifact':file,'sha256':sha((DIRECTORY/file).read_bytes()),'recorded_at':data['timestamp'],
            'status':data['status'],'real_gemini':data['realGemini'],'checks':data['checks'],
            'provider_requests_recorded':data['geminiCallsThisRun'],
            'tokens':'Not recorded in these historical agent artifacts; no retroactive estimates.',
            'cost':'Unknown; no historical billing data.',
            'interpretation':'A successful real demonstration, not a statistically representative success rate. Checkpoint/delivery failures were controlled local injections as stated in the source artifact.'})
    return records


def registry():
    from app.services.model_observations import artifact_hash
    from app.core.config import settings
    templates=[]
    for path in sorted((ROOT/'apps/ai-service/app').rglob('*.py')):
        tree=ast.parse(path.read_text(encoding='utf-8'))
        for node in tree.body:
            if not isinstance(node,ast.Assign): continue
            for target in node.targets:
                if isinstance(target,ast.Name) and target.id in ('SYSTEM','SYSTEM_PROMPT','PROMPT_VERSION'):
                    templates.append({'file':path.relative_to(ROOT).as_posix(),'symbol':target.id,
                        'source_sha256':sha(ast.get_source_segment(path.read_text(encoding='utf-8'),node).encode())})
    benchmark=read('public_email_results.json')
    return {'release':settings.AI_RELEASE_VERSION,'static_application_artifact_sha256':artifact_hash(),
        'templates':templates,'generation_model_configured':settings.GEMINI_MODEL,'embedding_model_configured':settings.GMAIL_EMBEDDING_MODEL,
        'embedding_dimensions':768,'supervisor_version':'supervisor-v1','retrieval':'PostgreSQL lexical + cosine pgvector, RRF; no learned reranker enabled',
        'local_experiment':{'version':benchmark['version'],'selected_on_validation':benchmark['selected_on_validation'],
            'training_script_sha256':benchmark['training_script_sha256'],'deployment':'EXPERIMENT_ONLY'},
        'prompt_comparison':'Versions and regression evidence available; no live A/B prompt quality experiment claimed. Not justified under limited quota and absent representative labels.'}


def main():
    report={'version':'offline-ai-evaluation-v1','generated_at':datetime.now(timezone.utc).isoformat(),
        'provider_calls_this_run':0,'private_training_messages':0,'retrieval':retrieval(),
        'routing':routes(),'historical_real_agent_cases':history(),'registry':registry()}
    (DIRECTORY/'offline_ai_results.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
    print(json.dumps({'routes':report['routing']['exact_route_matches'],'route_cases':report['routing']['total_cases'],
        'retrieval':{k:v['metrics'] for k,v in report['retrieval']['variants'].items()},'provider_calls':0}))


if __name__=='__main__': main()
