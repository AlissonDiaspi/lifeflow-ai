
from fastapi import FastAPI, Depends

from app.core.config import settings
from app.core.security import verify_internal_api_key
from app.api.chat import router as chat_router
from app.api.gmail import router as gmail_router
from app.api.memory import router as memory_router
from app.api.documents import router as documents_router


app = FastAPI(
    title=settings.APP_NAME,
    version="0.1.0",
)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "lifeflow-ai-service",
    }


@app.get(
    "/internal/status",
    dependencies=[Depends(verify_internal_api_key)],
)
async def internal_status():
    return {
        "status": "ok",
        "service": "lifeflow-ai-service",
        "communication": "authenticated",
    }


app.include_router(chat_router)
app.include_router(gmail_router)
app.include_router(memory_router)
app.include_router(documents_router)
