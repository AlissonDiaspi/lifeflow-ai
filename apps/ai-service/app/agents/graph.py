
import asyncio
import json

from langgraph.graph import END, StateGraph
from langgraph.types import interrupt

from app.agents.gemini_agent import gemini_agent
from app.agents.state import AgentState
from app.agents.tool_permissions import (
    get_tool_policy,
    requires_tool_approval,
)
from app.agents.tools import TOOLS_BY_NAME, AGENT_TOOLS
from app.core.observability import (
    log_agent_event,
    monotonic_ms,
)
from app.schemas.chat import ChatMessage
from app.services.llm_service import llm_service
from app.agents.productivity_agent import PRODUCTIVITY_WRITES,uses_receipt,receipt_response
from app.agents.calendar_agent import CALENDAR_WRITES,CALENDAR_READS,uses_calendar_receipt,calendar_receipt
from app.agents.automation_tools import AUTOMATION_WRITES, uses_automation_receipt, automation_receipt
from app.agents.supervisor import dispatch, route_context
from app.agents.planning_tools import planning_receipt
from app.services.model_observations import model_scope


MAX_TOOL_CALLS = 3
TOOL_TIMEOUT_SECONDS = 10


def supervisor_node(state: AgentState):
    routing = dispatch(state['messages'], {t.name for t in AGENT_TOOLS})
    log_agent_event('agent.routed', state['execution_id'], route=routing['route'], specialists=routing['specialists'], tool_count=len(routing['tools']), reason=routing['reason'])
    return {'routing': routing, 'structured_output': None}

