
import asyncio
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from langgraph.types import Command

from app.agents.checkpointer import checkpoint_manager
from app.agents.graph import build_agent_graph
from app.core.observability import (
    log_agent_event,
    monotonic_ms,
    new_execution_id,
)
from app.schemas.chat import ChatMessage


AGENT_TIMEOUT_SECONDS = 45
AGENT_RECURSION_LIMIT = 8


@dataclass
class AgentResult:
    status: str
    reply: str | None = None
    pending_approval: dict[str, Any] | None = None
    orchestration: dict[str, Any] | None = None
    structured_output: dict[str, Any] | None = None


class AgentService:
    @staticmethod
    def _config(thread_id: str) -> dict:
        return {
            "configurable": {
                "thread_id": thread_id,
            },
            "recursion_limit": AGENT_RECURSION_LIMIT,
        }

    @staticmethod
    def _parse_result(result: dict) -> AgentResult:
        interrupts = result.get("__interrupt__", ())

        if interrupts:
            current = interrupts[0]
            approval = current.value

            if (
                not isinstance(approval, dict)
                or approval.get("type") != "tool_approval"
            ):
                raise RuntimeError(
                    "Interrupção inesperada do agente."
                )

            return AgentResult(
                status="pending_approval",
                orchestration=result.get('routing'),
                pending_approval={
                    "interrupt_id": current.id,
                    "tool_name": approval["tool_name"],
                    "arguments": approval["arguments"],
                    "message": approval["message"],
                    "tool_index": approval["tool_index"],
                },
            )

        reply = result.get("final_response")

        if not isinstance(reply, str) or not reply.strip():
            raise ValueError(
                "O agente não produziu uma resposta."
            )

        return AgentResult(
            status="completed",
            reply=reply,
            orchestration=result.get('routing'),
            structured_output=result.get('structured_output'),
        )

    @staticmethod
    def _get_pending_interrupt(snapshot):
        for task in snapshot.tasks:
            for current in task.interrupts:
                return current

        return None

    @staticmethod
    def _validate_recovery_tool(
        snapshot,
        tool_name: str,
        tool_index: int,
    ) -> None:
        values = snapshot.values

        tool_calls = values.get("tool_calls", [])
        tool_results = values.get("tool_results", [])
        approved_tools = values.get("approved_tools", [])

        if (
            not isinstance(tool_calls, list)
            or not isinstance(tool_results, list)
            or not isinstance(approved_tools, list)
        ):
            raise ValueError(
                "Estado das ferramentas inválido."
            )

        if (
            type(tool_index) is not int
            or tool_index < 0
            or tool_index >= len(tool_calls)
            or tool_index not in approved_tools
        ):
            raise ValueError(
                "Índice da ferramenta não corresponde "
                "à aprovação original."
            )

        call = tool_calls[tool_index]

        if (
            not isinstance(call, dict)
            or call.get("name") != tool_name
        ):
            raise ValueError(
                "Ferramenta diferente da aprovação original."
            )

        if not tool_results:
            raise ValueError(
                "Não existem resultados de ferramentas "
                "para recuperar."
            )

        if not all(
            isinstance(result, dict)
            and result.get("status") == "success"
            for result in tool_results
        ):
            raise ValueError(
                "A execução anterior não foi "
                "totalmente bem-sucedida."
            )

        matching_results = [
            result
            for result in tool_results
            if result.get("name") == tool_name
        ]

        if not matching_results:
            raise ValueError(
                "Não foi encontrado resultado "
                "da ferramenta aprovada."
            )

    @staticmethod
    async def _validate_recovery_interrupt(
        graph,
        config: dict,
        interrupt_id: str,
        tool_name: str,
        tool_index: int,
    ) -> None:
        if not interrupt_id:
            raise ValueError(
                "Identificador da aprovação ausente."
            )

        found = False

        async for historical_snapshot in graph.aget_state_history(
            config, limit=200
        ):
            for task in historical_snapshot.tasks:
                for current in task.interrupts:
                    if current.id != interrupt_id:
                        continue

                    approval = current.value

                    if (
                        not isinstance(approval, dict)
                        or approval.get("type") != "tool_approval"
                        or approval.get("tool_name") != tool_name
                        or approval.get("tool_index") != tool_index
                    ):
                        raise ValueError(
                            "A interrupção não corresponde "
                            "à aprovação registrada."
                        )

                    found = True
                    break

                if found:
                    break

            if found:
                break

        if not found:
            raise ValueError(
                "A interrupção original não foi "
                "encontrada no histórico."
            )

    async def process(
        self,
        messages: list[ChatMessage],
        conversation_id: str | None = None,
        request_id: str | None = None,
    ) -> AgentResult:
        execution_id = new_execution_id()
        started_at = monotonic_ms()
        thread_id = conversation_id or str(uuid4())

        log_agent_event(
            event="agent.started",
            execution_id=execution_id,
            message_count=len(messages),
        )

        initial_state = {
            'turn_id': request_id,
            "execution_id": execution_id,
            "messages": [
                {
                    "role": message.role,
                    "content": message.content,
                }
                for message in messages
            ],
            "tool_calls": [],
            "tool_results": [],
            "approved_tools": [],
            "final_response": "",
        }

        try:
            async with checkpoint_manager() as checkpointer:
                graph = build_agent_graph(checkpointer)
                config = self._config(thread_id)

                snapshot = await graph.aget_state(config)

                if self._get_pending_interrupt(snapshot):
                    raise ValueError(
                        "Esta conversa possui uma "
                        "aprovação pendente."
                    )

                if snapshot.next:
                    raise ValueError(
                        "Esta conversa possui uma execução "
                        "incompleta. Conclua ou recupere "
                        "a execução anterior antes de "
                        "enviar uma nova mensagem."
                    )

                result = await asyncio.wait_for(
                    graph.ainvoke(
                        initial_state,
                        config=config,
                    ),
                    timeout=AGENT_TIMEOUT_SECONDS,
                )

            parsed = self._parse_result(result)

            log_agent_event(
                event=(
                    "agent.approval_pending"
                    if parsed.status == "pending_approval"
                    else "agent.completed"
                ),
                execution_id=execution_id,
                duration_ms=round(
                    monotonic_ms() - started_at, 2
                ),
            )

            return parsed

        except TimeoutError:
            log_agent_event(
                event="agent.timeout",
                execution_id=execution_id,
                timeout_seconds=AGENT_TIMEOUT_SECONDS,
            )
            raise RuntimeError(
                "Tempo limite de execução do agente excedido."
            ) from None

        except Exception as exc:
            log_agent_event(
                event="agent.failed",
                execution_id=execution_id,
                error_type=type(exc).__name__,
            )
            raise

    async def recover_turn(self, conversation_id: str, request_id: str) -> AgentResult:
        async with checkpoint_manager() as checkpointer:
            graph = build_agent_graph(checkpointer); config = self._config(conversation_id)
            snapshot = await graph.aget_state(config)
            if snapshot.values.get('turn_id') != request_id:
                raise ValueError('Checkpoint does not belong to this execution')
            pending = self._get_pending_interrupt(snapshot)
            if pending is not None:
                return self._parse_result({**snapshot.values, '__interrupt__': [pending]})
            if not snapshot.next:
                return self._parse_result(snapshot.values)
            calls = snapshot.values.get('tool_calls', [])
            if snapshot.next == ('respond',) and len(calls) == 1 and calls[0].get('name') in ('central_plan', 'memory_recall'):
                from app.agents.graph import respond_node
                result = await respond_node(snapshot.values)
                await graph.aupdate_state(config, result, as_node='respond')
                return self._parse_result({**snapshot.values, **result})
            raise ValueError('Execution cannot be recovered without replaying work; no model or tool was called')

    async def abandon_turn(self, conversation_id: str, request_id: str):
        from app.agents.tool_permissions import requires_tool_approval
        async with checkpoint_manager() as checkpointer:
            graph = build_agent_graph(checkpointer); config = self._config(conversation_id)
            snapshot = await graph.aget_state(config)
            if not snapshot.next: return
            if snapshot.values.get('turn_id') != request_id: raise ValueError('A different turn is active')
            calls = snapshot.values.get('tool_calls', [])
            for index in snapshot.values.get('approved_tools', []):
                if type(index) is not int or not 0 <= index < len(calls) or requires_tool_approval(calls[index]['name']):
                    raise ValueError('Approved write requires receipt reconciliation, not abandonment')
            await graph.aupdate_state(config, {'tool_calls': [], 'tool_results': [], 'approved_tools': [], 'structured_output': None, 'final_response': 'Execução encerrada explicitamente pelo usuário.'}, as_node='respond')

    async def resume(
        self,
        conversation_id: str,
        interrupt_id: str,
        approved: bool,
    ) -> AgentResult:
        execution_id = new_execution_id()
        started_at = monotonic_ms()

        try:
            async with checkpoint_manager() as checkpointer:
                graph = build_agent_graph(checkpointer)
                config = self._config(conversation_id)

                snapshot = await graph.aget_state(config)
                pending = self._get_pending_interrupt(snapshot)

                if pending is None:
                    raise ValueError(
                        "Não existe aprovação pendente "
                        "para esta conversa."
                    )

                if pending.id != interrupt_id:
                    raise ValueError(
                        "A aprovação não corresponde "
                        "à interrupção atual."
                    )

                if (
                    not isinstance(pending.value, dict)
                    or pending.value.get("type")
                    != "tool_approval"
                ):
                    raise ValueError(
                        "Tipo de interrupção inválido."
                    )

                result = await asyncio.wait_for(
                    graph.ainvoke(
                        Command(
                            resume={"approved": approved}
                        ),
                        config=config,
                    ),
                    timeout=AGENT_TIMEOUT_SECONDS,
                )

            parsed = self._parse_result(result)

            log_agent_event(
                event="agent.approval_resumed",
                execution_id=execution_id,
                approved=approved,
                status=parsed.status,
                duration_ms=round(
                    monotonic_ms() - started_at, 2
                ),
            )

            return parsed

        except TimeoutError:
            log_agent_event(
                event="agent.timeout",
                execution_id=execution_id,
                timeout_seconds=AGENT_TIMEOUT_SECONDS,
            ) 
            raise RuntimeError(
                "Tempo limite de execução do agente excedido."
            ) from None

        except Exception as exc:
            log_agent_event(
                event="agent.failed",
                execution_id=execution_id,
                error_type=type(exc).__name__,
            )
            raise

    async def recover_response(
        self,
        conversation_id: str,
        interrupt_id: str,
        tool_name: str,
        tool_index: int,
    ) -> AgentResult:
        execution_id = new_execution_id()
        started_at = monotonic_ms()

        try:
            async with checkpoint_manager() as checkpointer:
                graph = build_agent_graph(checkpointer)
                config = self._config(conversation_id)

                snapshot = await graph.aget_state(config)

                if self._get_pending_interrupt(snapshot):
                    raise ValueError(
                        "Existe uma aprovação pendente."
                    )

                if snapshot.next not in (("respond",), ()):
                    raise ValueError(
                        "Estado incompatível com recuperação."
                    )

                self._validate_recovery_tool(
                    snapshot=snapshot,
                    tool_name=tool_name,
                    tool_index=tool_index,
                )

                await self._validate_recovery_interrupt(
                    graph=graph,
                    config=config,
                    interrupt_id=interrupt_id,
                    tool_name=tool_name,
                    tool_index=tool_index,
                )

                if snapshot.next == ():
                    reply = snapshot.values.get(
                        "final_response"
                    )

                    if (
                        not isinstance(reply, str)
                        or not reply.strip()
                    ):
                        raise ValueError(
                            "O checkpoint concluído não "
                            "possui uma resposta válida."
                        )

                    parsed = AgentResult(
                        status="completed",
                        reply=reply,
                        orchestration=snapshot.values.get('routing'),
                        structured_output=snapshot.values.get('structured_output'),
                    )
                else:
                    result = await asyncio.wait_for(
                        graph.ainvoke(
                            None,
                            config=config,
                        ),
                        timeout=AGENT_TIMEOUT_SECONDS,
                    )

                    parsed = self._parse_result(result)

                    if parsed.status != "completed":
                        raise RuntimeError(
                            "A recuperação não foi concluída."
                        )

            log_agent_event(
                event="agent.response_recovered",
                execution_id=execution_id,
                duration_ms=round(
                    monotonic_ms() - started_at, 2
                ),
            )

            return parsed

        except Exception as exc:
            log_agent_event(
                event="agent.recovery_failed",
                execution_id=execution_id,
                error_type=type(exc).__name__,
            )
            raise


agent_service = AgentService()
