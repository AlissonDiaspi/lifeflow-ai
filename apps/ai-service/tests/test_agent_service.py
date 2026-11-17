
import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.schemas.chat import ChatMessage
from app.services.agent_service import AgentService


@asynccontextmanager
async def fake_checkpoint_manager():
    yield object()


def create_mock_graph():
    """
    Cria um grafo simulado com checkpoint inicial vazio.

    Evita que AsyncMock gere automaticamente valores
    para snapshot.next e snapshot.tasks.
    """
    mock_graph = AsyncMock()

    mock_graph.aget_state.return_value = SimpleNamespace(
        next=(),
        tasks=(),
        values={},
    )

    return mock_graph


@pytest.mark.asyncio
async def test_agent_global_timeout():
    async def slow_graph(*args, **kwargs):
        await asyncio.sleep(0.1)
        return {"final_response": "Resposta tardia"}

    mock_graph = create_mock_graph()
    mock_graph.ainvoke.side_effect = slow_graph

    service = AgentService()

    with (
        patch(
            "app.services.agent_service.checkpoint_manager",
            fake_checkpoint_manager,
        ),
        patch(
            "app.services.agent_service.build_agent_graph",
            return_value=mock_graph,
        ),
        patch(
            "app.services.agent_service.AGENT_TIMEOUT_SECONDS",
            0.01,
        ),
    ):
        with pytest.raises(
            RuntimeError,
            match="Tempo limite de execução do agente excedido",
        ):
            await service.process(
                messages=[
                    ChatMessage(
                        role="user",
                        content="Teste de timeout",
                    )
                ],
                conversation_id="test-thread",
            )

    mock_graph.ainvoke.assert_awaited_once()


@pytest.mark.asyncio
async def test_agent_empty_response():
    mock_graph = create_mock_graph()

    mock_graph.ainvoke.return_value = {
        "final_response": "",
    }

    service = AgentService()

    with (
        patch(
            "app.services.agent_service.checkpoint_manager",
            fake_checkpoint_manager,
        ),
        patch(
            "app.services.agent_service.build_agent_graph",
            return_value=mock_graph,
        ),
    ):
        with pytest.raises(
            ValueError,
            match="O agente não produziu uma resposta",
        ):
            await service.process(
                messages=[
                    ChatMessage(
                        role="user",
                        content="Teste de resposta vazia",
                    )
                ],
                conversation_id="test-thread",
            )

    mock_graph.ainvoke.assert_awaited_once()


@pytest.mark.asyncio
async def test_agent_recursion_limit_configuration():
    mock_graph = create_mock_graph()

    mock_graph.ainvoke.return_value = {
        "final_response": "Tudo certo",
    }

    service = AgentService()

    with (
        patch(
            "app.services.agent_service.checkpoint_manager",
            fake_checkpoint_manager,
        ),
        patch(
            "app.services.agent_service.build_agent_graph",
            return_value=mock_graph,
        ),
    ):
        reply = await service.process(
            messages=[
                ChatMessage(
                    role="user",
                    content="Teste de configuração",
                )
            ],
            conversation_id="test-thread",
        )

    assert reply.status == "completed"
    assert reply.reply == "Tudo certo"
    assert reply.pending_approval is None

    config = mock_graph.ainvoke.call_args.kwargs["config"]

    assert config["configurable"]["thread_id"] == "test-thread"
    assert config["recursion_limit"] == 8

    mock_graph.aget_state.assert_awaited_once()


@pytest.mark.asyncio
async def test_agent_blocks_new_message_when_execution_is_incomplete():
    mock_graph = create_mock_graph()

    mock_graph.aget_state.return_value = SimpleNamespace(
        next=("respond",),
        tasks=(),
        values={
            "final_response": "",
        },
    )

    service = AgentService()

    with (
        patch(
            "app.services.agent_service.checkpoint_manager",
            fake_checkpoint_manager,
        ),
        patch(
            "app.services.agent_service.build_agent_graph",
            return_value=mock_graph,
        ),
    ):
        with pytest.raises(
            ValueError,
            match="Esta conversa possui uma execução incompleta",
        ):
            await service.process(
                messages=[
                    ChatMessage(
                        role="user",
                        content="Nova mensagem durante recuperação",
                    )
                ],
                conversation_id="test-thread",
            )

    mock_graph.ainvoke.assert_not_awaited()
