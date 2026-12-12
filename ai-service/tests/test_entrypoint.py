from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


def test_create_app_from_env_like_the_entrypoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_SERVICE_SECRET", "abc")
    monkeypatch.setenv("PREVIEW_SECRET", "def")
    with TestClient(create_app()) as c:
        assert c.get("/health").status_code == 200
        assert c.post("/v1/chat", json={}).status_code == 401
