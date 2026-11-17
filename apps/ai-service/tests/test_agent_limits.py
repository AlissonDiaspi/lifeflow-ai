
import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from app.agents.graph import (
    reason_node,
    execute_tools_node,
)


@pytest.fixture
def agent_state():
    return {
        "execution_id": "test-execution",
        "messages": [
            {
                "role": "user",
                "content": "Teste de execução",
            }
        ],
        "tool_calls": [],
        "tool_results": [],
        "final_response": "",
    }


@pytest.mark.asyncio
async def test_tool_call_limit(agent_state):
    calls = [
        {
            "name": "calculator",
            "args": {"expression": "2 + 2"},
        }
        for _ in range(4)
    ]

    with patch(
        "app.agents.graph.gemini_agent.generate",
        new_callable=AsyncMock,
        return_value={
            "type": "tool_calls",
            "calls": calls,
        },
    ):
        with pytest.raises(
            ValueError,
            match="Limite de ferramentas excedido",
        ):
            await reason_node(agent_state)


@pytest.mark.asyncio
async def test_tool_timeout(agent_state):
    
    async def slow_tool(_args):
        await asyncio.sleep(0.1)
        return "Concluído"

    mock_tool = AsyncMock()
    mock_tool.ainvoke.side_effect = slow_tool

    agent_state["tool_calls"] = [
        {
            "name": "calculator",
            "args": {"expression": "2 + 2"},
        }
    ]
    agent_state["approved_tools"] = [0]

    with (
        patch.dict(
            "app.agents.graph.TOOLS_BY_NAME",
            {"calculator": mock_tool},
        ),
        patch(
            "app.agents.graph.TOOL_TIMEOUT_SECONDS",
            0.01,
        ),
    ):
        result = await execute_tools_node(agent_state)

    assert result["tool_results"][0]["result"] == (
        "Tempo limite da ferramenta excedido."
    )


@pytest.mark.asyncio
async def test_tool_failure(agent_state):
    mock_tool = AsyncMock()
    mock_tool.ainvoke.side_effect = RuntimeError(
        "Erro interno sensível"
    )

    agent_state["tool_calls"] = [
        {
            "name": "calculator",
            "args": {"expression": "2 + 2"},
        }
    ]
    agent_state["approved_tools"] = [0]

    with patch.dict(
        "app.agents.graph.TOOLS_BY_NAME",
        {"calculator": mock_tool},
    ):
        result = await execute_tools_node(agent_state)

    assert result["tool_results"][0]["result"] == (
        "Falha ao executar a ferramenta."
    )

    assert "Erro interno sensível" not in str(result)
