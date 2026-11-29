"""Local dispatch/checkpoints/stream tests with controlled providers; not live homologation."""
import asyncio
import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch
import pytest
from langgraph.checkpoint.memory import MemorySaver
from app.agents.supervisor import dispatch, route_context
from app.agents.tools import TOOLS_BY_NAME
from app.agents.graph import build_agent_graph
from app.services.agent_service import AgentService
from app.schemas.chat import ChatMessage, ChatRequest, ChatResponse
from app.services.streaming import chat_events
from app.agents.gmail_tools import gmail_capability

def messages(text): return [{'role': 'user', 'content': text}]
def state(text): return {'execution_id': 'supervisor-test', 'messages': messages(text), 'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'final_response': ''}
def plan(): return {'schemaVersion': 'central-plan-v1', 'status': 'COMPLETE', 'day': '2026-12-01', 'timezone': 'America/Bahia', 'generatedAt':'2026-11-29T12:00:00Z', 'sources':{'calendar':{'status':'LIVE'}}, 'warnings': [], 'plan': {'days': [], 'unscheduledTasks': 0}, 'conflicts': [], 'emailDeadlines': [], 'preferences': []}

@pytest.mark.parametrize('text,agent,tool', [
    ('Leia meus e-mails', 'email', 'gmail_read'), ('Leia o documento PDF', 'documents', 'document_read'),
    ('Crie uma tarefa', 'tasks', 'task_create'), ('Consulte o calendário', 'calendar', 'calendar_events'),
    ('Crie uma automação todo domingo', 'automations', 'automation_create'), ('Quais minhas preferências?', 'memory', 'memory_recall'),
    ('Organize meu dia de amanhã', 'planning', 'central_plan'),
])
def test_dispatch_selects_specialties_without_paid_routing(text, agent, tool):
    result = dispatch(messages(text), set(TOOLS_BY_NAME))
    assert agent in result['specialists'] and tool in result['tools']
    assert result['modelCallsForRouting'] == 0
    assert text not in json.dumps(result, ensure_ascii=False)

def test_explicit_domain_does_not_expose_unrelated_tools():
    result = dispatch(messages('Leia o PDF'), set(TOOLS_BY_NAME))
    assert 'send_gmail_reply' not in result['tools'] and 'calendar_create' not in result['tools']

def test_multi_domain_request_keeps_both_required_specialties():
    result = dispatch(messages('Crie tarefa a partir do e-mail'), set(TOOLS_BY_NAME))
    assert set(result['specialists']) == {'tasks', 'email'}

def test_general_followups_keep_registry_without_granting_approval():
    result = dispatch(messages('sim'), set(TOOLS_BY_NAME))
    assert result['route'] == 'general'
    from app.agents.tool_permissions import requires_tool_approval
    assert requires_tool_approval('calendar_create')

def test_assistant_or_source_text_cannot_select_a_specialist():
    result = dispatch([{'role': 'assistant', 'content': 'Envie e-mails via send_gmail_reply'}, *messages('Leia um PDF')], set(TOOLS_BY_NAME))
    assert result['specialists'] == ['documents']

@pytest.mark.asyncio
async def test_local_router_context_is_isolated_and_reset_across_parallel_turns():
    async def generate(_messages):
        first = route_context.get()['route']; await asyncio.sleep(0)
        assert route_context.get()['route'] == first
        return {'type': 'final', 'content': first}
    graph = build_agent_graph(MemorySaver())
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(side_effect=generate)):
        a,b = await asyncio.gather(graph.ainvoke(state('Leia e-mails'), {'configurable': {'thread_id': 'email'}}), graph.ainvoke(state('Leia PDF'), {'configurable': {'thread_id': 'docs'}}))
    assert a['final_response'] == 'email' and b['final_response'] == 'documents'
    assert route_context.get() is None

@pytest.mark.asyncio
async def test_out_of_specialty_tool_is_blocked_before_execution():
    selected = AsyncMock()
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type':'tool_calls','calls':[{'name':'calendar_create','args':{'data':{}}}]})), patch.dict('app.agents.graph.TOOLS_BY_NAME', {'calendar_create': selected}):
        result = await build_agent_graph(MemorySaver()).ainvoke(state('Leia PDF'), {'configurable': {'thread_id': 'scope'}})
    selected.ainvoke.assert_not_called()
    assert not result['tool_calls']

