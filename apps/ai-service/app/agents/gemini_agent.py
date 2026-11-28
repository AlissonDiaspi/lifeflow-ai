
import json
from typing import Any

from google import genai
from google.genai import types

from app.core.config import settings
from app.services.llm_service import SYSTEM_PROMPT
from app.agents.gmail_tools import GMAIL_TOOLS
from app.agents.document_tools import DOCUMENT_TOOLS
from app.services.gemini_runtime import create_client
from app.services.memory_context import contextual_system



TOOL_DECLARATIONS = [
    *[types.FunctionDeclaration(
        name=tool.name, description=tool.description,
        parameters_json_schema=tool.args_schema.model_json_schema(),
    ) for tool in GMAIL_TOOLS+DOCUMENT_TOOLS],
    types.FunctionDeclaration(
        name="calculator",
        description="Calcula expressões matemáticas simples.",
        parameters_json_schema={
            "type": "object",
            "properties": {
                "expression": {"type": "string"},
            },
            "required": ["expression"],
        },
    ),
    types.FunctionDeclaration(
        name="current_datetime",
        description="Consulta a data e hora atuais.",
        parameters_json_schema={
            "type": "object",
            "properties": {
                "timezone": {"type": "string"},
            },
        },
    ),
    types.FunctionDeclaration(
        name="simulate_sensitive_action",
        description=(
            "Simula uma ação sensível solicitada pelo usuário. "
            "Use esta ferramenta quando o usuário pedir "
            "explicitamente uma simulação de ação sensível. "
            "A execução exige aprovação humana prévia."
        ),
        parameters_json_schema={
            "type": "object",
            "properties": {
                "description": {
                    "type": "string",
                    "description": (
                        "Descrição da ação sensível "
                        "que será simulada."
                    ),
                },
            },
            "required": ["description"],
        },
    ),
]



class GeminiAgent:
    def __init__(self):
        self.client = create_client()

    async def generate(
        self,
        messages: list[dict[str, str]],
    ) -> dict[str, Any]:
        contents = []

        for message in messages:
            if message["role"] == "system":
                continue

            role = (
                "model"
                if message["role"] == "assistant"
                else "user"
            )

            contents.append(
                types.Content(
                    role=role,
                    parts=[
                        types.Part.from_text(
                            text=message["content"]
                        )
                    ],
                )
            )

        response = await self.client.aio.models.generate_content(
            model=settings.GEMINI_MODEL,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=contextual_system(SYSTEM_PROMPT),
                temperature=0.3,
                tools=[
                    types.Tool(
                        function_declarations=TOOL_DECLARATIONS
                    )
                ],
                automatic_function_calling=(
                    types.AutomaticFunctionCallingConfig(
                        disable=True
                    )
                ),
            ),
        )

        function_calls = response.function_calls or []

        if function_calls:
            return {
                "type": "tool_calls",
                "calls": [
                    {
                        "name": call.name,
                        "args": dict(call.args or {}),
                    }
                    for call in function_calls
                ],
            }

        reply = response.text

        if not reply or not reply.strip():
            raise ValueError(
                "O Gemini não retornou uma resposta válida."
            )

        return {
            "type": "final",
            "content": reply.strip(),
        }


gemini_agent = GeminiAgent()
