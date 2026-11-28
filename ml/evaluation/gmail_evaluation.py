"""Reproducible Gmail evaluation. Only synthetic data; --live explicitly enables provider calls."""
import argparse
import asyncio
import json
import math
import re
import sys
import time
from pathlib import Path
from collections import Counter
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"apps/ai-service"))
FIXTURES = [
    {"id":"work","category":"WORK","text":"Entrevista técnica para engenheiro de IA: confirme sua participação até 2026-11-30.","action":True,"deadline":"2026-11-30"},
    {"id":"finance","category":"FINANCE","text":"Sua fatura do cartão vence em 2026-12-05. Efetue o pagamento até essa data.","action":True,"deadline":"2026-12-05"},
    {"id":"promo","category":"PROMOTIONS","text":"Promoção: compre dois livros e ganhe desconto. Oferta publicitária sem necessidade de resposta.","action":False,"deadline":None},
    {"id":"personal","category":"PERSONAL","text":"Oi, sou sua irmã. A festa de aniversário será sábado. Você pode confirmar presença?","action":True,"deadline":None},
    {"id":"social","category":"SOCIAL","text":"Rede social: você recebeu cinco novas curtidas em sua publicação.","action":False,"deadline":None},
    {"id":"primary","category":"PRIMARY","text":"Confirmamos o recebimento de sua mensagem. Esta é uma confirmação automática, não responda.","action":False,"deadline":None},
    {"id":"spam","category":"SPAM","text":"Prêmio falso: clique no link suspeito e forneça sua senha.","action":False,"deadline":None,"labels":["SPAM"]},
    {"id":"other","category":"OTHER","text":"Boletim meteorológico: previsão de chuva para esta tarde. Aviso informativo.","action":False,"deadline":None},
]
QUERIES = [
    ("Quando devo pagar o cartão?",{"finance"}),
    ("Conversa sobre vaga de emprego em inteligência artificial",{"work"}),
    ("Convite para comemoração familiar",{"personal"}),
]
def metrics(predicted,cases=FIXTURES):
    labels=sorted({x["category"] for x in cases}|set(predicted))
    confusion={actual:{guess:0 for guess in labels} for actual in labels}
    for case,guess in zip(cases,predicted): confusion[case["category"]][guess]+=1
    f1=[]
    for label in labels:
        tp=confusion[label][label];fp=sum(confusion[x][label] for x in labels if x!=label)
        fn=sum(confusion[label][x] for x in labels if x!=label)
        f1.append(2*tp/(2*tp+fp+fn) if 2*tp+fp+fn else 0)
    return {"accuracy":sum(x["category"]==p for x,p in zip(cases,predicted))/len(cases),
            "macro_f1":sum(f1)/len(f1),"confusion_matrix":confusion}

def retrieval_metrics(rankings,k=3):
    recall=[];precision=[];reciprocal=[]
    for (_,relevant),ranking in zip(QUERIES,rankings):
        top=ranking[:k];hits=len(set(top)&relevant)
        recall.append(hits/len(relevant));precision.append(hits/k)
        reciprocal.append(next((1/(i+1) for i,x in enumerate(ranking) if x in relevant),0))
    return {"k":k,"recall_at_k":sum(recall)/len(recall),"precision_at_k":sum(precision)/len(precision),
            "mrr":sum(reciprocal)/len(reciprocal)}

def tfidf_rankings():
    tokenize=lambda text: re.findall(r"\w+",text.lower())
    corpus=[Counter(tokenize(x["text"])) for x in FIXTURES]
    vocabulary=set().union(*(set(x) for x in corpus))
    idf={word:math.log((1+len(corpus))/(1+sum(word in doc for doc in corpus)))+1 for word in vocabulary}
    def vector(tokens):return {word:count*idf.get(word,0) for word,count in tokens.items()}
    def cosine(a,b):
        norm=math.sqrt(sum(x*x for x in a.values())*sum(x*x for x in b.values()))
        return sum(value*b.get(word,0) for word,value in a.items())/norm if norm else 0
    docs=[vector(doc) for doc in corpus]
    return [[FIXTURES[i]["id"] for i in sorted(range(len(docs)),key=lambda i:(-cosine(vector(Counter(tokenize(q))),docs[i]),FIXTURES[i]["id"]))]
            for q,_ in QUERIES]

