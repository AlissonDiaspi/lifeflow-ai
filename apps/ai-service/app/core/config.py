
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field


class Settings(BaseSettings):
    APP_NAME: str = "LifeFlow AI Service"
    APP_ENV: str = "development"

    HOST: str = "127.0.0.1"
    PORT: int = 8000
    DATABASE_URL: str

    INTERNAL_API_KEY: str

    GEMINI_API_KEY: str
    GEMINI_MODEL: str = "gemini-2.5-flash"
    GEMINI_DAILY_REQUEST_LIMIT: int = Field(default=20, ge=0, le=20)
    GEMINI_REQUEST_TIMEOUT_MS: int = Field(default=25000,ge=1000,le=30000)
    GMAIL_OPERATION_TIMEOUT_SECONDS: int = Field(default=35,ge=31,le=35)
    GMAIL_AI_ENABLED: bool = False
    MEMORY_AI_ENABLED: bool = False
    DOCUMENT_AI_ENABLED: bool = False
    GMAIL_EMBEDDING_MODEL: str = "gemini-embedding-001"
    BACKEND_API_URL: str = "http://127.0.0.1:3001/api"

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
    )


settings = Settings()
