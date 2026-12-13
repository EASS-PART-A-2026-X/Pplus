"""Service configuration (environment / `.env`)."""

from __future__ import annotations

from typing import Literal

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All settings; `provider` is pinned to local Ollama (masking is required before any other)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ai_mode: Literal["real", "test"] = "test"
    ollama_url: str = "http://host.docker.internal:11434"
    chat_model: str = "pplus-qwen3-14b"
    chat_think: bool = False
    # 0 = deterministic tool arguments. `max_output_tokens` caps one model call (thinking included).
    chat_temperature: float = 0.3
    chat_top_p: float = 0.8
    max_output_tokens: int = 2048
    # Only "ollama": a non-local provider needs PII masking first (spec §7).
    provider: Literal["ollama"] = "ollama"
    mcp_url: str = "http://mcp-server:8200/mcp"
    mcp_preview_url: str = "http://mcp-server:8200/internal/preview"
    preview_secret: SecretStr
    ai_service_secret: SecretStr
    turn_timeout_seconds: int = 90
    max_tool_calls: int = 12
    max_write_proposals: int = 5
    # A second, reasoning call that confirms every proposed write before a card is shown.
    verify_writes: bool = True
    verify_max_tokens: int = 3000
    prompt_version: str = "assistant.v2"

    @field_validator("provider", mode="before")
    @classmethod
    def _only_local_provider(cls, value: object) -> object:
        if value != "ollama":
            raise ValueError(
                "only the local 'ollama' provider is allowed: masking of personal data "
                "is required before a non-local provider can be used"
            )
        return value
