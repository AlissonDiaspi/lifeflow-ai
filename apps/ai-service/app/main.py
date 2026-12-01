
from fastapi import FastAPI, Depends
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi import HTTPException
from contextlib import asynccontextmanager
from app.core.request_runtime import RequestRuntimeMiddleware,measurements
from app.core.database import pool_for,close_pools

@asynccontextmanager
async def lifespan(app):
    yield
    await close_pools()

from app.core.config import settings
from app.core.security import verify_internal_api_key
from app.api.chat import router as chat_router
from app.api.gmail import router as gmail_router
from app.api.memory import router as memory_router
from app.api.documents import router as documents_router


app = FastAPI(
    title=settings.APP_NAME,
    version="0.1.0",
    lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None,
)
app.add_middleware(RequestRuntimeMiddleware)

@app.exception_handler(RequestValidationError)
async def validation_error(request,error):
    # Pydantic's default 'input'/'ctx' may contain private text or credentials.
    return JSONResponse(status_code=422,content={'detail':[{'loc':[str(x)[:80] for x in item['loc'][:8]],'type':item['type'],'msg':'Invalid input'} for item in error.errors()[:20]]})

@app.get('/health/live')
async def live():return {'status':'ok','service':'lifeflow-ai-service'}

@app.get('/internal/ready',dependencies=[Depends(verify_internal_api_key)])
async def ready():
    try:
        pool=await pool_for()
        async with pool.connection() as connection:
            row=await (await connection.execute('SELECT to_regclass(\'"ModelObservation"\'),to_regclass(\'"GeminiDailyUsage"\'),to_regclass(\'"GeminiCircuit"\')')).fetchone()
            if not all(row):raise ValueError('Migration required')
        return {'status':'ready'}
    except Exception:raise HTTPException(503,'Dependencies unavailable') from None

@app.get('/internal/metrics',dependencies=[Depends(verify_internal_api_key)])
async def metrics():return {'http':measurements.copy(),'pool_max_per_purpose':2}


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
        "private_ai_allowed": settings.GEMINI_DATA_HANDLING=='no_training',
        "release":settings.AI_RELEASE_VERSION,
    }


app.include_router(chat_router)
app.include_router(gmail_router)
app.include_router(memory_router)
app.include_router(documents_router)
