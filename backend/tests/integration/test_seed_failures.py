"""Seed-loader refusals: each bad data file must stop the seed with a named error.

The tests copy the bundled seed data to a temporary directory, break one thing, and load
through the suite's pplus_app engine. The bundled files are never modified.
"""

from __future__ import annotations

import runpy
import shutil
import sys
import warnings
from pathlib import Path
from typing import Any

import pytest
import yaml
from sqlalchemy.ext.asyncio import AsyncEngine

from app.seed.loader import DATA_DIR, load, load_with_engine
from tests.conftest import PgUrls


def _copy_data(tmp_path: Path) -> Path:
    target = tmp_path / "data"
    shutil.copytree(DATA_DIR, target)
    return target


def _edit(data: Path, filename: str, change: Any) -> None:
    path = data / filename
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    change(doc)
    path.write_text(yaml.safe_dump(doc, allow_unicode=True), encoding="utf-8")


async def test_items_section_rejects_an_unknown_category(
    migrated_db: PgUrls, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    await load(migrated_db.app_url, DATA_DIR)  # tenant, categories and users exist
    data = _copy_data(tmp_path)

    def point_at_missing_category(doc: Any) -> None:
        doc["items"][0]["category_slug"] = "no-such-category"

    _edit(data, "items.yaml", point_at_missing_category)
    with pytest.raises(LookupError, match="unknown category"):
        await load_with_engine(app_engine, data, only={"items"})


async def test_partners_section_needs_a_user_to_act_as(
    migrated_db: PgUrls, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    await load(migrated_db.app_url, DATA_DIR)
    data = _copy_data(tmp_path)
    _edit(data, "tenant.yaml", lambda doc: doc.__setitem__("users", []))
    with pytest.raises(LookupError, match="needs a user"):
        await load_with_engine(app_engine, data, only={"partners"})


async def test_partners_section_rejects_a_user_that_is_not_seeded(
    migrated_db: PgUrls, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    await load(migrated_db.app_url, DATA_DIR)
    data = _copy_data(tmp_path)

    def ghost_user(doc: Any) -> None:
        doc["users"][0]["email"] = "ghost@pplus.local"

    _edit(data, "tenant.yaml", ghost_user)
    with pytest.raises(LookupError, match="does not exist"):
        await load_with_engine(app_engine, data, only={"partners"})


async def test_sections_without_the_tenant_need_the_tenant_first(
    app_engine: AsyncEngine, tmp_path: Path
) -> None:
    data = _copy_data(tmp_path)
    _edit(data, "tenant.yaml", lambda doc: doc["tenant"].__setitem__("slug", "absent-tenant"))
    with pytest.raises(LookupError, match="seed the 'tenant' section first"):
        await load_with_engine(app_engine, data, only={"items"})


def test_seed_module_runs_as_a_script(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class _Report:
        def summary(self) -> str:
            return "seeded by script"

    async def fake_load(
        _url: str, _data: Path, *, only: set[str] | None = None, user_password: str | None = None
    ) -> _Report:
        return _Report()

    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://pplus_app:x@localhost:5432/pplus")
    monkeypatch.setenv(
        "MIGRATION_DATABASE_URL", "postgresql+asyncpg://pplus_migrator:x@localhost:5432/pplus"
    )
    monkeypatch.setattr(sys, "argv", ["python -m app.seed"])
    monkeypatch.setattr("app.seed.loader.load", fake_load)
    with (
        warnings.catch_warnings(),
        pytest.raises(SystemExit) as exit_info,
    ):
        # runpy warns because the package already imported the module (test_seed does).
        warnings.filterwarnings(
            "ignore", message=".*found in sys.modules.*", category=RuntimeWarning
        )
        runpy.run_module("app.seed.__main__", run_name="__main__")
    assert exit_info.value.code == 0
    assert "seeded by script" in capsys.readouterr().out
