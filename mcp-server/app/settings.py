from __future__ import annotations

from functools import lru_cache

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    backend_url: str = "http://api:8000"
    preview_secret: SecretStr  # shared with ai-service
    port: int = 8200
    app_env: str = "development"
    git_sha: str = ""
    sentry_dsn: SecretStr = SecretStr("")
    sentry_traces_sample_rate: float = Field(default=0.0, ge=0.0, le=1.0)
    # One adjust_stock_multi approval card may hold at most this many lines (stock count).
    adjust_multi_max_lines: int = 20


@lru_cache
def get_settings() -> Settings:
    return Settings()
