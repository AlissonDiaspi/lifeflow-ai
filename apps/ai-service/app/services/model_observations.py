"""Durable, content-free metadata at the single budgeted SDK boundary.

STARTED is committed before dispatch. A process crash can leave STARTED: its
provider outcome/cost is unknown, and is never silently replayed by telemetry.
"""
import asyncio
import hashlib
import json
import logging
import math
import re
import time
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from functools import lru_cache, wraps
from pathlib import Path
from uuid import UUID, uuid4

from psycopg import AsyncConnection
from psycopg.conninfo import conninfo_to_dict
from psycopg.types.json import Jsonb
from app.core.config import settings

context = ContextVar('model_observation_context', default={})
logger = logging.getLogger('lifeflow.model')


def connection_options():
    # Preserve an explicitly configured search_path (including isolated test schemas).
    existing = conninfo_to_dict(settings.DATABASE_URL).get('options', '')
    return existing + ' -c statement_timeout=1500 -c lock_timeout=1000'


@contextmanager
def model_scope(operation, *, execution_id=None, public_data=None):
    if not re.fullmatch(r'[a-z0-9_-]{1,64}', operation): raise ValueError('Invalid operation')
    if public_data is not None and type(public_data) is not bool:raise ValueError('Invalid data scope')
    inherited = context.get()
    token = context.set({'operation': operation, 'execution_id': execution_id or inherited.get('execution_id'),
        'public_data':inherited.get('public_data',False) if public_data is None else public_data})
    try: yield
    finally: context.reset(token)


def model_operation(operation):
    def decorate(function):
        @wraps(function)
        async def measured(*args, **kwargs):
            with model_scope(operation): return await function(*args, **kwargs)
        return measured
    return decorate


@lru_cache(maxsize=1)
def artifact_hash():
    # Static source bundle versions every prompt, schema, tool and routing change;
    # dynamic system context (private memory/user data) is deliberately excluded.
    root = Path(__file__).resolve().parents[1]
    digest = hashlib.sha256()
    for path in sorted(root.rglob('*.py')):
        digest.update(path.relative_to(root).as_posix().encode())
        digest.update(b'\0'); digest.update(path.read_bytes()); digest.update(b'\0')
    return digest.hexdigest()


def safe_config(kwargs):
    config = kwargs.get('config')
    value = lambda key: config.get(key) if isinstance(config, dict) else getattr(config, key, None)
    result = {}
    for key in ('temperature', 'top_p', 'top_k', 'max_output_tokens', 'output_dimensionality'):
        item = value(key)
        if item is None or (type(item) in (int, float) and math.isfinite(item)): result[key] = item
    for key, allowed in {'task_type': {'RETRIEVAL_QUERY', 'RETRIEVAL_DOCUMENT', 'SEMANTIC_SIMILARITY', 'CLASSIFICATION', 'CLUSTERING'},
                         'response_mime_type': {'application/json', 'text/plain'}}.items():
        item = value(key)
        if isinstance(item, str) and item in allowed: result[key] = item
    thinking = value('thinking_config')
    if thinking is not None:
        budget = thinking.get('thinking_budget') if isinstance(thinking, dict) else getattr(thinking, 'thinking_budget', None)
        if type(budget) is int: result['thinking_budget'] = budget
    names = []
    tools = value('tools')
    if isinstance(tools, list):
        for tool in tools[:64]:
            declarations = tool.get('function_declarations') if isinstance(tool, dict) else getattr(tool, 'function_declarations', None)
            if not isinstance(declarations, list): continue
            for declaration in declarations[:64]:
                name = declaration.get('name') if isinstance(declaration, dict) else getattr(declaration, 'name', None)
                if isinstance(name, str) and re.fullmatch(r'[a-z][a-z0-9_]{0,63}', name): names.append(name)
    result['declared_tools'] = sorted(set(names))
    return result


def token_usage(response):
    usage = getattr(response, 'usage_metadata', None)
    counts = {}
    for label, field in (('input_tokens', 'prompt_token_count'), ('output_tokens', 'candidates_token_count'),
                         ('cached_input_tokens', 'cached_content_token_count'), ('thinking_tokens', 'thoughts_token_count'),
                         ('total_tokens', 'total_token_count')):
        value = getattr(usage, field, None)
        counts[label] = value if type(value) is int and value >= 0 else None
    return counts


