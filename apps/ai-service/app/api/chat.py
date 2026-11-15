
import logging

from fastapi import APIRouter, Depends, HTTPException
from google.genai.errors import APIError

from app.core.security import verify_internal_api_key
from app.schemas.chat import ChatRequest, ChatResponse
from app.services.chat_service import chat_service


logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/internal/chat",
    tags=["LifeChat"],
    dependencies=[Depends(verify_internal_api_key)],
)


@router.post("/", response_model=ChatResponse)
async def chat(request: ChatRequest) -> ChatResponse:
    try:
        return await chat_service.process(request)

    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc

    except APIError as exc:
        logger.error(
            "Erro na API do Gemini: status=%s",
            exc.code,
        )

        if exc.code == 429:
            raise HTTPException(
                status_code=503,
                detail="Limite de requisições do Gemini atingido.",
            ) from exc

        if exc.code in (401, 403):
            raise HTTPException(
                status_code=502,
                detail="Falha na autenticação com o provedor de IA.",
            ) from exc

        raise HTTPException(
            status_code=502,
            detail="Não foi possível obter uma resposta do Gemini.",
        ) from exc
