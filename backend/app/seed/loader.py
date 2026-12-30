"""Idempotent seed loader (spec §10): YAML → Pydantic → services, as pplus_app.

Never runs as the migrator: the tenant is looked up with `tenant_id_by_slug`; a new
tenant gets its uuid7 *before* the insert and the UoW is bound to it, so the `tenant`
RLS policy's WITH CHECK admits the row.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path
from uuid import UUID

import yaml
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

import app.modules.registry as _model_registry  # noqa: F401  # registers every model
from app.modules.catalog.schemas import (
    CategoryIn,
    ItemFilters,
    ItemIn,
    ItemPageParams,
    ItemSpec,
    Slug,
    UomCode,
    UomIn,
)
from app.modules.catalog.service import CategoryService, ItemService, UomService
from app.modules.catalog.units import UnitNodeIn
from app.modules.documents.models import Document
from app.modules.documents.schemas import AdjustmentIn, AdjustmentLineIn, ReasonCode, VersionIn
from app.modules.documents.service import DocumentService
from app.modules.fleet.schemas import VehicleFilters, VehicleIn
from app.modules.fleet.service import VehicleService
from app.modules.identity.passwords import hash_password
from app.modules.identity.schemas import Actor, UserSeed
from app.modules.identity.service import IdentityService
from app.modules.ledger.service import LocationService
from app.modules.partners.schemas import CustomerFilters, CustomerIn, SupplierFilters, SupplierIn
from app.modules.partners.service import CustomerService, SupplierService
from app.modules.tenant.schemas import TenantSeed
from app.modules.tenant.service import TenantService
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from app.platform.pagination import PageParams
from app.platform.types import QtyNonNeg, QtySigned

DATA_DIR = Path(__file__).resolve().parent / "data"
TENANT_FILE = "tenant.yaml"
PARTNERS_FILE = "partners.yaml"
ITEMS_FILE = "items.yaml"
FLEET_FILE = "fleet.yaml"

SECTIONS: frozenset[str] = frozenset(
    {"tenant", "uoms", "categories", "items", "partners", "fleet", "opening"}
)
# The opening adjustment's `document.source`; its presence marks the opening as done (D21).
SEED_SOURCE = "seed"
# Password of every seeded user, set only by `python -m app.seed` outside production (and only
# for a user that has none), so a fresh dev database can be logged into. Documented in the README.
DEV_SEED_PASSWORD = "pplus-dev-password"  # noqa: S105


class TenantFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenant: TenantSeed
    users: list[UserSeed] = Field(default_factory=list)


class PartnersFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    customers: list[CustomerIn] = Field(default_factory=list)
    suppliers: list[SupplierIn] = Field(default_factory=list)


class FleetFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    vehicles: list[VehicleIn] = Field(default_factory=list)


class UomSeed(UomIn):
    """A `uoms` entry: the API input model as is."""


class CategorySeed(CategoryIn):
    """A `categories` entry: the API input model as is."""


class ItemSeed(BaseModel):
    """An `items` entry: `ItemIn` with `category_slug` for `category_id`, plus `published`."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    sku: str
    name_he: str
    name_en: str | None = None
    category_slug: Slug
    base_uom_code: UomCode
    display_uom_code: UomCode
    barcode: str | None = None
    spec: ItemSpec = Field(default_factory=ItemSpec)
    reorder_point: QtyNonNeg
    safety_stock: QtyNonNeg = Decimal(0)
    lead_time_days: int = 0
    units: list[UnitNodeIn] | None = None
    published: bool = False

    def to_item_in(self, category_id: UUID) -> ItemIn:
        data = self.model_dump(exclude={"category_slug", "published"})
        return ItemIn.model_validate({**data, "category_id": category_id})


class OpeningLineSeed(BaseModel):
    """An `opening.lines` entry: signed `qty` of item `sku` in `uom` (usually its display unit)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    sku: str
    qty: QtySigned
    uom: UomCode


class OpeningSeed(BaseModel):
    """The `opening` section: one opening-balance adjustment, posted once (spec §10, D21)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    reason_code: ReasonCode
    notes: str | None = None
    lines: list[OpeningLineSeed] = Field(min_length=1)


class ItemsFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    uoms: list[UomSeed] = Field(default_factory=list)
    categories: list[CategorySeed] = Field(default_factory=list)
    items: list[ItemSeed] = Field(default_factory=list)
    opening: OpeningSeed | None = None


@dataclass
class SeedReport:
    tenant_slug: str
    tenant_id: UUID
    counts: dict[str, int] = field(default_factory=dict)

    def summary(self) -> str:
        parts = ", ".join(f"{name}={n}" for name, n in sorted(self.counts.items()))
        return f"seeded tenant {self.tenant_slug} ({self.tenant_id}): {parts or 'nothing'}"


