from __future__ import annotations

import pytest

from app import backend
from app.settings import Settings, get_settings


def test_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PREVIEW_SECRET", "s3cret")
    settings = Settings(_env_file=None)
    assert settings.backend_url == "http://api:8000"
    assert settings.port == 8200
    assert settings.preview_secret.get_secret_value() == "s3cret"
    assert "s3cret" not in repr(settings)


def test_shared_http_uses_backend_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PREVIEW_SECRET", "x")
    monkeypatch.setenv("BACKEND_URL", "http://backend.test:9")
    get_settings.cache_clear()
    backend._shared_http.cache_clear()
    try:
        assert str(backend._shared_http().base_url) == "http://backend.test:9"
    finally:
        get_settings.cache_clear()
        backend._shared_http.cache_clear()
