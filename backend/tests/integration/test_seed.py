from __future__ import annotations

from collections.abc import Callable
from datetime import time
from pathlib import Path
from uuid import UUID

import pytest
import yaml
from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.identity.models import User
from app.modules.tenant.capabilities import Profile
from app.modules.tenant.models import Tenant
from app.modules.tenant.rules import Rules
from app.modules.tenant.schemas import TenantSeed
from app.modules.tenant.service import TenantService
from app.platform.db import UnitOfWork
from app.platform.errors import AppError, NotFound
from app.platform.ids import uuid7
from app.platform.messages import DEFAULT_TERMINOLOGY
from app.seed.__main__ import main
from app.seed.loader import DATA_DIR, load
from tests.conftest import PgUrls, write_tenant_seed

UowFactory = Callable[[UUID | None], UnitOfWork]


async def _tenant_id(app_engine: AsyncEngine, slug: str) -> UUID | None:
    async with app_engine.connect() as c:
        found = (await c.execute(text("SELECT tenant_id_by_slug(:s)"), {"s": slug})).scalar_one()
    assert found is None or isinstance(found, UUID)
    return found


async def _counts(uow_factory: UowFactory, tenant_id: UUID) -> tuple[int, int]:
    async with uow_factory(tenant_id) as uow:
        tenants = await uow.session.scalar(select(func.count()).select_from(Tenant))
        users = await uow.session.scalar(select(func.count()).select_from(User))
    return int(tenants or 0), int(users or 0)


async def test_seed_is_idempotent(
    migrated_db: PgUrls, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await load(migrated_db.app_url, DATA_DIR)
    first = await _tenant_id(app_engine, "pplus")
    await load(migrated_db.app_url, DATA_DIR)
    assert first is not None
    assert await _tenant_id(app_engine, "pplus") == first
    assert await _counts(uow_factory, first) == (1, 1)


async def test_seeded_tenant_has_spec_defaults(
    app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    tid = await _tenant_id(app_engine, "pplus")  # seeded by clean_db, through the loader
    assert tid is not None
    async with uow_factory(tid) as uow:
        tenant = await uow.session.get(Tenant, tid)
        user = await uow.session.scalar(select(User))
    assert tenant is not None
    assert user is not None
    assert tenant.profile == Profile.business
    assert tenant.capabilities_on == []
    assert tenant.capabilities_off == []
    assert tenant.rules == Rules()
    assert tenant.business_hours.timezone == "Asia/Jerusalem"
    assert sorted(tenant.business_hours.week) == ["mon", "sun", "thu", "tue", "wed"]
    assert tenant.business_hours.week["sun"][0].start == time(8, 0)
    assert tenant.business_hours.week["sun"][0].end == time(17, 0)
    assert tenant.terminology == DEFAULT_TERMINOLOGY
    assert (user.email, user.display_name, user.role) == ("admin@pplus.local", "Admin", "owner")


async def test_reseed_updates_by_natural_key(
    migrated_db: PgUrls, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    tid = await _tenant_id(app_engine, "pplus")
    assert tid is not None
    async with uow_factory(tid) as uow:
        tenant = await uow.session.get(Tenant, tid)
        user = await uow.session.scalar(select(User))
        assert tenant is not None
        assert user is not None
        tenant.name_en = "Changed"
        tenant.rules = Rules(vat_rate=17)
        user.display_name = "Someone else"
        user.role = "admin"

    report = await load(migrated_db.app_url, DATA_DIR)

    assert report.tenant_id == tid
    async with uow_factory(tid) as uow:
        tenant = await uow.session.get(Tenant, tid)
        user = await uow.session.scalar(select(User))
    assert tenant is not None
    assert user is not None
    assert tenant.name_en == "Pplus"
    assert tenant.rules == Rules()
    assert (user.display_name, user.role) == ("Admin", "owner")
    assert await _counts(uow_factory, tid) == (1, 1)


async def test_loader_creates_a_new_tenant_as_app_role(
    migrated_db: PgUrls, app_engine: AsyncEngine, uow_factory: UowFactory, tmp_path: Path
) -> None:
    data_dir = write_tenant_seed(tmp_path, slug="other", email="admin@other.local")
    assert await _tenant_id(app_engine, "other") is None

    report = await load(migrated_db.app_url, data_dir)

    tid = await _tenant_id(app_engine, "other")
    assert tid is not None
    assert report.tenant_id == tid
    assert report.tenant_slug == "other"
    assert report.counts == {
        "tenant": 1,
        "users": 1,
        "locations": 4,
        "uoms": 0,
        "categories": 0,
        "items": 0,
        "customers": 0,
        "suppliers": 0,
        "vehicles": 0,
        "opening": 0,
    }
    assert "other" in report.summary()
    assert await _counts(uow_factory, tid) == (1, 1)


async def test_only_empty_set_touches_nothing(
    migrated_db: PgUrls, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    data_dir = write_tenant_seed(tmp_path, slug="ghost", email="admin@ghost.local")
    with pytest.raises(LookupError, match="ghost"):
        await load(migrated_db.app_url, data_dir, only=set())
    assert await _tenant_id(app_engine, "ghost") is None


async def test_only_rejects_unknown_section(migrated_db: PgUrls) -> None:
    with pytest.raises(ValueError, match="teleport"):
        await load(migrated_db.app_url, DATA_DIR, only={"tenant", "teleport"})


async def test_seed_file_is_validated(migrated_db: PgUrls, tmp_path: Path) -> None:
    raw = yaml.safe_load((DATA_DIR / "tenant.yaml").read_text(encoding="utf-8"))
    raw["tenant"]["rules"] = {"vat_rate": "18", "surprise": True}
    (tmp_path / "tenant.yaml").write_text(yaml.safe_dump(raw), encoding="utf-8")
    with pytest.raises(ValidationError, match="surprise"):
        await load(migrated_db.app_url, tmp_path)


async def test_seed_rejects_unmet_capability_dependency(
    migrated_db: PgUrls, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    raw = yaml.safe_load((DATA_DIR / "tenant.yaml").read_text(encoding="utf-8"))
    raw["tenant"]["slug"] = "broken"
    raw["tenant"]["capabilities_on"] = ["lots"]
    (tmp_path / "tenant.yaml").write_text(yaml.safe_dump(raw), encoding="utf-8")
    with pytest.raises(AppError) as exc:
        await load(migrated_db.app_url, tmp_path)
    assert exc.value.code == "capability.dependency_missing"
    assert exc.value.extra["missing"] == "locations"
    assert await _tenant_id(app_engine, "broken") is None


def test_seed_command_uses_database_url(
    migrated_db: PgUrls, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("DATABASE_URL", migrated_db.app_url)
    monkeypatch.setenv("MIGRATION_DATABASE_URL", migrated_db.migrator_url)
    assert main([]) == 0
    assert "pplus" in capsys.readouterr().out


def test_tenant_seed_terminology_defaults_and_overrides() -> None:
    base = {"slug": "x", "name_he": "x", "profile": "basic"}
    assert TenantSeed.model_validate(base).terminology == DEFAULT_TERMINOLOGY
    custom = TenantSeed.model_validate({**base, "terminology": {"item": "Widget"}})
    assert custom.terminology == {**DEFAULT_TERMINOLOGY, "item": "Widget"}


async def test_tenant_service_needs_a_bound_existing_tenant(uow_factory: UowFactory) -> None:
    async with uow_factory(None) as uow:
        with pytest.raises(RuntimeError, match="bound to a tenant"):
            await TenantService.context(uow)
    async with uow_factory(uuid7()) as uow:
        with pytest.raises(NotFound):
            await TenantService.context(uow)