def cost_estimate(model, usage):
    result = {'estimated_usd': None, 'cost_status': 'UNKNOWN', 'pricing_version': settings.AI_PRICING_VERSION}
    if model != settings.GEMINI_MODEL or settings.AI_PRICING_VERSION == 'unconfigured': return result
    incoming, outgoing = usage['input_tokens'], usage['output_tokens']
    if incoming is None or outgoing is None: return result
    cached, thoughts = usage['cached_input_tokens'] or 0, usage['thinking_tokens'] or 0
    if cached > incoming: return result
    input_rate, output_rate = settings.AI_INPUT_USD_PER_MILLION, settings.AI_OUTPUT_USD_PER_MILLION
    cache_rate = settings.AI_CACHED_INPUT_USD_PER_MILLION
    if input_rate is None or output_rate is None or (cached and cache_rate is None): return result
    amount = ((incoming-cached)*input_rate + cached*(cache_rate or 0) + (outgoing+thoughts)*output_rate)/1_000_000
    return {**result, 'estimated_usd': amount, 'cost_status': 'OPERATOR_ESTIMATE'}


async def begin_observation(operation, kwargs):
    from app.services.gemini_runtime import GeminiFailure
    scope = context.get()
    execution = scope.get('execution_id')
    try: execution = str(UUID(execution)) if execution else None
    except (ValueError, TypeError, AttributeError): execution = None
    config = safe_config(kwargs)
    identifier = str(uuid4())
    model = kwargs.get('model', 'unknown')
    if not isinstance(model, str) or not re.fullmatch(r'[a-zA-Z0-9_./:-]{1,160}', model): model = 'unknown'
    try:
        async with await AsyncConnection.connect(settings.DATABASE_URL, connect_timeout=2,
                options=connection_options()) as conn:
            await conn.execute('''INSERT INTO "ModelObservation"
                ("id","operation","model","executionId","releaseVersion","artifactHash","configHash","metadata")
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s)''', (identifier, scope.get('operation', operation), model,
                execution, settings.AI_RELEASE_VERSION, artifact_hash(),
                hashlib.sha256(json.dumps(config,sort_keys=True).encode()).hexdigest(), Jsonb({'config': config})))
    except Exception:
        # Fail before the provider, with a typed retryable error; no sensitive DB diagnostic.
        raise GeminiFailure('METRICS_UNAVAILABLE', True, retry_after_ms=60000) from None
    return identifier, model


async def finish_observation(identifier, status, metadata):
    async with await AsyncConnection.connect(settings.DATABASE_URL, connect_timeout=2,
            options=connection_options()) as conn:
        await conn.execute('''UPDATE "ModelObservation" SET "status"=%s,"completedAt"=%s,
            "metadata"="metadata" || %s WHERE "id"=%s AND "status"='STARTED' ''',
            (status, datetime.now(timezone.utc), Jsonb(metadata), identifier))


async def observed_call(method, operation, kwargs):
    # SDK dispatch still happens exactly once, after the shared quota reservation.
    try:
        identifier, model = await asyncio.wait_for(begin_observation(operation, kwargs), timeout=3)
    except TimeoutError:
        from app.services.gemini_runtime import GeminiFailure
        raise GeminiFailure('METRICS_UNAVAILABLE', True, retry_after_ms=60000) from None
    started = time.perf_counter(); response = None; status = 'FAILED'; metadata = {}
    try:
        response = await method(**kwargs)
        status = 'RETURNED'
        metadata.update(token_usage(response))
        metadata.update(cost_estimate(model, metadata))
        version = getattr(response, 'model_version', None)
        if isinstance(version, str) and re.fullmatch(r'[a-zA-Z0-9_./:-]{1,160}', version): metadata['provider_model_version'] = version
        return response
    except asyncio.CancelledError:
        status = 'CANCELLED'; metadata['error_code'] = 'CANCELLED_OUTCOME_UNKNOWN'; raise
    except Exception as error:
        from app.services.gemini_runtime import classify_failure
        failure = classify_failure(error)
        metadata.update(error_code=failure.code, retryable=failure.retryable, http_status=failure.status_code)
        raise
    finally:
        metadata['duration_ms'] = round((time.perf_counter() - started)*1000, 3)
        try:
            await asyncio.wait_for(finish_observation(identifier, status, metadata), timeout=2)
        except (Exception, asyncio.CancelledError):
            # Never turn a successful paid response into a retry because metrics failed.
            # STARTED remains explicitly unresolved, rather than recording a fake success.
            try:logger.error('model.observation_finish_failed id=%s', identifier)
            except Exception:pass
