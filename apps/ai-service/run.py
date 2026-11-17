
import asyncio
import selectors
import sys

import uvicorn


def main():
    if sys.platform == "win32":
        loop_factory = lambda: asyncio.SelectorEventLoop(
            selectors.SelectSelector()
        )
    else:
        loop_factory = asyncio.new_event_loop

    config = uvicorn.Config(
        "app.main:app",
        host="127.0.0.1",
        port=8000,
        reload=False,
        loop="asyncio",
    )

    server = uvicorn.Server(config)

    with asyncio.Runner(loop_factory=loop_factory) as runner:
        runner.run(server.serve())


if __name__ == "__main__":
    main()