def read_tenant_file(data_dir: Path) -> TenantFile:
    raw = yaml.safe_load((data_dir / TENANT_FILE).read_text(encoding="utf-8"))
    return TenantFile.model_validate(raw)


def read_partners_file(data_dir: Path) -> PartnersFile:
    """The partners file; a data dir without one (the tenant-only test seeds) has no partners."""
    path = data_dir / PARTNERS_FILE
    if not path.exists():
        return PartnersFile()
    return PartnersFile.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


def read_fleet_file(data_dir: Path) -> FleetFile:
    """The vehicles file; a data dir without one has no fleet."""
    path = data_dir / FLEET_FILE
    if not path.exists():
        return FleetFile()
    return FleetFile.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


def read_items_file(data_dir: Path) -> ItemsFile:
    """The catalog file; a data dir without one has no catalog."""
    path = data_dir / ITEMS_FILE
    if not path.exists():
        return ItemsFile()
    return ItemsFile.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


async def _seed_uoms(uow: UnitOfWork, actor: Actor, uoms: list[UomSeed]) -> None:
    """Create the uoms whose code is missing (natural key: code)."""
    have = {u.code for u in (await UomService.list(uow)).items}
    for uom in uoms:
        if uom.code not in have:
            await UomService.create(uow, actor, uom)


async def _seed_categories(uow: UnitOfWork, actor: Actor, cats: list[CategorySeed]) -> None:
    """Create the categories whose slug is missing (natural key: slug)."""
    have = {c.slug for c in (await CategoryService.list(uow)).items}
    for cat in cats:
        if cat.slug not in have:
            await CategoryService.create(uow, actor, cat)


async def _seed_items(uow: UnitOfWork, actor: Actor, items: list[ItemSeed]) -> None:
    """Create (and publish) the items whose sku is missing (natural key: sku)."""
    categories = {c.slug: c.id for c in (await CategoryService.list(uow)).items}
    for seed in items:
        if seed.category_slug not in categories:
            msg = f"item {seed.sku!r}: unknown category {seed.category_slug!r}; seed 'categories'"
            raise LookupError(msg)
        found, _ = await ItemService.list(uow, ItemFilters(q=seed.sku), ItemPageParams(limit=200))
        if any(i.sku == seed.sku for i in found.items):
            continue
        data = seed.to_item_in(categories[seed.category_slug])
        created = await ItemService.create(uow, actor, data)
        if seed.published:
            await ItemService.publish(uow, actor, created.id)


async def _item_id_by_sku(uow: UnitOfWork, sku: str) -> UUID | None:
    found, _ = await ItemService.list(uow, ItemFilters(q=sku), ItemPageParams(limit=200))
    return next((i.id for i in found.items if i.sku == sku), None)


async def _seed_opening(uow: UnitOfWork, actor: Actor, opening: OpeningSeed | None) -> int:
    """Create and post the opening-balance adjustment unless a `source='seed'` document
    exists (D21); goes through DocumentService/LedgerService like an API post. Returns the
    number of documents posted now (0 or 1)."""
    if opening is None:
        return 0
    done = await uow.session.scalar(
        select(Document.id).where(Document.source == SEED_SOURCE).limit(1)
    )
    if done is not None:
        return 0
    lines: list[AdjustmentLineIn] = []
    for line in opening.lines:
        item_id = await _item_id_by_sku(uow, line.sku)
        if item_id is None:
            msg = f"opening line {line.sku!r}: unknown item; seed 'items' first"
            raise LookupError(msg)
        lines.append(AdjustmentLineIn(item_id=item_id, qty=line.qty, uom_code=line.uom))
    data = AdjustmentIn(reason_code=opening.reason_code, notes=opening.notes, lines=lines)
    draft = await DocumentService.create(uow, actor, "adjustment", data)
    # DocumentService.create always writes source='manual' (the API's only source); the
    # seed marks its draft before posting, in the same transaction.
    row = await uow.session.get(Document, draft.id)
    if row is None:  # pragma: no cover - created a statement ago in this transaction
        raise LookupError(str(draft.id))
    row.source = SEED_SOURCE
    await uow.session.flush()
    ctx = await TenantService.context(uow)
    await DocumentService.post(uow, ctx, actor, draft.id, VersionIn(version=draft.version))
    return 1


async def _seed_partners(uow: UnitOfWork, actor: Actor, partners: PartnersFile) -> tuple[int, int]:
    """Create the customers / suppliers whose name is missing; returns the file's counts."""
    page = PageParams(limit=200)
    customers = {c.name for c in (await CustomerService.list(uow, CustomerFilters(), page)).items}
    for customer in partners.customers:
        if customer.name not in customers:
            await CustomerService.create(uow, actor, customer)
    suppliers = {s.name for s in (await SupplierService.list(uow, SupplierFilters(), page)).items}
    for supplier in partners.suppliers:
        if supplier.name not in suppliers:
            await SupplierService.create(uow, actor, supplier)
    return len(partners.customers), len(partners.suppliers)


