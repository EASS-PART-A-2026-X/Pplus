"""Service configuration (environment / `.env`)."""

from __future__ import annotations

from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.privacy import check_model_endpoints

_MIN_DIGEST = 12
_PROMPTS = Path(__file__).parent / "prompts"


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
    # Kept strictly inside the backend's AI_SERVICE_TIMEOUT_SECONDS (90 s, which its settings
    # require to be at least 5 s longer: AI_TURN_BUDGET_SECONDS there mirrors this value), so the
    # service always ends a turn, and reports the writes it ran, before the backend gives up.
    turn_timeout_seconds: int = 80
    max_tool_calls: int = 12
    prompt_version: str = "assistant.v2"
    max_write_proposals: int = 5
    # A second, reasoning call that confirms every proposed write before a card is shown.
    verify_writes: bool = True
    # An immediate `tool_start`/`tool_end` pair ("thinking") so the first event of a turn never
    # waits for the model; the unit tests that count events turn it off.
    progress_event: bool = True
    verify_max_tokens: int = 1024
    # Own deadline of that call: past it (or on any error) the card is shown unchecked, because
    # the user's approval still gates the write. Also capped by what is left of the turn budget.
    verify_timeout_seconds: float = Field(default=20.0, gt=0)
    # Comma-separated Ollama base URLs (one model server each); empty means just `ollama_url`.
    ollama_base_urls: str = ""
    # Concurrent turns per endpoint (a local GPU serves about one at a time) and the wait line
    # behind them: a turn that finds the line full, or waits longer than the limit, gets
    # `assistant.busy`. The wait counts toward `turn_timeout_seconds`.
    model_slots_per_endpoint: int = Field(default=1, ge=1)
    queue_max_length: int = Field(default=8, ge=0)
    queue_max_wait_seconds: int = Field(default=30, ge=0)
    # Seconds between endpoint health/digest probes; 0 probes only at startup.
    endpoint_probe_seconds: int = Field(default=15, ge=0)
    # Privacy guard: model endpoints must be local/private unless this is set on purpose.
    allow_remote_model: bool = False
    # Pin of the model weights: the digest `/api/tags` reports for `chat_model` (a prefix of at
    # least 12 hex characters, with or without `sha256:`). Empty = no pin.
    model_digest: str = ""
    # Tool router: send `core` plus only the tool groups the request needs (app/router.py), with
    # slimmed schemas. `tool_schema_max_tokens` is the hard cap (estimated tokens) on the tool
    # schemas of one model call; past it the least certain groups are dropped first.
    tool_routing: bool = True
    tool_schema_max_tokens: int = Field(default=3300, ge=500)
    # Test mode only: artificial delay of every scripted model response (load tests).
    scripted_delay_ms: int = Field(default=0, ge=0)
    # Bearer token for GET /metrics; empty disables the endpoint (404).
    metrics_token: SecretStr = SecretStr("")
    # Telemetry (all opt-in; empty SENTRY_DSN disables Sentry completely).
    app_env: str = "development"
    git_sha: str = ""
    sentry_dsn: SecretStr = SecretStr("")
    sentry_traces_sample_rate: float = Field(default=0.0, ge=0.0, le=1.0)

    @field_validator("provider", mode="before")
    @classmethod
    def _only_local_provider(cls, value: object) -> object:
        if value != "ollama":
            raise ValueError(
                "only the local 'ollama' provider is allowed: masking of personal data "
                "is required before a non-local provider can be used"
            )
        return value

    @field_validator("prompt_version", mode="before")
    @classmethod
    def _blank_prompt_version_is_default(cls, value: object) -> object:
        """Compose passes `PROMPT_VERSION=` when it is unset: that means the default."""
        if isinstance(value, str) and not value.strip():
            return cls.model_fields["prompt_version"].default
        return value

    @field_validator("model_digest", mode="after")
    @classmethod
    def _normalise_digest(cls, value: str) -> str:
        digest = value.strip().lower().removeprefix("sha256:")
        if digest and (
            len(digest) < _MIN_DIGEST or any(c not in "0123456789abcdef" for c in digest)
        ):
            msg = "MODEL_DIGEST must be at least 12 hex characters (as `ollama list` shows)"
            raise ValueError(msg)
        return digest

    @property
    def model_endpoint_urls(self) -> list[str]:
        """The model servers, in order: `OLLAMA_BASE_URLS` or else `OLLAMA_URL`."""
        urls = [u.strip().rstrip("/") for u in self.ollama_base_urls.split(",") if u.strip()]
        return list(dict.fromkeys(urls)) or [self.ollama_url.rstrip("/")]

    @model_validator(mode="after")
    def _queue_wait_inside_the_turn_budget(self) -> Self:
        if self.queue_max_wait_seconds >= self.turn_timeout_seconds:
            msg = "QUEUE_MAX_WAIT_SECONDS must be shorter than TURN_TIMEOUT_SECONDS"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _pin_needs_probing(self) -> Self:
        if self.model_digest and self.endpoint_probe_seconds == 0:
            msg = "MODEL_DIGEST needs ENDPOINT_PROBE_SECONDS > 0 (the pin is checked by the probe)"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _prompt_file_exists(self) -> Self:
        if not (_PROMPTS / f"{self.prompt_version}.md").is_file():
            msg = f"PROMPT_VERSION {self.prompt_version!r} has no file in app/prompts/"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _privacy_guard(self) -> Self:
        check_model_endpoints(self.model_endpoint_urls, allow_remote=self.allow_remote_model)
        return self
