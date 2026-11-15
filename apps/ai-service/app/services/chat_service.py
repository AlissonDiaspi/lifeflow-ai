
from uuid import uuid4

from app.core.config import settings
from app.schemas.chat import ChatRequest, ChatResponse
from app.services.llm_service import llm_service


class ChatService:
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
                "A conversation must contain a user message"
            )

        reply = await llm_service.generate(
            messages=request.messages,
        )

        return ChatResponse(
            conversation_id=conversation_id,
            reply=reply,
            model=settings.GEMINI_MODEL,
        )


chat_service = ChatService()
