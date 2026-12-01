
from google import genai
from google.genai import types

from app.core.config import settings
from app.schemas.chat import ChatMessage
from app.services.gemini_runtime import create_client
from app.services.memory_context import contextual_system
from app.services.model_observations import model_operation


SYSTEM_PROMPT = """
Você é o LifeChat, assistente pessoal inteligente do LifeFlow AI.

Seu objetivo é ajudar usuários a organizar sua vida,
compreender tarefas, planejar atividades e tomar decisões.

Diretrizes:
- Responda em português brasileiro, salvo solicitação contrária.
- Seja claro, objetivo e prestativo.
- Utilize o contexto da conversa quando relevante.
- Nunca invente compromissos, e-mails ou tarefas do usuário.
- Não afirme ter executado ações que não foram realizadas.
- Quando uma ação exigir ferramentas ainda indisponíveis,
  explique essa limitação.
- Respeite a privacidade e a segurança do usuário.
"""


class LLMService:
    def __init__(self):
        self.client = create_client()

    @model_operation('chat-synthesis-v1')
    async def generate(
        self,
        messages: list[ChatMessage],
    ) -> str:
        contents = []

        for message in messages:
            if message.role == "system":
                continue

            role = (
                "model"
                if message.role == "assistant"
                else "user"
            )

            contents.append(
                types.Content(
                    role=role,
                    parts=[
                        types.Part.from_text(
                            text=message.content,
                        ),
                    ],
                )
            )

        response = await self.client.aio.models.generate_content(
            model=settings.GEMINI_MODEL,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=contextual_system(SYSTEM_PROMPT),
                temperature=0.3,
                max_output_tokens=4096,
            ),
        )

        reply = response.text

        if not reply or not reply.strip():
            raise ValueError(
                "O Gemini não retornou uma resposta válida."
            )

        return reply.strip()


llm_service = LLMService()
