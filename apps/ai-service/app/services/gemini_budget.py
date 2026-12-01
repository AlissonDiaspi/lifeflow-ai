"""One durable project allowance for chat, mail, memory and documents."""
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from psycopg import AsyncConnection
from app.core.config import settings

PACIFIC = ZoneInfo("America/Los_Angeles")

def budget_window(now=None):
    now = now or datetime.now(timezone.utc)
    local = now.astimezone(PACIFIC)
    reset = datetime.combine(local.date() + timedelta(days=1), time.min, PACIFIC)
    return local.date().isoformat(), max(1, int((reset - now).total_seconds()))

async def reserve_request(*,with_circuit=False):
    # Imported lazily to avoid coupling the budget to SDK initialization.
    from app.services.gemini_runtime import GeminiFailure
    day, delay = budget_window()
    limit = settings.GEMINI_DAILY_REQUEST_LIMIT
    if limit == 0:
        raise GeminiFailure("LOCAL_DAILY_BUDGET", True, retry_after_ms=delay*1000)
    try:
        from app.services.model_observations import connection_options
        async with await AsyncConnection.connect(settings.DATABASE_URL, connect_timeout=3,options=connection_options()) as conn:
            permit=None
            if with_circuit:
                from app.services.gemini_circuit import admit
                permit=await admit(conn)
            cursor = await conn.execute('''
                INSERT INTO "GeminiDailyUsage" ("scope","day","calls","updatedAt")
                VALUES ('default',%s,1,CURRENT_TIMESTAMP)
                ON CONFLICT ("scope","day") DO UPDATE
                SET "calls"="GeminiDailyUsage"."calls"+1,"updatedAt"=CURRENT_TIMESTAMP
                WHERE "GeminiDailyUsage"."calls" < %s
                RETURNING "calls"
            ''', (day, limit))
            reserved = await cursor.fetchone()
            if reserved is None:
                raise GeminiFailure("LOCAL_DAILY_BUDGET", True, retry_after_ms=delay*1000)
    except GeminiFailure:
        raise
    except Exception:
        # No unmetered fallback if persistence is unavailable.
        raise GeminiFailure("BUDGET_UNAVAILABLE", True, retry_after_ms=60000) from None
    return permit

class BudgetedModels:
    def __init__(self, models):
        self._models = models

    async def generate_content(self, **kwargs):
        return await self._invoke(self._models.generate_content,'generate',kwargs)

    async def embed_content(self, **kwargs):
        return await self._invoke(self._models.embed_content,'embed',kwargs)

    async def _invoke(self,method,operation,kwargs):
        import asyncio
        import logging
        from app.services.model_observations import observed_call
        from app.services.model_observations import context
        from app.services.gemini_runtime import GeminiFailure
        from app.services.gemini_circuit import complete
        if settings.GEMINI_DATA_HANDLING!='no_training' and not context.get().get('public_data',False):
            raise GeminiFailure('PRIVATE_AI_POLICY_REQUIRED',False)
        permit=await reserve_request(with_circuit=True)
        failure=None
        try:return await observed_call(method,operation,kwargs)
        except BaseException as error:failure=error;raise
        finally:
            if permit:
                try:await asyncio.wait_for(complete(permit,failure),timeout=2)
                except (Exception,asyncio.CancelledError):
                    try:logging.getLogger('lifeflow.model').error('circuit.persist_failed')
                    except Exception:pass

class BudgetedClient:
    def __init__(self, client):
        from types import SimpleNamespace
        self._client = client
        self.aio = SimpleNamespace(models=BudgetedModels(client.aio.models))

    def __getattr__(self, name):
        return getattr(self._client, name)
