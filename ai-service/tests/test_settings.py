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
    assert s.turn_timeout_seconds == 80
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


def test_unknown_prompt_version_refuses_to_start() -> None:
    with pytest.raises(ValidationError, match="has no file"):
        make(prompt_version="assistant.v99")


def test_blank_prompt_version_means_the_default() -> None:
    assert make(prompt_version="  ").prompt_version == "assistant.v2"


@pytest.mark.parametrize("digest", ["abc", "zz" * 8])
def test_bad_model_digest_is_refused(digest: str) -> None:
    with pytest.raises(ValidationError, match="MODEL_DIGEST"):
        make(model_digest=digest)


def test_model_digest_is_normalised() -> None:
    assert make(model_digest="sha256:AB12CD34EF56").model_digest == "ab12cd34ef56"


def test_queue_wait_must_be_shorter_than_the_turn_budget() -> None:
    with pytest.raises(ValidationError, match="QUEUE_MAX_WAIT_SECONDS"):
        make(queue_max_wait_seconds=80)
    assert make(queue_max_wait_seconds=79).queue_max_wait_seconds == 79


def test_a_digest_pin_needs_the_probe_loop() -> None:
    with pytest.raises(ValidationError, match="ENDPOINT_PROBE_SECONDS"):
        make(model_digest="ab12cd34ef56", endpoint_probe_seconds=0)
