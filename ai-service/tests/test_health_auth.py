from __future__ import annotations

from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.main import create_app
from app.settings import Settings


def client(secret: str = "s3cret") -> TestClient:
    settings = Settings.model_validate(
        {"preview_secret": SecretStr("p"), "ai_service_secret": SecretStr(secret)}
    )
    return TestClient(create_app(settings))


@pytest.fixture
def c() -> Iterator[TestClient]:
    with client() as tc:
        yield tc


CHAT = {"history": [], "message": "hi", "token": "t"}
RESUME = {
    "history": [],
    "token": "t",
    "decisions": [
        {
            "tool_call_id": "c1",
            "approved": True,
            "conversation_id": str(uuid4()),
            "bound_versions": {"a": 1},
        }
    ],
}


def test_health_without_secret(c: TestClient) -> None:
    r = c.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "mode": "test", "model": "qwen3:8b"}


@pytest.mark.parametrize(("path", "body"), [("/v1/chat", CHAT), ("/v1/chat/resume", RESUME)])
def test_secret_required(c: TestClient, path: str, body: dict[str, object]) -> None:
    assert c.post(path, json=body).status_code == 401
    assert c.post(path, json=body, headers={"X-Service-Secret": "nope"}).status_code == 401


@pytest.mark.parametrize(("path", "body"), [("/v1/chat", CHAT), ("/v1/chat/resume", RESUME)])
def test_good_secret_passes_auth(c: TestClient, path: str, body: dict[str, object]) -> None:
    r = c.post(path, json=body, headers={"X-Service-Secret": "s3cret"})
    assert r.status_code == 501


def test_bad_body_with_good_secret_is_422(c: TestClient) -> None:
    r = c.post("/v1/chat", json={"nope": 1}, headers={"X-Service-Secret": "s3cret"})
    assert r.status_code == 422


def test_empty_secret_rejects_everything() -> None:
    with client("") as tc:
        assert tc.post("/v1/chat", json=CHAT, headers={"X-Service-Secret": ""}).status_code == 401
        assert tc.post("/v1/chat", json=CHAT).status_code == 401
