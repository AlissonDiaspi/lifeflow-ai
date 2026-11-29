"""Controlled graph checks; real worker / Google evaluation is recorded separately."""
import json
from unittest.mock import AsyncMock, patch
import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from app.agents.graph import build_agent_graph, respond_node
from app.agents.automation_tools import AUTOMATION_TOOLS, AUTOMATION_WRITES, AUTOMATION_READS, automation_create, automation_tool_schema, automation_receipt
from app.agents.gmail_tools import gmail_capability
from app.agents.tool_permissions import requires_tool_approval

@pytest.mark.parametrize('tool', sorted(AUTOMATION_WRITES))
def test_automation_management_requires_approval(tool):
    assert requires_tool_approval(tool)

@pytest.mark.parametrize('tool', sorted(AUTOMATION_READS))
def test_history_and_rules_are_read_only(tool):
    assert not requires_tool_approval(tool)

@pytest.mark.asyncio
@pytest.mark.parametrize('approved', [True, False])
async def test_rule_stays_pending_until_a_human_decides_without_a_second_model_call(approved):
    proposal = {'type': 'tool_calls', 'calls': [{'name': 'automation_create', 'args': {'data': {'name': 'Semana', 'trigger': 'SCHEDULE', 'action': 'WEEKLY_PLAN'}}}]}
    selected = AsyncMock(); selected.ainvoke.return_value = json.dumps({'id': 'rule-test', 'action': 'CREATED', 'name': 'Semana'})
    graph = build_agent_graph(MemorySaver()); config = {'configurable': {'thread_id': 'automation-' + str(approved)}}
    state = {'execution_id': 'automation-test', 'messages': [{'role': 'user', 'content': 'Organize minha semana todo domingo'}], 'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'final_response': ''}
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value=proposal)) as model, patch('app.agents.graph.llm_service.generate', new=AsyncMock(side_effect=AssertionError('No second Gemini call'))) as response, patch.dict('app.agents.graph.TOOLS_BY_NAME', {'automation_create': selected}):
        pending = await graph.ainvoke(state, config=config)
        assert pending['__interrupt__'][0].value['tool_name'] == 'automation_create'
        selected.ainvoke.assert_not_called()
        result = await graph.ainvoke(Command(resume={'approved': approved}), config=config)
        assert ('Automação criada' if approved else 'rejeitada') in result['final_response']
        assert selected.ainvoke.await_count == int(approved)
        assert model.await_count == 1
        response.assert_not_called()

@pytest.mark.asyncio
@pytest.mark.parametrize('other', ['automation_create', 'task_create', 'calendar_create', 'send_gmail_reply'])
async def test_mixed_writes_are_rejected_before_any_effect(other):
    graph = build_agent_graph(MemorySaver())
    state = {'execution_id': 'mixed', 'messages': [{'role': 'user', 'content': 'test'}], 'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'final_response': ''}
    with patch('app.agents.graph.gemini_agent.generate', new=AsyncMock(return_value={'type': 'tool_calls', 'calls': [{'name': 'automation_create', 'args': {'data': {}}}, {'name': other, 'args': {}}]})):
        result = await graph.ainvoke(state, config={'configurable': {'thread_id': 'mixed-' + other}})
    assert not result['tool_calls']
    assert 'Nenhuma ação' in result['final_response']

@pytest.mark.asyncio
async def test_tools_require_context_before_any_network_request():
    token = gmail_capability.set(None)
    try:
        with patch('httpx.AsyncClient', side_effect=AssertionError('No anonymous request')):
            with pytest.raises(ValueError): await automation_create.ainvoke({'data': {}})
    finally: gmail_capability.reset(token)

def test_finite_function_declarations_have_no_arbitrary_objects():
    def inspect(value):
        if isinstance(value, list):
            for item in value: inspect(item)
        elif isinstance(value, dict):
            if value.get('type') == 'object': assert 'properties' in value and value.get('additionalProperties') is not True
            for item in value.values(): inspect(item)
    for selected in AUTOMATION_TOOLS: inspect(automation_tool_schema(selected))

def test_invalid_receipt_does_not_claim_creation():
    assert 'Automação criada' not in automation_receipt([{'name': 'automation_create', 'status': 'success', 'result': '{}'}])

@pytest.mark.asyncio
async def test_history_is_rendered_locally_without_paid_summarization():
    with patch('app.agents.graph.llm_service.generate', new=AsyncMock(side_effect=AssertionError('No paid response'))):
        reply = await respond_node({'tool_results': [{'name': 'automation_history', 'status': 'success', 'result': json.dumps([{'id': 'r', 'status': 'WAITING_APPROVAL', 'attempts': 1}])}]})
    assert 'WAITING_APPROVAL' in reply['final_response']