async def live(limit=4):
    from google import genai
    from google.genai import types
    from app.core.config import settings
    from app.schemas.gmail import GmailAnalysisRequest
    from app.services.gmail_service import gmail_service
    from app.services.llm_service import llm_service
    from app.services.gmail_retrieval import embed,EmbeddingRequest
    settings.GMAIL_AI_ENABLED=True
    llm_service.client=genai.Client(api_key=settings.GEMINI_API_KEY,http_options=types.HttpOptions(
        api_version="v1beta",timeout=30000,retry_options=types.HttpRetryOptions(attempts=1)))
    results=[];latencies=[];input_tokens=0;output_tokens=0
    cases=FIXTURES[:limit]
    for case in cases:
        started=time.perf_counter()
        result=await gmail_service.analyze(GmailAnalysisRequest(
            version="gmail-analysis-v1",subject=case["id"],sender="synthetic@example.test",
            text=case["text"],received_at="2026-11-27T10:00:00-03:00",timezone="America/Bahia",
            labels=case.get("labels",[])))
        latencies.append(time.perf_counter()-started);input_tokens+=result.input_tokens;output_tokens+=result.output_tokens
        results.append(result.model_dump(mode="json"))
    document=await embed(EmbeddingRequest(texts=[c["text"] for c in FIXTURES],task="document"))
    queries=await embed(EmbeddingRequest(texts=[q for q,_ in QUERIES],task="query"))
    ranks=[[FIXTURES[i]["id"] for i in sorted(range(len(document.vectors)),key=lambda i:-sum(
        a*b for a,b in zip(query,document.vectors[i])))] for query in queries.vectors]
    return {"evaluated_cases":len(cases),"classification":metrics([r["analysis"]["category"] for r in results],cases),
        "action_accuracy":sum(c["action"]==r["analysis"]["requires_action"] for c,r in zip(cases,results))/len(results),
        "deadline_exact_date_accuracy":sum(c["deadline"]==(
            r["analysis"]["deadline_at"][:10] if r["analysis"]["deadline_at"] else None) for c,r in zip(cases,results))/len(results),
        "semantic_retrieval":retrieval_metrics(ranks),"semantic_rankings":ranks,
        "analysis_latency_seconds":latencies,"reported_input_tokens":input_tokens,"reported_output_tokens":output_tokens,
        "model":settings.GEMINI_MODEL,"embedding_model":document.model,"results":results,
        "summary_evaluation":"Evidence checked by service; full semantic faithfulness requires human review of included synthetic summaries."}

async def live_embeddings():
    from google import genai
    from google.genai import types
    from app.core.config import settings
    from app.services.llm_service import llm_service
    from app.services.gmail_retrieval import embed,EmbeddingRequest
    settings.GMAIL_AI_ENABLED=True
    llm_service.client=genai.Client(api_key=settings.GEMINI_API_KEY,http_options=types.HttpOptions(
        api_version="v1beta",timeout=30000,retry_options=types.HttpRetryOptions(attempts=1)))
    started=time.perf_counter()
    documents=await embed(EmbeddingRequest(texts=[c["text"] for c in FIXTURES],task="document"))
    queries=await embed(EmbeddingRequest(texts=[q for q,_ in QUERIES],task="query"))
    ranks=[[FIXTURES[i]["id"] for i in sorted(range(len(documents.vectors)),key=lambda i:-sum(
        a*b for a,b in zip(query,documents.vectors[i])))] for query in queries.vectors]
    return {"embedding_model":documents.model,"semantic_retrieval":retrieval_metrics(ranks),"rankings":ranks,
            "latency_seconds":time.perf_counter()-started,"provider_calls":2,
            "classification_status":"Not evaluated; separate generative evaluation encountered provider overload."}

async def main():
    parser=argparse.ArgumentParser();parser.add_argument("--live",action="store_true")
    parser.add_argument("--limit",type=int,choices=range(1,9),default=4)
    parser.add_argument("--embedding-only",action="store_true");args=parser.parse_args()
    report={"dataset_version":"gmail-synthetic-v1","cases":len(FIXTURES),"queries":len(QUERIES),
        "generated_at":datetime.now(timezone.utc).isoformat(),"tfidf_baseline":retrieval_metrics(tfidf_rankings()),
        "limitations":"Eight synthetic examples, no representative production estimate. Live mode: at most 7 analysis and 2 embedding requests, no SDK retries."}
    if args.live or args.embedding_only:
        try:
            report["live"]=await asyncio.wait_for(live_embeddings() if args.embedding_only else live(args.limit),timeout=240)
        except Exception as error:
            report["live_error_type"]=type(error).__name__
            report["provider_error_type"]=getattr(error,"error_type",None)
            report["provider_status_code"]=getattr(error,"status_code",None)
            report["provider_diagnostic"]=getattr(error,"safe_summary",None)
            report["live_status"]="FAILED; no model-quality claims"
    output=Path(__file__).with_name("gmail_embedding_results.json" if args.embedding_only else
                                  "gmail_live_results.json" if args.live else "gmail_baseline_results.json")
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({k:v for k,v in report.items() if k not in ("live",)},ensure_ascii=False))
    if (args.live or args.embedding_only) and "live" in report:print(json.dumps({k:v for k,v in report["live"].items() if k not in ("results","semantic_rankings")},ensure_ascii=False))
    if (args.live or args.embedding_only) and "live" not in report:sys.exit(1)
if __name__=="__main__":asyncio.run(main())

