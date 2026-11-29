
from contextlib import asynccontextmanager

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.core.config import settings
from psycopg.conninfo import make_conninfo


@asynccontextmanager
async def checkpoint_manager():
    database_url = make_conninfo(settings.DATABASE_URL, connect_timeout=5,
        options='-csearch_path=langgraph -cstatement_timeout=15000 -clock_timeout=5000')

    async with AsyncPostgresSaver.from_conn_string(
        database_url
    ) as checkpointer:
        await checkpointer.setup()
        yield checkpointer
