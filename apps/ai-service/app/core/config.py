
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field,field_validator,ValidationInfo
from urllib.parse import urlsplit
from typing import Literal


class Settings(BaseSettings):
    APP_NAME: str = "LifeFlow AI Service"
    APP_ENV: str = "development"

    HOST: str = "127.0.0.1"
    PORT: int = 8000
    DATABASE_URL: str = Field(repr=False)

    INTERNAL_API_KEY: str = Field(repr=False)

    GEMINI_API_KEY: str = Field(repr=False)
    # No billing is enabled by this setting. Operator must verify provider terms first.
    GEMINI_DATA_HANDLING: Literal['unverified','unpaid','no_training'] = 'unverified'
    GEMINI_MODEL: str = "gemini-2.5-flash"
    GEMINI_DAILY_REQUEST_LIMIT: int = Field(default=20, ge=0, le=20)
    GEMINI_REQUEST_TIMEOUT_MS: int = Field(default=25000,ge=1000,le=30000)
    GMAIL_OPERATION_TIMEOUT_SECONDS: int = Field(default=35,ge=31,le=35)
    GMAIL_AI_ENABLED: bool = False
    MEMORY_AI_ENABLED: bool = False
    DOCUMENT_AI_ENABLED: bool = False
    GMAIL_EMBEDDING_MODEL: str = "gemini-embedding-001"
    INTERNAL_SERVICE_HOSTS: str = ''
    BACKEND_API_URL: str = "http://127.0.0.1:3001/api"
    @field_validator('BACKEND_API_URL')
    @classmethod
    def internal_backend(cls,value:str,info:ValidationInfo):
        url=urlsplit(value);local={'localhost','127.0.0.1','::1'}
        allowed=local|set(info.data.get('INTERNAL_SERVICE_HOSTS','').split(','))
        if url.hostname not in allowed or url.scheme not in ('http','https') or url.username or url.password or url.query or url.fragment:
            raise ValueError('Invalid internal backend origin')
        if info.data.get('APP_ENV')=='production' and url.scheme!='https' and url.hostname not in local:
            raise ValueError('Production internal traffic requires TLS')
        return value
    LANGGRAPH_SCHEMA: str = Field(default='langgraph',pattern=r'^[a-z_][a-z0-9_]{0,62}$')
    AI_RELEASE_VERSION: str = Field(default="phase11-v1", pattern=r"^[a-zA-Z0-9_.-]{1,64}$")
    # Optional operator-supplied estimates for GEMINI_MODEL only. Never assume a paid tariff.
    AI_PRICING_VERSION: str = Field(default="unconfigured", pattern=r"^[a-zA-Z0-9_.-]{1,64}$")
    AI_INPUT_USD_PER_MILLION: float | None = Field(default=None, ge=0, le=1000, allow_inf_nan=False)
    AI_OUTPUT_USD_PER_MILLION: float | None = Field(default=None, ge=0, le=1000, allow_inf_nan=False)
    AI_CACHED_INPUT_USD_PER_MILLION: float | None = Field(default=None, ge=0, le=1000, allow_inf_nan=False)

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
        hide_input_in_errors=True,
    )


settings = Settings()
