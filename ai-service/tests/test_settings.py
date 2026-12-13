from __future__ import annotations

import pytest
from pydantic import SecretStr, ValidationError

from app.settings import Settings


def make(**kw: object) -> Settings:
    return Settings.model_validate(
        {"preview_secret": SecretStr("p"), "ai_service_secret": SecretStr("s"), **kw}
    )


def test_defaults() -> None:
    s = make()
    assert s.ai_mode == "test"
    assert s.chat_model == "pplus-qwen3-14b"
    assert s.chat_think is False
    assert s.turn_timeout_seconds == 90
    assert s.max_tool_calls == 12
    assert s.max_write_proposals == 5
    assert s.chat_temperature == 0.3
    assert s.prompt_version == "assistant.v2"
    assert s.ai_service_secret.get_secret_value() == "s"


def test_non_ollama_provider_rejected() -> None:
    with pytest.raises(ValidationError) as ei:
        make(provider="openai")
    assert "masking of personal data is required before a non-local provider" in str(ei.value)


def test_secrets_read_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_SERVICE_SECRET", "abc")
    monkeypatch.setenv("PREVIEW_SECRET", "def")
    s = Settings(_env_file=None)
    assert s.ai_service_secret.get_secret_value() == "abc"
    assert s.preview_secret.get_secret_value() == "def"
