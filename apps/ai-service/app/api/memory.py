from fastapi import APIRouter,Depends
from app.core.config import settings
from app.core.security import verify_internal_api_key
from app.api.gmail import execute
from app.services.gmail_retrieval import EmbeddingRequest,EmbeddingResponse,embed

router=APIRouter(prefix='/internal/memory',tags=['Internal Memory'],dependencies=[Depends(verify_internal_api_key)])

@router.post('/embed',response_model=EmbeddingResponse)
async def embed_memories(request:EmbeddingRequest):
    return await execute('memory.embed',embed(request,enabled=settings.MEMORY_AI_ENABLED))
