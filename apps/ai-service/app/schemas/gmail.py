from datetime import datetime
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator

ANALYSIS_VERSION = "gmail-analysis-v1"
Category = Literal["UNCLASSIFIED", "PRIMARY", "WORK", "PERSONAL", "FINANCE", "PROMOTIONS", "SOCIAL", "SPAM", "OTHER"]
Priority = Literal["UNCLASSIFIED", "LOW", "MEDIUM", "HIGH", "URGENT"]

class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

class GmailAnalysisRequest(StrictModel):
    version: Literal["gmail-analysis-v1"]
    subject: str = Field(max_length=1000)
    sender: str = Field(max_length=320)
    text: str = Field(max_length=15000)
    received_at: datetime
    timezone: str = "America/Bahia"
    labels: list[str] = Field(default_factory=list, max_length=30)
    retrying_evidence: bool = False

    @field_validator("received_at")
    @classmethod
    def aware(cls, value):
        if value.tzinfo is None:
            raise ValueError("Timezone offset is required")
        return value

    @field_validator("timezone")
    @classmethod
    def timezone_exists(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Invalid timezone") from None
        return value

class TaskSuggestion(StrictModel):
    title: str = Field(min_length=1, max_length=300)
    evidence: str = Field(min_length=1, max_length=500)

class AppointmentSuggestion(TaskSuggestion):
    starts_at: datetime | None = None

    @field_validator("starts_at")
    @classmethod
    def aware(cls, value):
        if value is not None and value.tzinfo is None:
            raise ValueError("Timezone offset is required")
        return value

class GmailAnalysis(StrictModel):
    category: Category
    priority: Priority
    summary: str = Field(min_length=1, max_length=2000)
    intent: str = Field(max_length=120, description="Rótulo curto da intenção, até 80 caracteres, por exemplo: boas-vindas, cobrança, pedido de resposta. Não escreva uma frase ou resumo neste campo.")
    requires_action: bool
    requires_reply: bool
    action_description: str | None = Field(default=None, max_length=1000)
    deadline_at: datetime | None = None
    confidence: float = Field(ge=0, le=1, allow_inf_nan=False)
    evidence: list[str] = Field(default_factory=list, max_length=10)
    tasks: list[TaskSuggestion] = Field(default_factory=list, max_length=10)
    appointments: list[AppointmentSuggestion] = Field(default_factory=list, max_length=10)

    @field_validator("deadline_at")
    @classmethod
    def aware(cls, value):
        if value is not None and value.tzinfo is None:
            raise ValueError("Timezone offset is required")
        return value

class GmailAnalysisResponse(StrictModel):
    version: Literal["gmail-analysis-v1"] = ANALYSIS_VERSION
    model: str = Field(min_length=1, max_length=120)
    analysis: GmailAnalysis
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)

