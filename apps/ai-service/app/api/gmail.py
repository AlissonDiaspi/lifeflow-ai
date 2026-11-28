import asyncio
import json
import logging
import math
from uuid import uuid4
from fastapi import APIRouter, Depends, HTTPException
from app.core.config import settings
from app.core.security import verify_internal_api_key
from app.schemas.gmail import GmailAnalysisRequest, GmailAnalysisResponse
from app.services.gmail_retrieval import (
    EmbeddingRequest, EmbeddingResponse, AnswerRequest, GroundedAnswer,
    embed as embed_email, answer as answer_email,
)
from app.services.gmail_drafts import DraftRequest,DraftResponse,draft as generate_draft
from app.services.gemini_runtime import GeminiFailure,classify_failure

router=APIRouter(prefix="/internal/gmail",tags=["Internal Gmail"],dependencies=[Depends(verify_internal_api_key)])
logger=logging.getLogger("lifeflow.gmail")

async def execute(operation,awaitable):
    request_id=str(uuid4())
    try:
        return await asyncio.wait_for(awaitable,timeout=settings.GMAIL_OPERATION_TIMEOUT_SECONDS)
    except TimeoutError:
        failure=GeminiFailure("APPLICATION_TIMEOUT",True,error_type="TimeoutError")
    except HTTPException:
        raise
    except Exception as error:
        failure=classify_failure(error)
    if failure.code in ("UNSUPPORTED_EVIDENCE","UNSUPPORTED_CITATION","EMBEDDING_RESPONSE_INVALID","MODEL_RESPONSE_INVALID"):
        status=502
    elif failure.code in ("PROVIDER_RATE_LIMIT", "LOCAL_DAILY_BUDGET"):
        status=429
    elif failure.code in ("SDK_TIMEOUT","PROVIDER_TIMEOUT","APPLICATION_TIMEOUT","DOCUMENT_EXTRACT_TIMEOUT"):
        status=504
    elif failure.retryable or failure.code=="AI_DISABLED":
        status=503
    else:
        status=502
    detail={"code":failure.code,"retryable":failure.retryable,
        "provider_status":failure.status_code,"request_id":request_id}
    if failure.validation_errors:
        detail["validation_errors"]=failure.validation_errors
    logger.warning(json.dumps({"event":"gmail.ai_failed","operation":operation,**detail,"error_type":failure.error_type}))
    headers={"Retry-After":str(max(1,math.ceil(failure.retry_after_ms/1000) or 3))} if failure.retryable else None
    raise HTTPException(status_code=status,detail=detail,headers=headers) from None

@router.get("/status")
async def status():
    return {"enabled":settings.GMAIL_AI_ENABLED,"model":settings.GEMINI_MODEL,
        "embedding_model":settings.GMAIL_EMBEDDING_MODEL,"api_version":"v1beta","sdk_attempts":1,
        "request_timeout_ms":settings.GEMINI_REQUEST_TIMEOUT_MS,
        "operation_timeout_seconds":settings.GMAIL_OPERATION_TIMEOUT_SECONDS}

@router.post("/draft",response_model=DraftResponse)
async def draft(request:DraftRequest):
    return await execute("draft",generate_draft(request))

@router.post("/embed",response_model=EmbeddingResponse)
async def embed(request:EmbeddingRequest):
    return await execute("embed",embed_email(request))

@router.post("/answer",response_model=GroundedAnswer)
async def answer(request:AnswerRequest):
    return await execute("answer",answer_email(request))

@router.post("/analyze",response_model=GmailAnalysisResponse)
async def analyze(request:GmailAnalysisRequest):
    from app.services.gmail_service import gmail_service
    return await execute("analyze",gmail_service.analyze(request))

