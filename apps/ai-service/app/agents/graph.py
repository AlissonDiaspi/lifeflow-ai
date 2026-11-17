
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
from app.agents.tools import TOOLS_BY_NAME
from app.core.observability import (
    log_agent_event,
    monotonic_ms,
)
from app.schemas.chat import ChatMessage
from app.services.llm_service import llm_service


MAX_TOOL_CALLS = 3
TOOL_TIMEOUT_SECONDS = 10


async def reason_node(state: AgentState):
    started_at = monotonic_ms()
    result = await gemini_agent.generate(state["messages"])

    duration = round(monotonic_ms() - started_at, 2)

    if result["type"] == "tool_calls":
        calls = result["calls"]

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
            result = await asyncio.wait_for(
                selected_tool.ainvoke(args),
                timeout=TOOL_TIMEOUT_SECONDS,
            )
            status = "success"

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

    messages = [
        ChatMessage(
            role=message["role"],
            content=message["content"],
        )
        for message in state["messages"]
    ]

    messages.append(
        ChatMessage(
            role="user",
            content=(
                "Resultados das ferramentas:\n"
                + json.dumps(
                    state["tool_results"],
                    ensure_ascii=False,
                )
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

builder.add_node("reason", reason_node)
builder.add_node("approval_gate", approval_gate_node)
builder.add_node("execute_tools", execute_tools_node)
builder.add_node("respond", respond_node)

builder.set_entry_point("reason")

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