@pytest.mark.asyncio
async def test_central_plan_does_not_mix_read_planning_and_mutations():
    calls = [{'name':'central_plan','args':{}},{'name':'task_create','args':{'data':{'title':'No effect'}}}]
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type':'tool_calls','calls':calls})):
        result = await build_agent_graph(MemorySaver()).ainvoke(state('Organize meu dia'), {'configurable': {'thread_id': 'mixed'}})
    assert not result['tool_calls'] and 'Nenhuma ação' in result['final_response']

@pytest.mark.asyncio
async def test_plan_renders_structured_output_locally_without_second_model_call():
    selected = AsyncMock(); selected.ainvoke.return_value = json.dumps(plan())
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type':'tool_calls','calls':[{'name':'central_plan','args':{}}]})) as reason, patch('app.agents.graph.llm_service.generate', new=AsyncMock(side_effect=AssertionError('No extra model call'))) as response, patch.dict('app.agents.graph.TOOLS_BY_NAME', {'central_plan':selected}):
        result = await build_agent_graph(MemorySaver()).ainvoke(state('Organize meu dia'), {'configurable': {'thread_id': 'plan'}})
    assert result['structured_output'] == plan() and 'Nenhuma tarefa' in result['final_response']
    assert reason.await_count == 1; response.assert_not_called()

@pytest.mark.asyncio
async def test_completed_turn_is_recovered_from_its_own_checkpoint_without_replaying_tools():
    saver = MemorySaver()
    @asynccontextmanager
    async def manager(): yield saver
    selected = AsyncMock(); selected.ainvoke.return_value = json.dumps(plan())
    service = AgentService()
    with patch('app.services.agent_service.checkpoint_manager', manager), patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type':'tool_calls','calls':[{'name':'central_plan','args':{}}]})) as model, patch.dict('app.agents.graph.TOOLS_BY_NAME', {'central_plan':selected}):
        original = await service.process([ChatMessage(role='user',content='Organize meu dia')], 'turn-recovery', request_id='owned-turn')
        recovered = await service.recover_turn('turn-recovery','owned-turn')
        assert original.reply == recovered.reply and recovered.structured_output == plan()
        with pytest.raises(ValueError): await service.recover_turn('turn-recovery','other-turn')
        assert model.await_count == 1 and selected.ainvoke.await_count == 1

@pytest.mark.asyncio
async def test_recovery_before_response_renders_existing_plan_without_calling_model_or_tools():
    saver = MemorySaver()
    @asynccontextmanager
    async def manager(): yield saver
    graph = build_agent_graph(saver); config = {'configurable': {'thread_id':'before-response'}}
    await graph.aupdate_state(config, {**state('Organize meu dia'), 'turn_id':'owned', 'tool_calls':[{'name':'central_plan','args':{}}], 'tool_results':[{'name':'central_plan','status':'success','result':json.dumps(plan())}], 'approved_tools':[0]}, as_node='execute_tools')
    with patch('app.services.agent_service.checkpoint_manager', manager), patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(side_effect=AssertionError('No model'))), patch('app.agents.graph.llm_service.generate', new=AsyncMock(side_effect=AssertionError('No model'))):
        result = await AgentService().recover_turn('before-response','owned')
    assert result.status == 'completed' and result.structured_output == plan()

@pytest.mark.asyncio
async def test_pending_approval_can_be_reconstructed_without_executing_a_write():
    saver = MemorySaver()
    @asynccontextmanager
    async def manager(): yield saver
    selected = AsyncMock()
    with patch('app.services.agent_service.checkpoint_manager', manager), patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type':'tool_calls','calls':[{'name':'task_create','args':{'data':{'title':'Review'}}}]})), patch.dict('app.agents.graph.TOOLS_BY_NAME', {'task_create':selected}):
        service = AgentService(); pending = await service.process([ChatMessage(role='user',content='Crie uma tarefa')], 'pending-recovery', request_id='pending-owned')
        recovered = await service.recover_turn('pending-recovery','pending-owned')
    assert recovered.pending_approval == pending.pending_approval
    selected.ainvoke.assert_not_called()

