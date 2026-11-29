
from fastapi import APIRouter, Depends, Header, HTTPException, status
import asyncio

from app.core.config import settings
from app.schemas.chat import (
    TurnRecoveryRequest,
    ApprovalRequest,
    ChatRequest,
    ChatResponse,
    RecoveryRequest,
)
from app.services.chat_service import chat_service
from app.agents.gmail_tools import gmail_scope
from app.agents.gmail_tools import gmail_capability
from app.services.streaming import chat_events
from fastapi.responses import StreamingResponse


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

@router.post('/stream')
async def stream_chat(request: ChatRequest):
    return StreamingResponse(chat_events(request, gmail_capability.get()), media_type='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

@router.post('/recover-turn', response_model=ChatResponse)
async def recover_turn(request: TurnRecoveryRequest):
    from app.services.agent_service import agent_service
    try:
        result = await asyncio.wait_for(agent_service.recover_turn(request.conversation_id, request.request_id), timeout=40)
        return chat_service._build_response(request.conversation_id, result)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except TimeoutError:
        raise HTTPException(status_code=503, detail='Checkpoint recovery timeout') from None

@router.post('/abandon-turn')
async def abandon_turn(request: TurnRecoveryRequest):
    from app.services.agent_service import agent_service
    try:
        await asyncio.wait_for(agent_service.abandon_turn(request.conversation_id, request.request_id), timeout=40)
        return {'status': 'abandoned', 'providerCalls': 0}
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except TimeoutError:
        raise HTTPException(status_code=503, detail='Checkpoint closure timeout') from None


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
