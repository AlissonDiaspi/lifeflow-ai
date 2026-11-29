"""Controlled regression tests; real homologation is recorded separately."""
import json
from unittest.mock import AsyncMock, patch
import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from app.agents.graph import build_agent_graph,respond_node
from app.agents.productivity_agent import PRODUCTIVITY_WRITES,PRODUCTIVITY_READS,receipt_response,productivity_context,productivity_system
from app.agents.productivity_tools import PRODUCTIVITY_TOOLS,task_create
from app.agents.productivity_tools import productivity_tool_schema
from app.agents.tool_permissions import requires_tool_approval
from app.agents.gmail_tools import gmail_capability
from app.schemas.chat import ChatRequest
from app.services.chat_service import chat_service

def initial():
    return {'execution_id':'productivity-test','messages':[{'role':'user','content':'Crie uma tarefa real'}],'tool_calls':[],'tool_results':[],'approved_tools':[],'final_response':''}

@pytest.mark.parametrize('name',sorted(PRODUCTIVITY_WRITES))
def test_every_productivity_write_requires_approval(name):
    assert requires_tool_approval(name)
    assert name in {t.name for t in PRODUCTIVITY_TOOLS}

@pytest.mark.parametrize('name',sorted(PRODUCTIVITY_READS))
def test_reads_are_available_without_write_approval(name):
    assert not requires_tool_approval(name)

@pytest.mark.asyncio
@pytest.mark.parametrize('approved',[True,False])
async def test_one_reasoning_call_then_approval_and_local_receipt(approved):
    proposal={'type':'tool_calls','calls':[{'name':'task_create','args':{'data':{'title':'Teste'}}}]}
    tool=AsyncMock();tool.ainvoke.return_value=json.dumps({'action':'CREATED','id':'fixture-id','version':1})
    graph=build_agent_graph(MemorySaver());config={'configurable':{'thread_id':f'productivity-{approved}'}}
    with patch('app.agents.graph.gemini_agent.generate',new=AsyncMock(return_value=proposal)) as model,patch('app.agents.graph.llm_service.generate',new=AsyncMock(side_effect=AssertionError('No paid receipt'))) as response,patch.dict('app.agents.graph.TOOLS_BY_NAME',{'task_create':tool}):
        pending=await graph.ainvoke(initial(),config=config)
        assert pending['__interrupt__'][0].value['tool_name']=='task_create'
        tool.ainvoke.assert_not_called()
        completed=await graph.ainvoke(Command(resume={'approved':approved}),config=config)
        assert not completed.get('__interrupt__')
        assert ('Tarefa criada' if approved else 'rejeitada') in completed['final_response']
        assert tool.ainvoke.await_count==int(approved)
        assert model.await_count==1
        response.assert_not_called()

@pytest.mark.asyncio
@pytest.mark.parametrize('other',['task_delete','send_gmail_reply','simulate_sensitive_action'])
async def test_multiple_sensitive_operations_are_rejected_before_any_execution(other):
    proposal={'type':'tool_calls','calls':[{'name':'task_create','args':{'data':{'title':'Teste'}}},{'name':other,'args':{}}]}
    graph=build_agent_graph(MemorySaver())
    with patch('app.agents.graph.gemini_agent.generate',new=AsyncMock(return_value=proposal)),patch('app.agents.graph.execute_tools_node',new=AsyncMock(side_effect=AssertionError('No partial writes'))):
        result=await graph.ainvoke(initial(),config={'configurable':{'thread_id':'multi-'+other}})
    assert result['tool_calls']==[]
    assert 'Nenhuma ação' in result['final_response']

@pytest.mark.parametrize('status',['error','timeout','rejected'])
def test_receipts_never_claim_failed_or_rejected_actions_succeeded(status):
    reply=receipt_response([{'name':'task_create','status':status,'result':'{"action":"CREATED","id":"unsafe"}'}])
    assert 'Tarefa criada' not in reply
    assert 'unsafe' not in reply

@pytest.mark.asyncio
async def test_private_placeholder_and_local_plan_response_need_no_model():
    plan={'timezone':'America/Bahia','days':[{'date':'2026-11-30','allocatedMinutes':30,'capacityMinutes':60,'slots':[{'title':'Tarefa privada','start':'2026-11-30T12:00:00Z','minutes':30,'deadlineMissed':False}]}],'unscheduledTasks':0,'calendarNotice':'Calendário externo indisponível.'}
    with patch('app.agents.graph.llm_service.generate',new=AsyncMock(side_effect=AssertionError('No paid plan response'))):
        result=await respond_node({'tool_results':[{'name':'task_plan','status':'success','result':json.dumps(plan)}]})
    assert '09:00' in result['final_response']
    assert 'Tarefa privada' in result['final_response']
    assert 'indisponível' in result['final_response']

@pytest.mark.asyncio
async def test_missing_authenticated_context_fails_before_network():
    token=gmail_capability.set(None)
    try:
        with patch('httpx.AsyncClient',side_effect=AssertionError('No anonymous network')):
            with pytest.raises(ValueError): await task_create.ainvoke({'data':{'title':'Teste'}})
    finally: gmail_capability.reset(token)

@pytest.mark.asyncio
async def test_productivity_context_is_request_scoped_and_cleared_after_failure():
    request=ChatRequest(messages=[{'role':'user','content':'Planeje amanhã'}],productivity_context={'now':'2026-11-28T12:00:00-03:00','timezone':'America/Bahia'})
    async def generate(**_kwargs):
        system=productivity_system('base')
        assert 'America/Bahia' in system and '2026-11-28' in system
        raise RuntimeError('controlled failure')
    with patch('app.services.chat_service.agent_service.process',side_effect=generate):
        with pytest.raises(RuntimeError): await chat_service.process(request)
    assert productivity_context.get() is None
    assert productivity_system('base')=='base'

def test_context_requires_aware_clock_and_valid_timezone():
    for context in [{'now':'2026-11-28T12:00:00','timezone':'America/Bahia'},{'now':'2026-11-28T12:00:00Z','timezone':'Invalid/Zone'}]:
        with pytest.raises(ValueError): ChatRequest(messages=[{'role':'user','content':'Teste'}],productivity_context=context)

def test_productivity_function_declarations_have_finite_nested_dto_fields():
    def inspect(schema):
        if isinstance(schema,list):
            for value in schema: inspect(value)
        elif isinstance(schema,dict):
            if schema.get('type')=='object':
                assert 'properties' in schema
                assert schema.get('additionalProperties') is not True
            for value in schema.values(): inspect(value)
    for selected in PRODUCTIVITY_TOOLS: inspect(productivity_tool_schema(selected))
