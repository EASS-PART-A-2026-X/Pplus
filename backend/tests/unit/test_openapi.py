"""Spec test 18: the OpenAPI document is served under /api/v1 and matches the snapshot."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import httpx
import pytest

_SPEC = importlib.util.spec_from_file_location(
    "openapi_snapshot", Path(__file__).resolve().parents[2] / "scripts" / "openapi_snapshot.py"
)
assert _SPEC is not None
assert _SPEC.loader is not None
openapi_snapshot = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(openapi_snapshot)


def test_openapi_snapshot_matches_committed() -> None:
    assert openapi_snapshot.main(["--check"]) == 0


def test_snapshot_is_canonical() -> None:
    text = openapi_snapshot.SNAPSHOT.read_text(encoding="utf-8")
    assert text == openapi_snapshot.generate()
    assert "\r" not in text
    assert text.endswith("}\n")
    assert '"version": "snapshot"' in text


async def test_openapi_served_under_api_v1(client_nodb: httpx.AsyncClient) -> None:
    assert (await client_nodb.get("/api/v1/openapi.json")).json()["openapi"].startswith("3.1")
    assert (await client_nodb.get("/api/v1/docs")).status_code == 200
    assert (await client_nodb.get("/openapi.json")).status_code == 404


def test_check_reports_drift_and_write_fixes_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stale = tmp_path / "openapi.snapshot.json"
    stale.write_text("{}\n", encoding="utf-8")
    monkeypatch.setattr(openapi_snapshot, "SNAPSHOT", stale)
    assert openapi_snapshot.main(["--check"]) == 1
    captured = capsys.readouterr()
    assert "(generated)" in captured.out
    assert "out of date" in captured.err
    assert openapi_snapshot.main([]) == 0
    assert openapi_snapshot.main(["--check"]) == 0
