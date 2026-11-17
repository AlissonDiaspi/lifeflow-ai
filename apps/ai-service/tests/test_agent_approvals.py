
from unittest.mock import patch

import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

from app.agents.graph import build_agent_graph


@pytest.fixture
def mock_sensitive_tool_call():
    return {
        "type": "tool_calls",
        "calls": [
            {
                "name": "simulate_sensitive_action",
                "args": {
                    "description": "Enviar uma mensagem de teste"
                },
            }
        ],
    }


@pytest.fixture
def initial_state():
    return {
        "execution_id": "test-approval",
        "messages": [
            {
                "role": "user",
                "content": "Execute a ação simulada.",
            }
        ],
        "tool_calls": [],
        "tool_results": [],
        "approved_tools": [],
        "final_response": "",
    }


@pytest.mark.asyncio
async def test_sensitive_tool_requires_approval(
    mock_sensitive_tool_call,
    initial_state,
):
    async def fake_generate(_messages):
        return mock_sensitive_tool_call

    graph = build_agent_graph(MemorySaver())

    config = {
        "configurable": {
            "thread_id": "test-requires-approval"
        }
    }

    with patch(
        "app.agents.graph.gemini_agent.generate",
        side_effect=fake_generate,
    ):
        result = await graph.ainvoke(
            initial_state,
            config=config,
        )

    assert "__interrupt__" in result
    assert result["__interrupt__"][0].value[
        "tool_name"
    ] == "simulate_sensitive_action"


@pytest.mark.asyncio
async def test_rejected_action_is_not_executed(
    mock_sensitive_tool_call,
    initial_state,
):
    async def fake_generate(_messages):
        return mock_sensitive_tool_call

    async def fake_response(_messages):
        return "A ação foi rejeitada."

    graph = build_agent_graph(MemorySaver())

    config = {
        "configurable": {
            "thread_id": "test-rejected-action"
        }
    }

    with (
        patch(
            "app.agents.graph.gemini_agent.generate",
            side_effect=fake_generate,
        ),
        patch(
            "app.agents.graph.llm_service.generate",
            side_effect=fake_response,
        ),
        patch(
            "app.agents.graph.TOOLS_BY_NAME"
        ) as mock_tools,
    ):
        from app.agents.tools import simulate_sensitive_action

        mock_tools.get.return_value = simulate_sensitive_action

        await graph.ainvoke(
            initial_state,
            config=config,
        )

        result = await graph.ainvoke(
            Command(resume={"approved": False}),
            config=config,
        )

    assert result["final_response"] == (
        "A ação foi rejeitada."
    )

    assert any(
        item["status"] == "rejected"
        for item in result["tool_results"]
    )


@pytest.mark.asyncio
async def test_approved_action_is_executed(
    mock_sensitive_tool_call,
    initial_state,
):
    async def fake_generate(_messages):
        return mock_sensitive_tool_call

    async def fake_response(_messages):
        return "A ação simulada foi executada."

    graph = build_agent_graph(MemorySaver())

    config = {
        "configurable": {
            "thread_id": "test-approved-action"
        }
    }

    with (
        patch(
            "app.agents.graph.gemini_agent.generate",
            side_effect=fake_generate,
        ),
        patch(
            "app.agents.graph.llm_service.generate",
            side_effect=fake_response,
        ),
    ):
        first_result = await graph.ainvoke(
            initial_state,
            config=config,
        )

        assert "__interrupt__" in first_result

        result = await graph.ainvoke(
            Command(resume={"approved": True}),
            config=config,
        )

    assert result["final_response"] == (
        "A ação simulada foi executada."
    )

    assert any(
        item["status"] == "success"
        for item in result["tool_results"]
    )
