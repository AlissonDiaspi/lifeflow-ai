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

async def reserve_request():
    # Imported lazily to avoid coupling the budget to SDK initialization.
    from app.services.gemini_runtime import GeminiFailure
    day, delay = budget_window()
    limit = settings.GEMINI_DAILY_REQUEST_LIMIT
    if limit == 0:
        raise GeminiFailure("LOCAL_DAILY_BUDGET", True, retry_after_ms=delay*1000)
    try:
        async with await AsyncConnection.connect(settings.DATABASE_URL, connect_timeout=3) as conn:
            cursor = await conn.execute('''
                INSERT INTO "GeminiDailyUsage" ("scope","day","calls","updatedAt")
                VALUES ('default',%s,1,CURRENT_TIMESTAMP)
                ON CONFLICT ("scope","day") DO UPDATE
                SET "calls"="GeminiDailyUsage"."calls"+1,"updatedAt"=CURRENT_TIMESTAMP
                WHERE "GeminiDailyUsage"."calls" < %s
                RETURNING "calls"
            ''', (day, limit))
            reserved = await cursor.fetchone()
    except Exception:
        # No unmetered fallback if persistence is unavailable.
        raise GeminiFailure("BUDGET_UNAVAILABLE", True, retry_after_ms=60000) from None
    if reserved is None:
        raise GeminiFailure("LOCAL_DAILY_BUDGET", True, retry_after_ms=delay*1000)

class BudgetedModels:
    def __init__(self, models):
        self._models = models

    async def generate_content(self, **kwargs):
        await reserve_request()
        return await self._models.generate_content(**kwargs)

    async def embed_content(self, **kwargs):
        await reserve_request()
        return await self._models.embed_content(**kwargs)

class BudgetedClient:
    def __init__(self, client):
        from types import SimpleNamespace
        self._client = client
        self.aio = SimpleNamespace(models=BudgetedModels(client.aio.models))

    def __getattr__(self, name):
        return getattr(self._client, name)