async def reason_node(state: AgentState):
    started_at = monotonic_ms()
    token = route_context.set(state.get('routing'))
    try:
        with model_scope('agent-reason-v1', execution_id=state['execution_id']):
            result = await gemini_agent.generate(state["messages"])
    finally:
        route_context.reset(token)

    duration = round(monotonic_ms() - started_at, 2)

    if result["type"] == "tool_calls":
        calls = result["calls"]
        if any(not isinstance(c.get('args'), dict) or len(json.dumps(c['args'], ensure_ascii=False)) > 16000 for c in calls):
            return {'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'final_response': 'Argumentos de ferramenta excedem os limites. Nenhuma ação foi executada.'}
        if any(c.get('name') not in state.get('routing', {}).get('tools', list(TOOLS_BY_NAME)) for c in calls):
            return {'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'final_response': 'A ferramenta solicitada não pertence à especialidade selecionada. Especifique a operação e a fonte desejadas. Nenhuma ação foi executada.'}
        if any(c.get('name') == 'central_plan' for c in calls) and len(calls) != 1:
            return {'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'final_response': 'Solicite o planejamento separadamente de alterações. Nenhuma ação foi executada.'}

        # A capability identifies exactly one persisted approval. Never partially execute a multi-write proposal.
        if sum(requires_tool_approval(c['name']) for c in calls)>1:
            return {'tool_calls':[],'tool_results':[],'approved_tools':[],'final_response':'Envie uma alteração por mensagem para revisar e aprovar cada operação. Nenhuma ação foi executada.'}

        log_agent_event(
            event="agent.tool_requested",
            execution_id=state["execution_id"],
            tool_names=[call["name"] for call in calls],
            tool_count=len(calls),
            duration_ms=duration,
        )

        if len(calls) > MAX_TOOL_CALLS:
            log_agent_event(
                event="agent.tool_limit_exceeded",
                execution_id=state["execution_id"],
                requested_count=len(calls),
                allowed_count=MAX_TOOL_CALLS,
            )
            raise ValueError("Limite de ferramentas excedido.")

        return {
            "tool_calls": calls,
            "tool_results": [],
            "approved_tools": [],
            "final_response": "",
        }

    log_agent_event(
        event="agent.direct_response",
        execution_id=state["execution_id"],
        duration_ms=duration,
    )

    return {
        "tool_calls": [],
        "tool_results": [],
        "approved_tools": [],
        "final_response": result["content"],
    }


def approval_gate_node(state: AgentState):
    """
    Verifica todas as permissões antes de executar
    qualquer ferramenta.

    Este nó não executa ferramentas nem realiza
    efeitos externos.
    """
    approved_tools = []
    rejected_results = []

    for index, call in enumerate(state["tool_calls"]):
        name = call["name"]
        args = call["args"]

        selected_tool = TOOLS_BY_NAME.get(name)
        policy = get_tool_policy(name)

        if selected_tool is None or policy is None:
            log_agent_event(
                event="agent.tool_rejected",
                execution_id=state["execution_id"],
                tool_name=name,
                reason="tool_or_policy_missing",
            )

            rejected_results.append({
                "name": name,
                "result": "Ferramenta não autorizada.",
                "status": "rejected",
            })
            continue

        if requires_tool_approval(name):
            log_agent_event(
                event="agent.approval_requested",
                execution_id=state["execution_id"],
                tool_name=name,
            )

            decision = interrupt({
                "type": "tool_approval",
                "tool_index": index,
                "tool_name": name,
                "arguments": args,
                "message": (
                    f"A ferramenta '{name}' exige "
                    "aprovação explícita."
                ),
            })

            approved = (
                isinstance(decision, dict)
                and decision.get("approved") is True
            )

            if not approved:
                log_agent_event(
                    event="agent.approval_rejected",
                    execution_id=state["execution_id"],
                    tool_name=name,
                )

                rejected_results.append({
                    "name": name,
                    "result": "Ação rejeitada pelo usuário.",
                    "status": "rejected",
                })
                continue

            log_agent_event(
                event="agent.approval_granted",
                execution_id=state["execution_id"],
                tool_name=name,
            )

        approved_tools.append(index)

    return {
        "approved_tools": approved_tools,
        "tool_results": rejected_results,
    }


async def execute_tools_node(state: AgentState):
    results = list(state.get("tool_results", []))

    for index in state.get("approved_tools", []):
        call = state["tool_calls"][index]
        name = call["name"]
        args = call["args"]

        selected_tool = TOOLS_BY_NAME.get(name)
        policy = get_tool_policy(name)

        # Segunda verificação de segurança.
        if selected_tool is None or policy is None:
            results.append({
                "name": name,
                "result": "Ferramenta não autorizada.",
                "status": "rejected",
            })
            continue

        started_at = monotonic_ms()

        try:
            with model_scope('agent-tool-v1',execution_id=state['execution_id']):
                result = await asyncio.wait_for(
                    selected_tool.ainvoke(args),
                    timeout=25 if name in CALENDAR_WRITES|CALENDAR_READS or name == 'central_plan' else TOOL_TIMEOUT_SECONDS,
                )
            status = "success"
            if len(str(result)) > 64000:
                result = 'Resultado excede o limite; refine a consulta.'
                status = 'result_limit'

        except TimeoutError:
            result = "Tempo limite da ferramenta excedido."
            status = "timeout"

        except Exception:
            result = "Falha ao executar a ferramenta."
            status = "error"

        log_agent_event(
            event="agent.tool_executed",
            execution_id=state["execution_id"],
            tool_name=name,
            status=status,
            duration_ms=round(
                monotonic_ms() - started_at,
                2,
            ),
        )

        results.append({
            "name": name,
            "result": str(result),
            "status": status,
        })

    return {"tool_results": results}


async def respond_node(state: AgentState):
    started_at = monotonic_ms()
    planned = planning_receipt(state['tool_results'])
    if planned is not None:
        structured = None
        if state['tool_results'][0].get('status') == 'success':
            try:
                structured = json.loads(state['tool_results'][0]['result'])
                if state['tool_results'][0]['name'] == 'central_plan':
                    from app.schemas.planning import PlanningEnvelope
                    structured = PlanningEnvelope.model_validate(structured).model_dump(mode='json')
            except (ValueError, TypeError, KeyError):
                structured = None
                planned = 'Resposta estruturada inválida. Nenhuma alteração foi confirmada.'
        return {'final_response': planned, 'structured_output': structured}
    if uses_automation_receipt(state['tool_results']):
        return {'final_response':automation_receipt(state['tool_results'])}
    if uses_calendar_receipt(state['tool_results']):
        return {'final_response':calendar_receipt(state['tool_results'])}
    if uses_receipt(state['tool_results']):
        return {'final_response':receipt_response(state['tool_results'])}

    bounded_results = [{**result, 'result':str(result.get('result',''))[:4000], 'truncated':len(str(result.get('result',''))) > 4000} for result in state['tool_results']]
    tool_context = json.dumps(bounded_results, ensure_ascii=False)
    while len(tool_context) > 16000:
        for result in bounded_results:
            result['result'] = result['result'][:len(result['result'])//2]
            result['truncated'] = True
        tool_context = json.dumps(bounded_results, ensure_ascii=False)
    messages = []

    messages.append(
        ChatMessage(
            role="user",
            content=(
                "Resultados das ferramentas:\n"
                + tool_context
                + "\nResponda à solicitação original "
                  "usando esses resultados. "
                  "Não execute outras ferramentas. "
                  "Informe claramente ações rejeitadas "
                  "ou que falharam. "
                  "Nunca afirme que uma ação rejeitada "
                  "foi executada."
            ),
        )
    )
    tool_message = messages.pop()
    remaining = 40000-len(tool_message.content)
    for message in reversed(state['messages'][-19:]):
        if remaining <= 0: break
        content = message['content'][-remaining:]
        messages.append(ChatMessage(role=message['role'], content=content))
        remaining -= len(content)
    messages.reverse(); messages.append(tool_message)

    with model_scope('agent-response-v1', execution_id=state['execution_id']):
        reply = await llm_service.generate(messages)

    log_agent_event(
        event="agent.response_generated",
        execution_id=state["execution_id"],
        duration_ms=round(
            monotonic_ms() - started_at,
            2,
        ),
    )

    return {"final_response": reply}


def route_after_reason(state: AgentState):
    return (
        "approval_gate"
        if state["tool_calls"]
        else "end"
    )


builder = StateGraph(AgentState)
builder.add_node('supervisor', supervisor_node)

builder.add_node("reason", reason_node)
builder.add_node("approval_gate", approval_gate_node)
builder.add_node("execute_tools", execute_tools_node)
builder.add_node("respond", respond_node)

builder.set_entry_point('supervisor')
builder.add_edge('supervisor', 'reason')

builder.add_conditional_edges(
    "reason",
    route_after_reason,
    {
        "approval_gate": "approval_gate",
        "end": END,
    },
)

builder.add_edge("approval_gate", "execute_tools")
builder.add_edge("execute_tools", "respond")
builder.add_edge("respond", END)


def build_agent_graph(checkpointer):
    return builder.compile(checkpointer=checkpointer)
