from fastapi import Depends, FastAPI

from app.core.config import settings
from app.core.security import verify_internal_api_key


app = FastAPI(
    title=settings.APP_NAME,
    description="LifeFlow AI - Artificial Intelligence Service",
    version="0.1.0",
)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "lifeflow-ai-service",
        "environment": settings.APP_ENV,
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