from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.platform.settings import ConfigError, Settings, get_settings, load_settings


def test_missing_database_url_names_the_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(ValidationError, match=r"DATABASE_URL|database_url"):
        Settings(_env_file=None)


def test_dev_auth_refused_in_production() -> None:
    with pytest.raises(ValidationError, match="AUTH_MODE=dev"):
        Settings(
            _env_file=None,
            app_env="production",
            auth_mode="dev",
            database_url="x",
            migration_database_url="y",
        )


def test_secrets_not_in_repr() -> None:
    s = Settings(
        _env_file=None,
        database_url="postgresql://u:hunter2@h/d",
        migration_database_url="postgresql://m:hunter3@h/d",
    )
    assert "hunter2" not in repr(s)
    assert "hunter3" not in repr(s)
    assert "hunter2" not in str(s)


def test_defaults() -> None:
    s = Settings(
        _env_file=None,
        database_url="a",
        migration_database_url="b",
    )
    assert s.app_env == "development"
    assert s.auth_mode == "dev"
    assert s.cors_origins == ["http://localhost:3000"]
    assert s.idempotency_ttl_hours == 48


def test_get_settings_is_cached(monkeypatch: pytest.MonkeyPatch) -> None:
    get_settings.cache_clear()
    monkeypatch.setenv("DATABASE_URL", "postgresql://a/b")
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql://a/b")
    try:
        assert get_settings() is get_settings()
    finally:
        get_settings.cache_clear()


def test_missing_setting_message_is_one_line(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql+asyncpg://m:m@h/d")
    with pytest.raises(ConfigError) as e:
        load_settings(_env_file=None)
    assert str(e.value) == "Missing required setting: DATABASE_URL"


def test_missing_migration_url_names_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://a:a@h/d")
    monkeypatch.delenv("MIGRATION_DATABASE_URL", raising=False)
    with pytest.raises(ConfigError) as e:
        load_settings(_env_file=None)
    assert str(e.value) == "Missing required setting: MIGRATION_DATABASE_URL"


def test_other_invalid_setting_is_one_line_without_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://a:hunter2@h/d")
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql+asyncpg://m:m@h/d")
    monkeypatch.setenv("AUTH_MODE", "bogus")
    with pytest.raises(ConfigError) as e:
        load_settings(_env_file=None)
    assert "\n" not in str(e.value)
    assert str(e.value).startswith("Invalid setting AUTH_MODE")
    assert "hunter2" not in str(e.value)


def test_malformed_json_env_var_is_one_line_config_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://a:hunter2@h/d")
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql+asyncpg://m:m@h/d")
    monkeypatch.setenv("CORS_ORIGINS", "not-json")
    with pytest.raises(ConfigError) as e:
        load_settings(_env_file=None)
    assert str(e.value) == "Invalid setting CORS_ORIGINS: could not parse the value"
    assert "hunter2" not in str(e.value)


def test_the_lease_must_outlast_the_ai_service_timeout() -> None:
    base = {"_env_file": None, "database_url": "a", "migration_database_url": "b"}
    ok = Settings(**base, ai_service_timeout_seconds=90, assistant_lease_seconds=100)  # type: ignore[arg-type]
    assert ok.assistant_lease_seconds == 100
    with pytest.raises(ValidationError, match="ASSISTANT_LEASE_SECONDS"):
        Settings(**base, ai_service_timeout_seconds=100, assistant_lease_seconds=100)  # type: ignore[arg-type]
