"""Opt-in real Gemini analysis of ONE public corpus message, no user-mail writes.

Refuses a second run once an artifact exists. Do not delete it to retry a failure.
The process allowance is capped at the observed baseline + one, maximum 20.
"""
import asyncio
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'apps/ai-service'))
sys.path.insert(0,str(Path(__file__).parent))
from public_email_benchmark import load, sha
from psycopg import AsyncConnection
from app.core.config import settings
from app.schemas.gmail import GmailAnalysisRequest
from app.services.gemini_budget import budget_window
from app.services.gemini_runtime import classify_failure
from app.services.gmail_service import gmail_service

OUTPUT = Path(__file__).with_name('phase10_live_results.json')


async def snapshot():
    day,_ = budget_window()
    async with await AsyncConnection.connect(settings.DATABASE_URL,connect_timeout=3) as conn:
        usage = await (await conn.execute('SELECT "calls" FROM "GeminiDailyUsage" WHERE "scope"=\'default\' AND "day"=%s',(day,))).fetchone()
        counts = {}
        for table in ('GmailMessage','Task','PersonalMemory','Conversation','ChatExecution','CalendarMutation'):
            counts[table] = (await (await conn.execute('SELECT count(*) FROM "'+table+'"')).fetchone())[0]
    return {'day_pacific':day,'reserved_calls':usage[0] if usage else 0,'counts':counts}


async def main():
    if OUTPUT.exists(): raise RuntimeError('Evidence already exists; refusing another provider call')
    before = await snapshot()
    if before['reserved_calls'] >= 20: raise RuntimeError('Daily local budget exhausted')
    settings.GEMINI_DAILY_REQUEST_LIMIT = before['reserved_calls']+1
    settings.GMAIL_AI_ENABLED = True
    rows,_ = load()
    # Fixed selection by stable hash, never selected for a favorable model answer.
    case = next(row for row in rows if row['label']==1)
    text = case['text'][:1800]
    report = {'version':'phase10-public-mail-live-v1','started_at':datetime.now(timezone.utc).isoformat(),
        'status':'STARTED','scope':'One public spam message; not a classification/summary quality benchmark.',
        'message_id_hash':case['id'],'source_text_sha256':sha(text.encode()),'corpus_label':'spam',
        'selection':'First spam template in the corpus sorted by stable SHA-256 id; no label is given to the model.',
        'before':before,'maximum_new_requests':1,'no_mail_sending':True,'private_training_messages':0,
        'reference_time_note':'Fixed collection reference date, not verified original received_at; no deadline accuracy claim.'}
    # Commit the one-shot marker BEFORE entering the provider path, including crash cases.
    with OUTPUT.open('x',encoding='utf-8') as file: file.write(json.dumps(report,indent=2)+'\n')
    try:
        result = await gmail_service.analyze(GmailAnalysisRequest(version='gmail-analysis-v1',
            subject='Public corpus evaluation',sender='public-corpus@example.test',text=text,
            received_at='2003-02-28T12:00:00Z',timezone='UTC',labels=[]))
        analysis = result.analysis
        report.update(status='PASSED',model=result.model,returned_category=analysis.category,
            binary_spam_match=analysis.category=='SPAM',summary_characters=len(analysis.summary),
            literal_evidence_validated=True,evidence_count=len(analysis.evidence),
            tasks_extracted=len(analysis.tasks),appointments_extracted=len(analysis.appointments),
            deadline_present=analysis.deadline_at is not None,input_tokens=result.input_tokens,output_tokens=result.output_tokens,
            quality_limits='Schema and literal grounding checks passed. No human summary-faithfulness or entity ground truth; one binary match is not population accuracy.')
    except Exception as error:
        failure = classify_failure(error)
        report.update(status='FAILED',error_code=failure.code,http_status=failure.status_code,retryable=failure.retryable,
                      retries_this_run=0)
    finally:
        report['after'] = await snapshot()
        report['new_local_reservations'] = report['after']['reserved_calls']-before['reserved_calls'] if report['after']['day_pacific']==before['day_pacific'] else None
        report['application_counts_unchanged'] = report['after']['counts']==before['counts']
        report['completed_at'] = datetime.now(timezone.utc).isoformat()
        OUTPUT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report,indent=2))
    if report['status']!='PASSED' or report['new_local_reservations']!=1 or not report['application_counts_unchanged']: return 1
    return 0


if __name__=='__main__':
    if sys.platform=='win32': asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    sys.exit(asyncio.run(main()))
