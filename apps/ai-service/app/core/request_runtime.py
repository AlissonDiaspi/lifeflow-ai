"""Content-free HTTP tracing, admission, body bounds and internal hop correlation."""
import asyncio
import json
import logging
import secrets
import time
from contextvars import ContextVar
from uuid import UUID, uuid4
from datetime import datetime,timezone
from app.core.config import settings
from app.services.model_observations import model_scope, context as model_context

request_id = ContextVar('request_id',default=None)
logger=logging.getLogger('lifeflow.http')
logger.setLevel(logging.INFO)
logger.propagate=False
if not logger.handlers:
    handler=logging.StreamHandler();handler.setFormatter(logging.Formatter('%(message)s'));logger.addHandler(handler)
measurements={'active':0,'rejected':0,'completed':0,'errors':0,'duration_ms':0.0}


def valid_uuid(value):
    try:return str(UUID(value)) if value else None
    except (TypeError,ValueError,AttributeError):return None


def internal_headers(capability):
    headers={'x-internal-api-key':settings.INTERNAL_API_KEY,'x-gmail-capability':capability}
    if request_id.get():headers['x-request-id']=request_id.get()
    execution=model_context.get().get('execution_id')
    if valid_uuid(execution):headers['x-agent-execution-id']=execution
    return headers


class RequestRuntimeMiddleware:
    def __init__(self,app):self.app=app
    async def __call__(self,scope,receive,send):
        if scope['type']!='http':return await self.app(scope,receive,send)
        headers={k.lower():v for k,v in scope.get('headers',[])}
        trusted=secrets.compare_digest(headers.get(b'x-internal-api-key',b''),settings.INTERNAL_API_KEY.encode())
        incoming=headers.get(b'x-request-id',b'').decode('ascii',errors='ignore')
        identifier=(valid_uuid(incoming) if trusted else None) or str(uuid4())
        agent=valid_uuid(headers.get(b'x-agent-execution-id',b'').decode('ascii',errors='ignore')) if trusted else None
        started=time.perf_counter();status=500;response_started=False
        async def reject(code,message):
            nonlocal status,response_started
            status=code;response_started=True
            await send({'type':'http.response.start','status':code,'headers':[(b'content-type',b'application/json'),(b'x-request-id',identifier.encode()),(b'cache-control',b'no-store')]})
            await send({'type':'http.response.body','body':json.dumps({'code':message,'requestId':identifier}).encode()})
        if measurements['active']>=4 and scope['path']!='/health/live':
            measurements['rejected']+=1;return await reject(503,'AI_CAPACITY')
        # Public health is cheap; every other route needs the internal key before consuming a body.
        if scope['path'] not in ('/health','/health/live') and not trusted:
            return await reject(401,'INTERNAL_AUTH_REQUIRED')
        if b'origin' in headers:return await reject(403,'BROWSER_ACCESS_NOT_ALLOWED')
        limit=14*1024*1024 if scope['path']=='/internal/documents/extract' else 512*1024
        try:length=int(headers.get(b'content-length',b'0'))
        except ValueError:return await reject(400,'INVALID_CONTENT_LENGTH')
        if length<0 or length>limit:return await reject(413,'BODY_TOO_LARGE')
        chunks=[];size=0
        # Read only a bounded body with a receive deadline. Model calls keep their own deadlines.
        async def body():
            nonlocal size
            while True:
                message=await receive()
                if message['type']=='http.disconnect':return False
                value=message.get('body',b'');size+=len(value)
                if size>limit:raise OverflowError
                chunks.append(value)
                if not message.get('more_body',False):return True
        measurements['active']+=1
        token=request_id.set(identifier)
        try:
            try:
                if not await asyncio.wait_for(body(),timeout=15):return
            except OverflowError:return await reject(413,'BODY_TOO_LARGE')
            except TimeoutError:return await reject(408,'BODY_RECEIVE_TIMEOUT')
            delivered=False
            async def replay():
                nonlocal delivered
                if not delivered:delivered=True;return {'type':'http.request','body':b''.join(chunks),'more_body':False}
                return await receive()
            async def safe_send(message):
                nonlocal response_started,status
                if message['type']=='http.response.start':
                    response_started=True;status=message['status']
                    message={**message,'headers':[*message.get('headers',[]),(b'x-request-id',identifier.encode()),(b'x-content-type-options',b'nosniff'),(b'cache-control',b'no-store')]}
                await send(message)
            with model_scope('internal-request',execution_id=agent,public_data=False):
                await self.app(scope,replay,safe_send)
        except Exception:
            if not response_started:await reject(500,'INTERNAL_ERROR')
            # Deliberately do not log exception repr, headers, URL or body.
        finally:
            request_id.reset(token);measurements['active']-=1;measurements['completed']+=1
            measurements['errors']+=int(status>=500);duration=round((time.perf_counter()-started)*1000,3)
            measurements['duration_ms']+=duration
            route=getattr(scope.get('route'),'path','unmatched')
            try:logger.info(json.dumps({'timestamp':datetime.now(timezone.utc).isoformat(),'event':'http.completed','service':'lifeflow-ai-service','requestId':identifier,'route':route,'method':scope['method'],'status':status,'duration_ms':duration}))
            except Exception:pass
