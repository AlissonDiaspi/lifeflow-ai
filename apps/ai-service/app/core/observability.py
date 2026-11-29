
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4


logger = logging.getLogger("lifeflow.agent")
logger.setLevel(logging.INFO)
logger.propagate = False

if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)


def new_execution_id() -> str:
    return str(uuid4())


def monotonic_ms() -> float:
    return time.perf_counter() * 1000


def log_agent_event(
    event: str,
    execution_id: str,
    **fields: Any,
) -> None:
    payload = {
        "timestamp": datetime.now(
            timezone.utc
        ).isoformat(),
        "service": "lifeflow-ai-service",
        "component": "agent_core",
        "event": event,
        "execution_id": execution_id,
        **{key: value for key, value in fields.items() if key in {
            'route','specialists','tool_name','tool_names','status','duration_ms','reason','tool_count',
            'message_count','error_type','timeout_seconds','requested_count','allowed_count','approved',
        }},
    }
    from app.services.streaming import publish_progress
    publish_progress(payload)

    logger.info(
        json.dumps(
            payload,
            ensure_ascii=False,
            default=str,
        )
    )
