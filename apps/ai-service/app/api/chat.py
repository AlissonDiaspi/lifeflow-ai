
from fastapi import APIRouter, Depends, Header, HTTPException, status

from app.core.config import settings
from app.schemas.chat import (
    ApprovalRequest,
    ChatRequest,
    ChatResponse,
    RecoveryRequest,
)
from app.services.chat_service import chat_service
from app.agents.gmail_tools import gmail_scope


async def verify_internal_api_key(
    x_internal_api_key: str | None = Header(default=None),
) -> None:
    expected_key = settings.INTERNAL_API_KEY

    if (
        not expected_key
        or not x_internal_api_key
        or x_internal_api_key != expected_key
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid internal API key",
        )


router = APIRouter(
    prefix="/internal/chat",
    tags=["Internal Chat"],
    dependencies=[Depends(verify_internal_api_key),Depends(gmail_scope)],
)


@router.post("/", response_model=ChatResponse)
async def process_chat(request: ChatRequest):
    try:
        return await chat_service.process(request)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc


@router.post("/approvals", response_model=ChatResponse)
async def approve_tool(request: ApprovalRequest):
    try:
        return await chat_service.approve(request)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc


@router.post("/recover", response_model=ChatResponse)
async def recover_chat(request: RecoveryRequest):
    try:
        return await chat_service.recover(request)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
