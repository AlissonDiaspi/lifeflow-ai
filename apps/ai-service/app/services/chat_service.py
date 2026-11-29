
from uuid import uuid4

from app.core.config import settings
from app.schemas.chat import (
    ApprovalRequest,
    ChatRequest,
    ChatResponse,
    RecoveryRequest,
)
from app.services.agent_service import (
    AgentResult,
    agent_service,
)
from app.services.memory_context import memory_context
from app.agents.productivity_agent import productivity_context


class ChatService:
    @staticmethod
    def _build_response(
        conversation_id: str,
        result: AgentResult,
    ) -> ChatResponse:
        return ChatResponse(
            conversation_id=conversation_id,
            reply=result.reply,
            model=settings.GEMINI_MODEL,
            status=result.status,
            pending_approval=result.pending_approval,
            orchestration=result.orchestration,
            structured_output=result.structured_output,
        )

    async def process(
        self,
        request: ChatRequest,
    ) -> ChatResponse:
        conversation_id = (
            request.conversation_id or str(uuid4())
        )

        if not any(
            message.role == "user"
            for message in request.messages
        ):
            raise ValueError(
                "A conversa precisa conter "
                "uma mensagem do usuário."
            )

        token=memory_context.set(tuple(item.model_dump() for item in request.memory_context))
        productivity_token=productivity_context.set(request.productivity_context.model_dump(mode='json') if request.productivity_context else None)
        try:
            result = await agent_service.process(
                messages=request.messages,
                conversation_id=conversation_id,
                request_id=request.request_id,
            )
        finally:
            memory_context.reset(token)
            productivity_context.reset(productivity_token)

        return self._build_response(
            conversation_id,
            result,
        )

    async def approve(
        self,
        request: ApprovalRequest,
    ) -> ChatResponse:
        result = await agent_service.resume(
            conversation_id=request.conversation_id,
            interrupt_id=request.interrupt_id,
            approved=request.approved,
        )

        return self._build_response(
            request.conversation_id,
            result,
        )

    async def recover(
        self,
        request: RecoveryRequest,
    ) -> ChatResponse:
        result = await agent_service.recover_response(
            conversation_id=request.conversation_id,
            interrupt_id=request.interrupt_id,
            tool_name=request.tool_name,
            tool_index=request.tool_index,
        )

        return self._build_response(
            request.conversation_id,
            result,
        )


chat_service = ChatService()
