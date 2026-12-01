"""Shared, fenced circuit: two transient failures, 60s cooldown, one half-open probe.

Admission runs in the SAME transaction as the daily allowance. An open circuit
does not consume a reservation. Failures of this store never enable an SDK call.
"""
from datetime import datetime,timezone
from uuid import uuid4
from psycopg import AsyncConnection
from app.core.config import settings
from app.services.model_observations import connection_options


async def admit(connection):
    from app.services.gemini_runtime import GeminiFailure
    await connection.execute('INSERT INTO "GeminiCircuit" (scope) VALUES (\'default\') ON CONFLICT DO NOTHING')
    row=await (await connection.execute('SELECT failures,epoch,"openUntil","probeOwner","probeUntil",CURRENT_TIMESTAMP FROM "GeminiCircuit" WHERE scope=\'default\' FOR UPDATE')).fetchone()
    failures,epoch,opened,owner,probe_until,now=row
    if opened and opened>now or probe_until and probe_until>now:
        until=max(value for value in (opened,probe_until) if value)
        raise GeminiFailure('PROVIDER_CIRCUIT_OPEN',True,retry_after_ms=max(1000,int((until-now).total_seconds()*1000)))
    probe=None
    if opened:
        probe=str(uuid4())
        await connection.execute('UPDATE "GeminiCircuit" SET "probeOwner"=%s,"probeUntil"=CURRENT_TIMESTAMP+INTERVAL \'60 seconds\' WHERE scope=\'default\'',(probe,))
    return {'epoch':epoch,'probe':probe}


async def complete(permit,error):
    from app.services.gemini_runtime import classify_failure
    failure=classify_failure(error) if isinstance(error,Exception) else None
    transient=bool(failure and failure.code in {'PROVIDER_UNAVAILABLE','PROVIDER_TIMEOUT','PROVIDER_TEMPORARY','PROVIDER_NETWORK','SDK_TIMEOUT','PROVIDER_RATE_LIMIT'})
    # Cancellation / local persistence failures are not evidence of provider recovery.
    success=error is None
    async with await AsyncConnection.connect(settings.DATABASE_URL,connect_timeout=2,options=connection_options()) as connection:
        row=await (await connection.execute('SELECT failures,epoch,"probeOwner" FROM "GeminiCircuit" WHERE scope=\'default\' FOR UPDATE')).fetchone()
        if not row or row[1]!=permit['epoch'] or (permit['probe'] and row[2]!=permit['probe']):return
        if success:
            await connection.execute('UPDATE "GeminiCircuit" SET failures=0,"openUntil"=NULL,"probeOwner"=NULL,"probeUntil"=NULL,"updatedAt"=CURRENT_TIMESTAMP WHERE scope=\'default\'')
        elif transient:
            failures=row[0]+1
            trip=failures>=2 or bool(permit['probe']) or failure.code=='PROVIDER_RATE_LIMIT'
            delay=max(60000,min(86400000,failure.retry_after_ms))
            await connection.execute('UPDATE "GeminiCircuit" SET failures=%s,epoch=epoch+%s,"openUntil"=CASE WHEN %s THEN CURRENT_TIMESTAMP+%s*INTERVAL \'1 millisecond\' ELSE NULL END,"probeOwner"=NULL,"probeUntil"=NULL,"updatedAt"=CURRENT_TIMESTAMP WHERE scope=\'default\'',(failures,int(trip),trip,delay))
        elif permit['probe']:
            await connection.execute('UPDATE "GeminiCircuit" SET "probeOwner"=NULL,"probeUntil"=NULL WHERE scope=\'default\'')
