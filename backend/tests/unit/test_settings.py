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


GOOD = "k" * 40
GOOD_PROD: dict[str, object] = {
    "app_env": "production",
    "auth_mode": "session",
    "database_url": "postgresql+asyncpg://pplus_app:Zx9-long-random@db/pplus",
    "migration_database_url": "postgresql+asyncpg://pplus_migrator:Qw7-long-random@db/pplus",
    "assistant_token_secret": GOOD,
    "ai_service_secret": GOOD + "a",
    "preview_secret": GOOD + "b",
    "cors_origins": ["https://app.example.com"],
}


def _prod(**over: object) -> Settings:
    return Settings(_env_file=None, **{**GOOD_PROD, **over})  # type: ignore[arg-type]


def test_production_accepts_strong_config() -> None:
    assert _prod().app_env == "production"


@pytest.mark.parametrize("field", ["assistant_token_secret", "ai_service_secret", "preview_secret"])
@pytest.mark.parametrize(
    "bad", ["short", "change-me-" + "x" * 40, "x" * 20 + "ChangeMe" + "x" * 20]
)
def test_production_rejects_weak_secrets(field: str, bad: str) -> None:
    with pytest.raises(ValidationError, match=field.upper()):
        _prod(**{field: bad})


@pytest.mark.parametrize("field", ["assistant_token_secret", "ai_service_secret"])
def test_production_rejects_empty_required_secrets(field: str) -> None:
    with pytest.raises(ValidationError, match=field.upper()):
        _prod(**{field: ""})


@pytest.mark.parametrize("password", ["app", "postgres", "change-me-app", "change-me-migrator"])
@pytest.mark.parametrize("field", ["database_url", "migration_database_url"])
def test_production_rejects_placeholder_db_passwords(field: str, password: str) -> None:
    with pytest.raises(ValidationError, match=field.upper()):
        _prod(**{field: f"postgresql+asyncpg://u:{password}@db/pplus"})


def test_production_rejects_db_url_without_password() -> None:
    with pytest.raises(ValidationError, match="DATABASE_URL"):
        _prod(database_url="postgresql+asyncpg://u@db/pplus")


@pytest.mark.parametrize(
    "origin",
    [
        "*",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://localhost",
        "http://[::1]:3000",
    ],
)
def test_production_rejects_wildcard_and_local_cors(origin: str) -> None:
    with pytest.raises(ValidationError, match="CORS_ORIGINS"):
        _prod(cors_origins=["https://app.example.com", origin])


def test_development_and_test_ignore_the_production_guards() -> None:
    for env in ("development", "test"):
        s = Settings(
            _env_file=None,
            app_env=env,
            database_url="postgresql://u:app@h/d",
            migration_database_url="postgresql://m:postgres@h/d",
            assistant_token_secret="change-me",
            preview_secret="x",
            cors_origins=["*", "http://localhost:3000"],
        )
        assert s.app_env == env
