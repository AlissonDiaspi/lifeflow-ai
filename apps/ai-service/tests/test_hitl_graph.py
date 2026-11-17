"""Testes de HITL do LifeFlow AI sem Gemini nem PostgreSQL.

Coloque em apps/ai-service/tests/test_hitl_graph.py.
"""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

from app.agents import graph as agent_graph


TOOL_NAME = "simulate_sensitive_action"


def initial_state():
    return {
        "execution_id": str(uuid4()),
        "messages": [{"role": "user", "content": "Execute uma ação de teste."}],
        "tool_calls": [],
        "tool_results": [],
        "approved_tools": [],
        "final_response": "",
    }


def graph_config():
    return {"configurable": {"thread_id": str(uuid4())}}


@pytest.fixture
def mocked_dependencies(monkeypatch):
    tool = type("FakeTool", (), {})()
    tool.ainvoke = AsyncMock(return_value="Ação simulada executada")

    async def generate_tool_call(_messages):
        return {
            "type": "tool_calls",
            "calls": [
                {"name": TOOL_NAME, "args": {"description": "Teste de HITL"}}
            ],
        }

    monkeypatch.setattr(agent_graph.gemini_agent, "generate", generate_tool_call)
    monkeypatch.setitem(agent_graph.TOOLS_BY_NAME, TOOL_NAME, tool)
    response_mock = AsyncMock(return_value="Resultado confirmado.")
    monkeypatch.setattr(agent_graph.llm_service, "generate", response_mock)
    return tool, response_mock


async def start_and_interrupt(graph, config):
    result = await graph.ainvoke(initial_state(), config=config)
    assert result.get("__interrupt__"), "O grafo deveria solicitar aprovação."
    snapshot = await graph.aget_state(config)
    assert snapshot.next == ("approval_gate",)
    return result


@pytest.mark.asyncio
async def test_rejection_does_not_execute_sensitive_tool(mocked_dependencies):
    tool, response_mock = mocked_dependencies
    graph = agent_graph.build_agent_graph(MemorySaver())
    config = graph_config()

    await start_and_interrupt(graph, config)
    result = await graph.ainvoke(Command(resume={"approved": False}), config=config)

    tool.ainvoke.assert_not_awaited()
    response_mock.assert_awaited_once()
    assert result["approved_tools"] == []
    assert len(result["tool_results"]) == 1
    assert result["tool_results"][0]["status"] == "rejected"
    assert result["final_response"] == "Resultado confirmado."


@pytest.mark.asyncio
async def test_approval_executes_sensitive_tool_once(mocked_dependencies):
    tool, response_mock = mocked_dependencies
    graph = agent_graph.build_agent_graph(MemorySaver())
    config = graph_config()

    await start_and_interrupt(graph, config)
    result = await graph.ainvoke(Command(resume={"approved": True}), config=config)

    tool.ainvoke.assert_awaited_once_with({"description": "Teste de HITL"})
    response_mock.assert_awaited_once()
    assert result["approved_tools"] == [0]
    assert len(result["tool_results"]) == 1
    assert result["tool_results"][0]["status"] == "success"
    assert result["final_response"] == "Resultado confirmado."
    assert (await graph.aget_state(config)).next == ()


@pytest.mark.asyncio
async def test_response_failure_can_resume_without_reexecuting_tool(mocked_dependencies):
    tool, response_mock = mocked_dependencies
    graph = agent_graph.build_agent_graph(MemorySaver())
    config = graph_config()
    response_mock.side_effect = RuntimeError("Falha simulada do LLM")

    await start_and_interrupt(graph, config)

    with pytest.raises(RuntimeError, match="Falha simulada do LLM"):
        await graph.ainvoke(Command(resume={"approved": True}), config=config)

    tool.ainvoke.assert_awaited_once()
    snapshot = await graph.aget_state(config)
    assert snapshot.next == ("respond",)
    assert snapshot.values["tool_results"][0]["status"] == "success"
    assert snapshot.values["approved_tools"] == [0]

    response_mock.side_effect = None
    response_mock.return_value = "Resposta recuperada."
    result = await graph.ainvoke(None, config=config)

    assert result["final_response"] == "Resposta recuperada."
    assert (await graph.aget_state(config)).next == ()
    tool.ainvoke.assert_awaited_once()
    assert response_mock.await_count == 2
