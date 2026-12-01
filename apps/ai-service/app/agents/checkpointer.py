
from contextlib import asynccontextmanager

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.core.config import settings
from app.core.database import pool_for
import asyncio

setup_locks={}
prepared=set()


@asynccontextmanager
async def checkpoint_manager():
    pool=await pool_for('checkpoints')
    checkpointer=AsyncPostgresSaver(pool)
    if pool not in prepared:
        lock=setup_locks.setdefault(pool,asyncio.Lock())
        async with lock:
            if pool not in prepared:await checkpointer.setup();prepared.add(pool)
    yield checkpointer
