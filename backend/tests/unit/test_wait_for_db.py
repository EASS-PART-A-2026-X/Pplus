from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "wait_for_db.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("wait_for_db", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["wait_for_db"] = module
    spec.loader.exec_module(module)
    return module


wait_for_db = _load()


def test_unreachable_database_fails_after_timeout(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("RUN_MIGRATIONS", "false")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://u:secret@127.0.0.1:1/x")
    assert wait_for_db.main(["--timeout", "2"]) == 1
    out = capsys.readouterr().out
    assert "database not reachable after 2s" in out
    assert "127.0.0.1:1" in out
    assert "secret" not in out


def test_missing_url_fails_fast(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("MIGRATION_DATABASE_URL", raising=False)
    assert wait_for_db.main(["--timeout", "1"]) == 1
    assert "no database URL configured" in capsys.readouterr().out


def test_migration_url_selected_when_migrating(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RUN_MIGRATIONS", "true")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://app@h1/x")
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql+asyncpg://mig@h2/x")
    assert wait_for_db._select_url().startswith("postgresql+asyncpg://mig@")
    monkeypatch.setenv("RUN_MIGRATIONS", "false")
    assert wait_for_db._select_url().startswith("postgresql+asyncpg://app@")
