
from typing import Any, Literal

from pydantic import BaseModel, Field, AwareDatetime, field_validator
from zoneinfo import ZoneInfo


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(
        min_length=1,
        max_length=20000,
    )


class MemoryContextItem(BaseModel):
    reference: str = Field(pattern=r'^memory:[a-f0-9-]{36}$')
    content: str = Field(min_length=1,max_length=2000)

class ProductivityContext(BaseModel):
    now: AwareDatetime
    timezone: str = Field(min_length=1,max_length=80)

    @field_validator('timezone')
    @classmethod
    def valid_timezone(cls,value):
        try: ZoneInfo(value)
        except (KeyError,ValueError): raise ValueError('Invalid timezone') from None
        return value

class ChatRequest(BaseModel):
    request_id: str | None = Field(default=None, max_length=100)
    conversation_id: str | None = None
    messages: list[ChatMessage] = Field(min_length=1, max_length=20)
    memory_context: list[MemoryContextItem] = Field(default_factory=list,max_length=5)
    productivity_context: ProductivityContext | None = None
    @field_validator('messages')
    @classmethod
    def context_budget(cls, value):
        if sum(len(m.content) for m in value) > 40000: raise ValueError('Context budget exceeded')
        return value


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
    orchestration: dict[str, Any] | None = None
    structured_output: dict[str, Any] | None = None

class RecoveryRequest(BaseModel):
    conversation_id: str = Field(min_length=1)
    interrupt_id: str = Field(min_length=1)
    tool_name: str = Field(min_length=1)
    tool_index: int = Field(ge=0)

class TurnRecoveryRequest(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=100)
    request_id: str = Field(min_length=1, max_length=100)
