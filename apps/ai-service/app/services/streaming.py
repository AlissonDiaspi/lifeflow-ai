"""Bounded execution events. This is not fabricated token streaming."""
import asyncio
import json
from contextvars import ContextVar

progress_sink: ContextVar[object | None] = ContextVar('agent_progress_sink', default=None)

def publish_progress(payload):
    sink = progress_sink.get()
    if sink is None: return
    # No prompts, arguments, capability, retrieved content or model text in progress.
    allowed = {'event', 'execution_id', 'route', 'specialists', 'tool_name', 'tool_names', 'status', 'duration_ms', 'reason', 'tool_count'}
    safe = {k: v for k, v in payload.items() if k in allowed}
    try: sink(safe)
    except Exception: pass

async def chat_events(request, capability):
    from app.agents.gmail_tools import gmail_capability
    from app.services.chat_service import chat_service
    queue = asyncio.Queue(maxsize=64)
    def emit(payload):
        if not queue.full(): queue.put_nowait({'type': 'progress', 'data': payload})
    async def run():
        scope = gmail_capability.set(capability); token = progress_sink.set(emit)
        try:
            result = await asyncio.wait_for(chat_service.process(request), timeout=50)
            await queue.put({'type': 'result', 'data': result.model_dump(mode='json')})
        except Exception as error:
            from app.services.gemini_runtime import classify_failure
            failure = classify_failure(error)
            await queue.put({'type': 'error', 'code': failure.code, 'retryable': failure.retryable, 'retryAfterMs': failure.retry_after_ms})
        finally:
            progress_sink.reset(token); gmail_capability.reset(scope)
    task = asyncio.create_task(run())
    try:
        while True:
            try: item = await asyncio.wait_for(queue.get(), timeout=5)
            except TimeoutError:
                yield ': heartbeat\n\n'; continue
            yield 'data: ' + json.dumps(item, ensure_ascii=False) + '\n\n'
            if item['type'] in ('result', 'error'): break
    finally:
        if not task.done(): task.cancel()
        await asyncio.gather(task, return_exceptions=True)