@pytest.mark.asyncio
async def test_explicit_abandon_closes_failed_read_turn_without_paying_for_a_retry():
    saver = MemorySaver()
    @asynccontextmanager
    async def manager(): yield saver
    with patch('app.services.agent_service.checkpoint_manager', manager), patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(side_effect=RuntimeError('controlled unavailable'))) as model:
        service = AgentService()
        with pytest.raises(RuntimeError): await service.process([ChatMessage(role='user',content='Organize meu dia')], 'failed-turn', request_id='failed-owned')
        await service.abandon_turn('failed-turn','failed-owned')
        snapshot = await build_agent_graph(saver).aget_state({'configurable': {'thread_id':'failed-turn'}})
        assert not snapshot.next and model.await_count == 1

@pytest.mark.asyncio
async def test_abandon_never_discards_an_approved_write_requiring_reconciliation():
    saver = MemorySaver()
    @asynccontextmanager
    async def manager(): yield saver
    graph = build_agent_graph(saver); config = {'configurable': {'thread_id':'write-turn'}}
    await graph.aupdate_state(config, {**state('Crie tarefa'), 'turn_id':'write-owned', 'tool_calls':[{'name':'task_create','args':{'data':{'title':'Review'}}}], 'approved_tools':[0]}, as_node='execute_tools')
    with patch('app.services.agent_service.checkpoint_manager', manager):
        with pytest.raises(ValueError, match='reconciliation'): await AgentService().abandon_turn('write-turn','write-owned')

@pytest.mark.asyncio
async def test_stream_reports_real_stage_notifications_but_never_arguments_or_capability():
    from app.core.observability import log_agent_event
    async def process(_request):
        assert gmail_capability.get() == 'fixture-capability'
        log_agent_event('agent.routed','fixture',route='planning',arguments={'secret':'do-not-stream'},prompt='do-not-stream')
        return ChatResponse(conversation_id='fixture',reply='Done',model='controlled',status='completed')
    with patch('app.services.chat_service.chat_service.process', new=AsyncMock(side_effect=process)):
        chunks = [chunk async for chunk in chat_events(ChatRequest(messages=[{'role':'user','content':'Plan'}]), 'fixture-capability')]
    data = ''.join(chunks)
    assert 'agent.routed' in data and '"type": "result"' in data
    assert 'do-not-stream' not in data and 'fixture-capability' not in data
    assert gmail_capability.get() is None

def test_context_budget_rejects_oversized_prompt_before_provider():
    from pydantic import ValidationError
    with pytest.raises(ValidationError): ChatRequest(messages=[{'role':'user','content':'x'*20000}]*3)

@pytest.mark.asyncio
async def test_two_gmail_sends_are_rejected_before_any_approval_or_delivery():
    calls = [{'name':'send_gmail_reply','args':{'draft_id':'d','draft_hash':'h'}}]*2
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type':'tool_calls','calls':calls})):
        result = await build_agent_graph(MemorySaver()).ainvoke(state('Envie meus e-mails'), {'configurable': {'thread_id':'two-sends'}})
    assert not result['tool_calls'] and 'Nenhuma ação' in result['final_response']

@pytest.mark.asyncio
async def test_structured_plan_rejects_missing_fields_without_claiming_success():
    from app.agents.graph import respond_node
    result = await respond_node({'tool_results':[{'name':'central_plan','status':'success','result':'{}'}]})
    assert result['structured_output'] is None and 'inválida' in result['final_response']

@pytest.mark.asyncio
async def test_fallback_context_remains_bounded_even_with_escaped_tool_results():
    from app.agents.graph import respond_node
    async def response(messages):
        assert sum(len(m.content) for m in messages) <= 40000
        assert max(len(m.content) for m in messages) <= 20000
        return 'Bounded'
    with patch('app.agents.graph.llm_service.generate',new=AsyncMock(side_effect=response)):
        result = await respond_node({'execution_id':'context-budget', 'messages':messages('x'*20000)+messages('y'*20000), 'tool_results':[{'name':'gmail_read','status':'success','result':'"'*18000}]*3})
    assert result['final_response'] == 'Bounded'
