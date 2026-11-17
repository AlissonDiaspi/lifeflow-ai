
from contextlib import asynccontextmanager

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.core.config import settings


@asynccontextmanager
async def checkpoint_manager():
    database_url = settings.DATABASE_URL

    # Define o schema utilizado pelo LangGraph.
    # O search_path é aplicado à conexão PostgreSQL.
    separator = "&" if "?" in database_url else "?"
    database_url = (
        f"{database_url}{separator}"
        "options=-csearch_path%3Dlanggraph"
    )

    async with AsyncPostgresSaver.from_conn_string(
        database_url
    ) as checkpointer:
        await checkpointer.setup()
        yield checkpointer
