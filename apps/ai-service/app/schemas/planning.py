from datetime import date
from typing import Literal, Any
from pydantic import BaseModel, ConfigDict, Field, AwareDatetime, field_validator
from zoneinfo import ZoneInfo

class PlanningEnvelope(BaseModel):
    model_config = ConfigDict(extra='allow')
    schemaVersion: Literal['central-plan-v1']
    status: Literal['COMPLETE', 'PARTIAL']
    day: date
    timezone: str
    generatedAt: AwareDatetime
    sources: dict[str, dict[str, Any]]
    plan: dict[str, Any]
    conflicts: list[dict[str, str]] = Field(max_length=50)
    emailDeadlines: list[dict[str, Any]] = Field(max_length=25)
    preferences: list[dict[str, str]] = Field(max_length=5)
    warnings: list[str] = Field(max_length=10)
    @field_validator('timezone')
    @classmethod
    def timezone_exists(cls, value):
        ZoneInfo(value)
        return value
    @field_validator('plan')
    @classmethod
    def valid_plan(cls, value):
        if not isinstance(value.get('days'), list) or len(value['days']) > 1 or type(value.get('unscheduledTasks')) is not int:
            raise ValueError('Invalid daily planning structure')
        return value
