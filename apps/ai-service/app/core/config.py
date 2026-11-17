
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    APP_NAME: str = "LifeFlow AI Service"
    APP_ENV: str = "development"

    HOST: str = "127.0.0.1"
    PORT: int = 8000
    DATABASE_URL: str

    INTERNAL_API_KEY: str

    GEMINI_API_KEY: str
    GEMINI_MODEL: str = "gemini-2.5-flash"

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
    )


settings = Settings()