async def _seed_fleet(uow: UnitOfWork, actor: Actor, fleet: FleetFile) -> int:
    """Create the vehicles whose plate is missing (natural key: plate); returns the count."""
    page = PageParams(limit=200)
    plates = {v.plate for v in (await VehicleService.list(uow, VehicleFilters(), page)).items}
    for vehicle in fleet.vehicles:
        if vehicle.plate not in plates:
            await VehicleService.create(uow, actor, vehicle)
    return len(fleet.vehicles)


async def _seed_actor(uow: UnitOfWork, spec: TenantFile, section: str) -> Actor:
    """The tenant file's first user, as the actor of the catalog and partner sections."""
    if not spec.users:
        msg = f"the {section!r} section needs a user in tenant.yaml to act as"
        raise LookupError(msg)
    principal = await IdentityService.principal_for(uow, spec.users[0].email)
    if principal is None:
        msg = f"user {spec.users[0].email!r} does not exist; seed the 'tenant' section"
        raise LookupError(msg)
    return Actor(principal=principal, request_id=None)


def _sections(only: set[str] | None) -> frozenset[str]:
    if only is None:
        return SECTIONS
    unknown = sorted(set(only) - SECTIONS)
    if unknown:
        msg = f"unknown seed section(s): {', '.join(unknown)}; known: {', '.join(sorted(SECTIONS))}"
        raise ValueError(msg)
    return frozenset(only)


async def load(
    engine_url: str,
    data_dir: Path,
    *,
    only: set[str] | None = None,
    user_password: str | None = None,
) -> SeedReport:
    """Seed from `data_dir` through a short-lived engine on `engine_url` (pplus_app)."""
    engine = create_async_engine(engine_url, poolclass=NullPool, hide_parameters=True)
    try:
        return await load_with_engine(engine, data_dir, only=only, user_password=user_password)
    finally:
        await engine.dispose()


async def load_with_engine(
    engine: AsyncEngine,
    data_dir: Path,
    *,
    only: set[str] | None = None,
    user_password: str | None = None,
) -> SeedReport:
    """`load` on an existing engine (the test suite reuses its pplus_app engine).

    `user_password` (hashed once, Argon2id) becomes the password of seeded users without one.
    """
    password_hash = hash_password(user_password) if user_password else None
    sections = _sections(only)
    spec = read_tenant_file(data_dir)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async with UnitOfWork(sessions, None) as uow:
        tenant_id = await TenantService.id_by_slug(uow, spec.tenant.slug)
    if tenant_id is None:
        if "tenant" not in sections:
            msg = f"tenant {spec.tenant.slug!r} does not exist; seed the 'tenant' section first"
            raise LookupError(msg)
        tenant_id = uuid7()

    report = SeedReport(tenant_slug=spec.tenant.slug, tenant_id=tenant_id)
    async with UnitOfWork(sessions, tenant_id) as uow:
        if "tenant" in sections:
            await TenantService.ensure(uow, spec.tenant)
            for user in spec.users:
                await IdentityService.ensure_user(
                    uow,
                    tenant_id,
                    user.email,
                    user.display_name,
                    user.role,
                    password_hash=password_hash,
                )
            report.counts["tenant"] = 1
            report.counts["users"] = len(spec.users)
            report.counts["locations"] = len((await LocationService.list(uow)).items)
        catalog = {"uoms", "categories", "items", "partners", "fleet", "opening"} & sections
        if catalog:
            actor = await _seed_actor(uow, spec, "/".join(sorted(catalog)))
            items_file = read_items_file(data_dir)
            if "uoms" in sections:
                await _seed_uoms(uow, actor, items_file.uoms)
                report.counts["uoms"] = len(items_file.uoms)
            if "categories" in sections:
                await _seed_categories(uow, actor, items_file.categories)
                report.counts["categories"] = len(items_file.categories)
            if "items" in sections:
                await _seed_items(uow, actor, items_file.items)
                report.counts["items"] = len(items_file.items)
            if "partners" in sections:
                n_customers, n_suppliers = await _seed_partners(
                    uow, actor, read_partners_file(data_dir)
                )
                report.counts["customers"] = n_customers
                report.counts["suppliers"] = n_suppliers
            if "fleet" in sections:
                report.counts["vehicles"] = await _seed_fleet(uow, actor, read_fleet_file(data_dir))
            if "opening" in sections:
                report.counts["opening"] = await _seed_opening(uow, actor, items_file.opening)
    return report
