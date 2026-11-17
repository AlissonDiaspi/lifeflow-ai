
import asyncio
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.agents.checkpointer import checkpoint_manager
from app.agents.graph import build_agent_graph
from app.schemas.chat import ChatMessage
from app.services.agent_service import AgentService


@pytest.mark.asyncio
async def test_hitl_recovery_with_real_postgres():
    """
    Testa o ciclo HITL com PostgreSQL real:

    1. Solicita uma ferramenta sensível.
    2. Interrompe para aprovação.
    3. Aprova e executa a ferramenta.
    4. Simula falha na resposta do modelo.
    5. Recupera pelo checkpoint.
    6. Confirma que a ferramenta não foi reexecutada.

    Não utiliza Gemini nem ferramentas reais.
    """

    if os.getenv("RUN_POSTGRES_INTEGRATION") != "1":
        pytest.skip(
            "Teste integrado desativado. "
            "Defina RUN_POSTGRES_INTEGRATION=1."
        )

    conversation_id = f"hitl-integration-{uuid4()}"
    tool_name = "simulate_sensitive_action"

    service = AgentService()

    tool = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value="Ação simulada executada."
        )
    )

    gemini_response = {
        "type": "tool_calls",
        "calls": [
            {
                "name": tool_name,
                "args": {
                    "description": "Teste HITL integrado"
                },
            }
        ],
    }

    llm_mock = AsyncMock(
        side_effect=[
            RuntimeError("Falha simulada do modelo"),
            "A ação autorizada foi executada.",
        ]
    )

    with (
        patch(
            "app.agents.graph.gemini_agent.generate",
            new_callable=AsyncMock,
        ) as gemini_mock,
        patch(
            "app.agents.graph.llm_service.generate",
            llm_mock,
        ),
        patch.dict(
            "app.agents.graph.TOOLS_BY_NAME",
            {tool_name: tool},
        ),
        patch(
            "app.agents.graph.get_tool_policy",
            return_value=object(),
        ),
        patch(
            "app.agents.graph.requires_tool_approval",
            return_value=True,
        ),
    ):
        gemini_mock.return_value = gemini_response

        # 1. Iniciar conversa.
        initial = await service.process(
            messages=[
                ChatMessage(
                    role="user",
                    content="Execute a ação de teste.",
                )
            ],
            conversation_id=conversation_id,
        )

        assert initial.status == "pending_approval"
        assert initial.pending_approval is not None

        approval = initial.pending_approval

        assert approval["tool_name"] == tool_name
        assert approval["tool_index"] == 0

        interrupt_id = approval["interrupt_id"]

        # Nenhuma ferramenta pode executar
        # antes da aprovação humana.
        tool.ainvoke.assert_not_awaited()

        # 2. Aprovar a ferramenta.
        # A execução deve falhar somente na
        # geração da resposta final.
        with pytest.raises(
            RuntimeError,
            match="Falha simulada do modelo",
        ):
            await service.resume(
                conversation_id=conversation_id,
                interrupt_id=interrupt_id,
                approved=True,
            )

        # 3. Ferramenta executada exatamente uma vez.
        assert tool.ainvoke.await_count == 1

        # 4. Verificar checkpoint persistido.
        async with checkpoint_manager() as checkpointer:
            graph = build_agent_graph(checkpointer)

            config = service._config(conversation_id)

            snapshot = await graph.aget_state(config)

            assert snapshot.next == ("respond",)

            results = snapshot.values["tool_results"]

            assert len(results) == 1
            assert results[0]["name"] == tool_name
            assert results[0]["status"] == "success"

        # 5. Uma nova mensagem deve ser bloqueada.
        with pytest.raises(
            ValueError,
            match="execução incompleta",
        ):
            await service.process(
                messages=[
                    ChatMessage(
                        role="user",
                        content="Nova mensagem indevida",
                    )
                ],
                conversation_id=conversation_id,
            )

        assert tool.ainvoke.await_count == 1

        # 6. Recuperar a resposta sem
        # executar a ferramenta novamente.
        recovered = await service.recover_response(
            conversation_id=conversation_id,
            interrupt_id=interrupt_id,
            tool_name=tool_name,
            tool_index=0,
        )

        assert recovered.status == "completed"
        assert recovered.reply == (
            "A ação autorizada foi executada."
        )

        assert tool.ainvoke.await_count == 1
        assert llm_mock.await_count == 2

        # 7. Conferir estado final no PostgreSQL.
        async with checkpoint_manager() as checkpointer:
            graph = build_agent_graph(checkpointer)

            snapshot = await graph.aget_state(
                service._config(conversation_id)
            )

            assert snapshot.next == ()
            assert snapshot.values["final_response"] == (
                "A ação autorizada foi executada."
            )

        # 8. Recuperação repetida deve reutilizar
        # a resposta concluída, sem executar nada.
        recovered_again = await service.recover_response(
            conversation_id=conversation_id,
            interrupt_id=interrupt_id,
            tool_name=tool_name,
            tool_index=0,
        )

        assert recovered_again.status == "completed"
        assert recovered_again.reply == recovered.reply

        assert tool.ainvoke.await_count == 1
        assert llm_mock.await_count == 2

        # 9. O modelo de decisão também
        # deve ter sido chamado uma única vez.
        assert gemini_mock.await_count == 1
