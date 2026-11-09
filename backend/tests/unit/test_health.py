from __future__ import annotations

from importlib import metadata

import httpx
import pytest

from app.platform.version import app_version


async def test_health_ok_without_db(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.get("/api/v1/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "version": app_version()}


async def test_healthz_is_alias(client_nodb: httpx.AsyncClient) -> None:
    assert (await client_nodb.get("/api/v1/healthz")).json()["status"] == "ok"


def test_app_version_prefers_git_sha(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GIT_SHA", "abc1234")
    assert app_version() == "abc1234"


def test_app_version_default_is_package_version(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GIT_SHA", raising=False)
    assert app_version() == "0.1.0"


def test_app_version_falls_back_when_metadata_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    def _missing(_name: str) -> str:
        raise metadata.PackageNotFoundError

    monkeypatch.delenv("GIT_SHA", raising=False)
    monkeypatch.setattr(metadata, "version", _missing)
    assert app_version() == "0.1.0"
