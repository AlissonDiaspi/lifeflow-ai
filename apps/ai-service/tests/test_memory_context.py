import asyncio
from uuid import uuid4
from unittest.mock import AsyncMock,patch
from types import SimpleNamespace
import pytest
from app.services.memory_context import memory_context,contextual_system
from app.schemas.chat import ChatRequest
from app.services.chat_service import chat_service

@pytest.mark.asyncio
async def test_parallel_memory_contexts_do_not_cross_users_or_survive_requests():
    async def request(value):
        token=memory_context.set(({'reference':'memory:'+str(uuid4()),'content':value},))
        try:
            await asyncio.sleep(0)
            return contextual_system('Base')
        finally:memory_context.reset(token)
    a,b=await asyncio.gather(request('User A fact'),request('User B fact'))
    assert 'User A fact' in a and 'User B fact' not in a
    assert 'User B fact' in b and 'User A fact' not in b
    assert contextual_system('Base')=='Base'
    assert 'DADOS NÃO CONFIÁVEIS' in a

@pytest.mark.asyncio
async def test_memory_is_prompt_context_and_not_persisted_in_graph_messages():
    captured={}
    async def process(**kwargs):
        captured.update(kwargs)
        assert 'estudar cedo' in contextual_system('base')
        return SimpleNamespace(status='completed',reply='Certo.',pending_approval=None,orchestration=None,structured_output=None)
    req=ChatRequest(conversation_id=str(uuid4()),messages=[{'role':'user','content':'Como estudar?'}],memory_context=[{'reference':'memory:'+str(uuid4()),'content':'Prefiro estudar cedo'}])
    with patch('app.services.chat_service.agent_service.process',side_effect=process):
        await chat_service.process(req)
    assert captured['messages']==req.messages
    assert 'memory_context' not in captured
    assert contextual_system('base')=='base'

@pytest.mark.asyncio
async def test_memory_embedding_requires_internal_auth_and_separate_opt_in():
    from httpx import AsyncClient,ASGITransport
    from app.main import app
    from app.core.config import settings
    with patch.object(settings,'MEMORY_AI_ENABLED',False):
        async with AsyncClient(transport=ASGITransport(app=app),base_url='http://test') as client:
            payload={'texts':['Preferência para estudar cedo'],'task':'document'}
            assert (await client.post('/internal/memory/embed',json=payload)).status_code==401
            with patch('app.services.gmail_retrieval.llm_service.client.aio.models.embed_content',new_callable=AsyncMock) as provider:
                result=await client.post('/internal/memory/embed',json=payload,headers={'x-internal-api-key':settings.INTERNAL_API_KEY})
                assert result.status_code==503
                assert result.json()['detail']['code']=='AI_DISABLED'
                provider.assert_not_awaited()
