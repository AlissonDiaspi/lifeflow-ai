
import asyncio
import sys

import pytest


@pytest.fixture(scope="session")
def event_loop_policy():
    """
    No Windows, o psycopg assíncrono precisa utilizar
    SelectorEventLoop em vez de ProactorEventLoop.

    Esta fixture configura a política de event loop
    utilizada pelo pytest-asyncio.
    """
    if sys.platform == "win32":
        return asyncio.WindowsSelectorEventLoopPolicy()

    return asyncio.get_event_loop_policy()
