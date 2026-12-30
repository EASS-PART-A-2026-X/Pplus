from __future__ import annotations

import re
from decimal import Decimal
from functools import lru_cache
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import SecretStr, ValidationError, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic_settings.exceptions import SettingsError

from app.platform.privacy import is_local_url

_AI_BUDGET_MARGIN_S = 5
_MIN_SECRET_LENGTH = 32
_PLACEHOLDER_PASSWORDS = frozenset({"app", "change-me-migrator", "change-me-app", "postgres"})
_PLACEHOLDER_MARKERS = ("change-me", "changeme", "placeholder", "replace-me", "your-secret")
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"})  # noqa: S104


def _is_placeholder(value: str) -> bool:
    low = value.lower()
    return any(marker in low for marker in _PLACEHOLDER_MARKERS)


def _url_password(url: str) -> str | None:
    try:
        return urlsplit(url).password
    except ValueError:
        return None


class Settings(BaseSettings):
    """Process configuration, read from environment variables (and an optional .env file)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: Literal["development", "test", "production"] = "development"
    auth_mode: Literal["dev", "session"] = "dev"
    dev_user_email: str = "admin@pplus.local"
    dev_tenant_slug: str = "pplus"
    database_url: SecretStr
    migration_database_url: SecretStr
    db_pool_size: int = 5
    db_max_overflow: int = 10
    db_pool_recycle_seconds: int = 1800
    principal_cache_ttl_seconds: int = 30
    log_level: str = "INFO"
    log_format: Literal["console", "json"] = "console"
    cors_origins: list[str] = ["http://localhost:3000"]
    idempotency_ttl_hours: int = 48
    scan_ollama_url: str = "http://localhost:11434"
    # Lets model URLs (receipt scan here, the chat model in ai-service) leave the private network.
    allow_remote_model: bool = False
    scan_model: str = "qwen2.5vl:7b"
    scan_timeout_seconds: int = 120
    scan_max_image_bytes: int = 8_000_000
    assistant_token_secret: SecretStr = SecretStr("")
    assistant_token_ttl_seconds: int = 180
    ai_service_url: str = "http://ai-service:8100"
    ai_service_secret: SecretStr = SecretStr("")
    ai_service_timeout_seconds: int = 90
    # Mirrors the ai-service's TURN_TIMEOUT_SECONDS (compose passes this value to it). The
    # ai-service must end a turn, and report the writes it ran, before this service gives up.
    ai_turn_budget_seconds: int = 80
    assistant_max_turns_per_day: int = 500
    assistant_history_turns: int = 12
    assistant_action_ttl_seconds: int = 600
    assistant_lease_seconds: int = 100
    # A running turn's producer beats every `heartbeat_seconds`; one silent for `stale_seconds` is a
    # crashed producer (its turn may be failed and sealed by the next request).
    assistant_heartbeat_seconds: int = 3
    assistant_heartbeat_stale_seconds: int = 9
    # Conversations with no activity for this many days are deleted by `make assistant-purge`.
    assistant_retention_days: int = 90
    # Which model the ai-service runs (the same AI_MODE it reads); only reported to the admin app.
    ai_mode: Literal["real", "test"] = "test"
    # Used by ai-service/mcp-server; the backend only checks its strength when it is present.
    preview_secret: SecretStr = SecretStr("")
    # Bearer token for GET /metrics; empty disables the endpoint (404).
    metrics_token: SecretStr = SecretStr("")
    # Optional release SHA reported to Sentry (falls back to package version when unset).
    git_sha: str = ""
    # Opt-in Sentry DSN; empty disables Sentry completely (zero network / background threads).
    sentry_dsn: SecretStr = SecretStr("")
    # Sentry performance trace sampling ratio in [0, 1] (Decimal to respect the no-float rule).
    sentry_traces_sample_rate: Decimal = Decimal("0")
    # Optional service name tag for telemetry / tracing.
    otel_service_name: str = ""
    # Postgres token-bucket limiter. Unset: on in production, off elsewhere (tests, dev).
    rate_limit_enabled: bool = False
    rate_limit_auth_per_minute: int = 10
    rate_limit_assistant_per_minute: int = 30

    @model_validator(mode="before")
    @classmethod
    def _rate_limit_on_in_production(cls, data: object) -> object:
        if isinstance(data, dict) and data.get("rate_limit_enabled") is None:
            data = dict(data)
            data.pop("rate_limit_enabled", None)
            if data.get("app_env") == "production":
                data["rate_limit_enabled"] = True
        return data

    @model_validator(mode="after")
    def _valid_sentry_sample_rate(self) -> Self:
        if not (Decimal("0") <= self.sentry_traces_sample_rate <= Decimal("1")):
            msg = "SENTRY_TRACES_SAMPLE_RATE must be between 0 and 1"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _rate_limits_positive(self) -> Self:
        if self.rate_limit_auth_per_minute < 1 or self.rate_limit_assistant_per_minute < 1:
            msg = (
                "RATE_LIMIT_AUTH_PER_MINUTE and RATE_LIMIT_ASSISTANT_PER_MINUTE must be at least 1"
            )
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _refuse_dev_auth_in_production(self) -> Self:
        if self.auth_mode == "dev" and self.app_env == "production":
            msg = "AUTH_MODE=dev is not allowed when APP_ENV=production"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _ai_budget_inside_ours(self) -> Self:
        if self.ai_service_timeout_seconds < self.ai_turn_budget_seconds + _AI_BUDGET_MARGIN_S:
            msg = (
                "AI_SERVICE_TIMEOUT_SECONDS must be at least "
                f"{_AI_BUDGET_MARGIN_S} s longer than AI_TURN_BUDGET_SECONDS"
            )
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _scan_model_stays_private(self) -> Self:
        if not self.allow_remote_model and not is_local_url(self.scan_ollama_url):
            msg = (
                "SCAN_OLLAMA_URL is outside the local/private network: receipt images would "
                "leave it. Use a local address or set ALLOW_REMOTE_MODEL=true on purpose."
            )
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _lease_outlives_ai_budget(self) -> Self:
        # A batch owns its actions for the lease; it must outlast the ai-service call.
        if self.assistant_lease_seconds <= self.ai_service_timeout_seconds:
            msg = "ASSISTANT_LEASE_SECONDS must be greater than AI_SERVICE_TIMEOUT_SECONDS"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _heartbeat_tolerates_a_missed_beat(self) -> Self:
        if self.assistant_heartbeat_seconds < 1 or self.assistant_retention_days < 1:
            msg = "ASSISTANT_HEARTBEAT_SECONDS and ASSISTANT_RETENTION_DAYS must be at least 1"
            raise ValueError(msg)
        if self.assistant_heartbeat_stale_seconds < 2 * self.assistant_heartbeat_seconds:
            msg = "ASSISTANT_HEARTBEAT_STALE_SECONDS must be at least twice the heartbeat interval"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _require_assistant_secret_in_production(self) -> Self:
        if self.app_env == "production" and not self.assistant_token_secret.get_secret_value():
            msg = "ASSISTANT_TOKEN_SECRET must be set when APP_ENV=production"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _require_ai_service_secret_in_production(self) -> Self:
        if self.app_env == "production" and not self.ai_service_secret.get_secret_value():
            msg = "AI_SERVICE_SECRET must be set when APP_ENV=production"
            raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _refuse_weak_secrets_in_production(self) -> Self:
        if self.app_env != "production":
            return self
        for name, secret in (
            ("ASSISTANT_TOKEN_SECRET", self.assistant_token_secret),
            ("AI_SERVICE_SECRET", self.ai_service_secret),
            ("PREVIEW_SECRET", self.preview_secret),
        ):
            value = secret.get_secret_value()
            # Empty is reported by the dedicated "must be set" validators above.
            if value and (len(value) < _MIN_SECRET_LENGTH or _is_placeholder(value)):
                msg = (
                    f"{name} must be at least {_MIN_SECRET_LENGTH} characters and not a "
                    "placeholder when APP_ENV=production"
                )
                raise ValueError(msg)
        for name, url in (
            ("DATABASE_URL", self.database_url),
            ("MIGRATION_DATABASE_URL", self.migration_database_url),
        ):
            password = _url_password(url.get_secret_value())
            if password is None or password in _PLACEHOLDER_PASSWORDS or _is_placeholder(password):
                msg = f"{name} must carry a non-default password when APP_ENV=production"
                raise ValueError(msg)
        return self

    @model_validator(mode="after")
    def _refuse_open_cors_in_production(self) -> Self:
        if self.app_env != "production":
            return self
        for origin in self.cors_origins:
            host = (urlsplit(origin).hostname or "").lower()
            if "*" in origin or host in _LOCAL_HOSTS:
                msg = "CORS_ORIGINS must not contain wildcards or localhost when APP_ENV=production"
                raise ValueError(msg)
        return self


class ConfigError(Exception):
    """Startup configuration is invalid; the message is a single line."""


def load_settings(*, _env_file: str | None = ".env") -> Settings:
    """Build Settings, turning a validation failure into a one-line ConfigError."""
    try:
        return Settings(_env_file=_env_file)  # required fields come from the environment
    except SettingsError as exc:
        # e.g. malformed JSON in a complex env var (message names the field)
        found = re.search(r'field "([^"]+)"', str(exc))
        where = found.group(1).upper() if found else "SETTINGS"
        msg = f"Invalid setting {where}: could not parse the value"
        raise ConfigError(msg) from None
    except ValidationError as exc:
        errors = exc.errors()
        for err in errors:
            if err["type"] == "missing" and err["loc"]:
                msg = f"Missing required setting: {str(err['loc'][0]).upper()}"
                raise ConfigError(msg) from None
        first = errors[0]
        where = ".".join(str(p) for p in first["loc"]).upper() or "SETTINGS"
        reason = " ".join(str(first["msg"]).split())
        msg = f"Invalid setting {where}: {reason}"
        raise ConfigError(msg) from None


@lru_cache
def get_settings() -> Settings:
    return load_settings()
