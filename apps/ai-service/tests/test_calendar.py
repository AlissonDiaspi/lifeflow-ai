"""Controlled behavior tests; live Google/Gemini homologation is separate."""
import json
from unittest.mock import AsyncMock,patch
import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from app.agents.graph import build_agent_graph,respond_node
from app.agents.calendar_agent import CALENDAR_WRITES,CALENDAR_READS,calendar_receipt,calendar_system
from app.agents.calendar_tools import CALENDAR_TOOLS,calendar_tool_schema,calendar_create
from app.agents.gmail_tools import gmail_capability
from app.agents.tool_permissions import requires_tool_approval

def state():return {'execution_id':'calendar-test','messages':[{'role':'user','content':'Agende minha tarefa'}],'tool_calls':[],'tool_results':[],'approved_tools':[],'final_response':''}

@pytest.mark.parametrize('name',sorted(CALENDAR_WRITES))
def test_every_calendar_write_requires_approval(name):
    assert requires_tool_approval(name)
    assert name in {t.name for t in CALENDAR_TOOLS}

@pytest.mark.parametrize('name',sorted(CALENDAR_READS))
def test_calendar_reads_do_not_grant_write_permission(name):assert not requires_tool_approval(name)

@pytest.mark.asyncio
@pytest.mark.parametrize('approved',[True,False])
async def test_calendar_proposal_waits_then_returns_a_local_receipt(approved):
    proposal={'type':'tool_calls','calls':[{'name':'calendar_create','args':{'data':{'calendarId':'fixture','event':{'title':'Fixture','start':'2026-12-01T12:00:00Z','end':'2026-12-01T12:30:00Z'}}}}]}
    selected=AsyncMock();selected.ainvoke.return_value=json.dumps({'mutationId':'mutation-fixture','status':'SUCCEEDED','action':'CREATE','eventId':'event-fixture'})
    graph=build_agent_graph(MemorySaver());config={'configurable':{'thread_id':'calendar-'+str(approved)}}
    with patch('app.agents.graph.gemini_agent.generate',new=AsyncMock(return_value=proposal)) as model,patch('app.agents.graph.llm_service.generate',new=AsyncMock(side_effect=AssertionError('No second Gemini call'))) as response,patch.dict('app.agents.graph.TOOLS_BY_NAME',{'calendar_create':selected}):
        pending=await graph.ainvoke(state(),config=config);assert pending['__interrupt__'][0].value['tool_name']=='calendar_create';selected.ainvoke.assert_not_called()
        result=await graph.ainvoke(Command(resume={'approved':approved}),config=config)
        assert ('Compromisso criado' if approved else 'rejeitada') in result['final_response']
        assert selected.ainvoke.await_count==int(approved)
        assert model.await_count==1
        response.assert_not_called()

@pytest.mark.asyncio
@pytest.mark.parametrize('other',['calendar_delete','task_create','send_gmail_reply'])
async def test_calendar_multi_write_proposal_never_executes_partially(other):
    proposal={'type':'tool_calls','calls':[{'name':'calendar_create','args':{'data':{}}},{'name':other,'args':{}}]}
    graph=build_agent_graph(MemorySaver())
    with patch('app.agents.graph.gemini_agent.generate',new=AsyncMock(return_value=proposal)):
        result=await graph.ainvoke(state(),config={'configurable':{'thread_id':'multi-calendar-'+other}})
    assert result['tool_calls']==[]
    assert 'Nenhuma ação' in result['final_response']

@pytest.mark.parametrize('status',['UNKNOWN','SENDING','FAILED','PENDING','CANCELLED'])
def test_uncertain_or_failed_receipts_never_claim_success(status):
    result=calendar_receipt([{'name':'calendar_create','status':'success','result':json.dumps({'mutationId':'m','status':status,'action':'CREATE','eventId':'e'})}])
    assert 'Compromisso criado' not in result
    assert 'não confirmada' in result

@pytest.mark.asyncio
async def test_read_response_uses_actual_private_placeholder_without_another_model_call():
    event={'id':'e','title':'Compromisso privado','start':{'dateTime':'2026-12-01T12:00:00Z'}}
    with patch('app.agents.graph.llm_service.generate',new=AsyncMock(side_effect=AssertionError('No paid response'))):
        reply=await respond_node({'tool_results':[{'name':'calendar_read','status':'success','result':json.dumps(event)}]})
    assert 'Compromisso privado' in reply['final_response']
    assert '2026-12-01' in reply['final_response']

@pytest.mark.asyncio
async def test_calendar_tools_require_authenticated_context_before_network():
    token=gmail_capability.set(None)
    try:
        with patch('httpx.AsyncClient',side_effect=AssertionError('No anonymous request')):
            with pytest.raises(ValueError):await calendar_create.ainvoke({'data':{}})
    finally:gmail_capability.reset(token)

def test_unavailable_availability_is_not_reported_as_free_time():
    reply=calendar_receipt([{'name':'calendar_conflicts','status':'success','result':json.dumps({'available':False,'busy':[]})}])
    assert 'Nenhum conflito' not in reply
    assert 'Não foi possível confirmar' in reply

def test_calendar_function_declarations_have_typed_finite_dto_fields():
    def inspect(value):
        if isinstance(value,list):
            for item in value:inspect(item)
        elif isinstance(value,dict):
            if value.get('type')=='object':assert 'properties' in value and value.get('additionalProperties') is not True
            for item in value.values():inspect(item)
    for selected in CALENDAR_TOOLS:inspect(calendar_tool_schema(selected))
    assert 'PREPARAR' in calendar_system('base')
