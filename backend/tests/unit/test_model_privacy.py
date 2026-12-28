"""Privacy guard of the receipt scanner's Ollama URL (same rule as the ai-service's)."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.platform.privacy import is_local_host, is_local_url
from app.platform.settings import Settings


def make(**kw: object) -> Settings:
    base: dict[str, object] = {
        "database_url": "postgresql+asyncpg://u:p@h/d",
        "migration_database_url": "postgresql+asyncpg://u:p@h/d",
    }
    return Settings.model_validate({**base, **kw})


@pytest.mark.parametrize(
    "host",
    [
        "localhost",
        "127.0.0.1",
        "::1",
        "10.1.2.3",
        "192.168.1.5",
        "172.16.0.1",
        "fd00::1",
        "host.docker.internal",
        "ollama",
        "gpu.internal",
        "0x7f000001",
        "2130706433",
    ],
)
def test_local_hosts(host: str) -> None:
    assert is_local_host(host)


@pytest.mark.parametrize(
    "host",
    [
        "8.8.8.8",
        "134744072",
        "0x8080808",
        "8.8.2056",
        "2002:808:808::1",
        "64:ff9b::808:808",
        "::ffff:8.8.8.8",
        "100.101.102.103",
        "api.example.com",
        "123",
        "gpu.lan",
    ],
)
def test_remote_hosts(host: str) -> None:
    assert not is_local_host(host)


def test_urls() -> None:
    assert is_local_url("http://localhost:11434")
    assert not is_local_url("http://134744072:11434")
    assert not is_local_url("ftp://localhost")
    assert not is_local_url("not a url")


def test_remote_scan_url_is_refused_unless_allowed() -> None:
    with pytest.raises(ValidationError, match="ALLOW_REMOTE_MODEL"):
        make(scan_ollama_url="http://scan.example.com:11434")
    assert make(scan_ollama_url="http://scan.example.com:11434", allow_remote_model=True)


def test_ai_service_budget_must_sit_inside_the_backends() -> None:
    with pytest.raises(ValidationError, match="AI_TURN_BUDGET_SECONDS"):
        make(ai_service_timeout_seconds=84, ai_turn_budget_seconds=80)
    assert make(ai_service_timeout_seconds=85, ai_turn_budget_seconds=80)
