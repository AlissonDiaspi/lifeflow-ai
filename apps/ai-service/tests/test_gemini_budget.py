import asyncio
import os
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4
import pytest
from psycopg import AsyncConnection, sql
from psycopg.conninfo import make_conninfo
from app.core.config import settings
from app.services.gemini_budget import BudgetedModels, budget_window, reserve_request
from app.services.gemini_runtime import GeminiFailure

def test_budget_day_follows_pacific_reset():
    assert budget_window(datetime(2026,11,28,7,59,tzinfo=timezone.utc)) == ('2026-11-27',60)
    assert budget_window(datetime(2026,11,28,8,0,tzinfo=timezone.utc)) == ('2026-11-28',86400)

@pytest.mark.asyncio
async def test_budget_denial_never_calls_provider(monkeypatch):
    monkeypatch.setattr(settings,'GEMINI_DATA_HANDLING','no_training')
    reserve = AsyncMock(side_effect=GeminiFailure('LOCAL_DAILY_BUDGET',True))
    monkeypatch.setattr('app.services.gemini_budget.reserve_request', reserve)
    provider = SimpleNamespace(generate_content=AsyncMock(),embed_content=AsyncMock())
    client = BudgetedModels(provider)
    for method in (client.generate_content, client.embed_content):
        with pytest.raises(GeminiFailure):
            await method(model='test')
    provider.generate_content.assert_not_called()
    provider.embed_content.assert_not_called()

@pytest.mark.asyncio
@pytest.mark.skipif(os.getenv('RUN_GEMINI_BUDGET_DB') != '1',reason='Explicit PostgreSQL integration opt-in')
async def test_concurrent_reservations_survive_restart_and_never_exceed_twenty(monkeypatch):
    schema = 'budget_test_'+uuid4().hex
    url = settings.DATABASE_URL
    async with await AsyncConnection.connect(url) as admin:
        await admin.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))
    try:
        monkeypatch.setattr(settings,'DATABASE_URL',make_conninfo(url,options='-c search_path='+schema))
        monkeypatch.setattr(settings,'GEMINI_DAILY_REQUEST_LIMIT',20)
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            migration = Path(__file__).resolve().parents[2]/'api/prisma/migrations/20261128000000_gemini_daily_budget/migration.sql'
            await conn.execute(migration.read_text(encoding='utf-8'))
        results = await asyncio.gather(*(reserve_request() for _ in range(24)),return_exceptions=True)
        assert sum(r is None for r in results)==20
        assert sum(isinstance(r,GeminiFailure) and r.code=='LOCAL_DAILY_BUDGET' for r in results)==4
        # A separate connection must still see the exhausted budget.
        with pytest.raises(GeminiFailure,match='LOCAL_DAILY_BUDGET'):
            await reserve_request()
        async with await AsyncConnection.connect(settings.DATABASE_URL) as conn:
            cursor = await conn.execute('SELECT "calls" FROM "GeminiDailyUsage"')
            assert (await cursor.fetchone())[0]==20
    finally:
        async with await AsyncConnection.connect(url) as admin:
            await admin.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))
