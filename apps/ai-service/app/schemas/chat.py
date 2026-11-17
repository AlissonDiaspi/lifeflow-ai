
from typing import Any, Literal

from pydantic import BaseModel, Field


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(
        min_length=1,
        max_length=20000,
    )


class ChatRequest(BaseModel):
    conversation_id: str | None = None
    messages: list[ChatMessage] = Field(min_length=1)


class ApprovalRequest(BaseModel):
    conversation_id: str = Field(min_length=1)
    interrupt_id: str = Field(min_length=1)
    approved: bool


class PendingApproval(BaseModel):
    interrupt_id: str
    tool_name: str
    arguments: dict[str, Any]
    message: str
    tool_index: int


class ChatResponse(BaseModel):
    conversation_id: str
    reply: str | None = None
    model: str
    status: Literal["completed", "pending_approval"]
    pending_approval: PendingApproval | None = None

class RecoveryRequest(BaseModel):
    conversation_id: str = Field(min_length=1)
    interrupt_id: str = Field(min_length=1)
    tool_name: str = Field(min_length=1)
    tool_index: int = Field(ge=0)
