
import asyncio
import selectors
import sys

import uvicorn
from app.core.config import settings


def main():
    if sys.platform == "win32":
        loop_factory = lambda: asyncio.SelectorEventLoop(
            selectors.SelectSelector()
        )
    else:
        loop_factory = asyncio.new_event_loop

    config = uvicorn.Config(
        "app.main:app",
        host=settings.HOST,
        port=settings.PORT,
        reload=False,
        access_log=False,
        loop="asyncio",
        http='h11',h11_max_incomplete_event_size=16384,
    )

    server = uvicorn.Server(config)

    with asyncio.Runner(loop_factory=loop_factory) as runner:
        runner.run(server.serve())


if __name__ == "__main__":
    main()
