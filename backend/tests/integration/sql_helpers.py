"""Raw-SQL helpers for catalog/ledger schema tests (run through a tenant-bound UoW session)."""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import text

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7

_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


async def ensure_uom(uow: UnitOfWork, code: str) -> None:
    await uow.session.execute(
        text(
            f"INSERT INTO uom (id, tenant_id, code, name_he, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, :code, :code, now(), now())"
            f" ON CONFLICT (tenant_id, code) DO NOTHING"
        ),
        {"id": uuid7(), "code": code},
    )


async def ensure_category(uow: UnitOfWork, slug: str = "general") -> UUID:
    found = (
        await uow.session.execute(text("SELECT id FROM category WHERE slug = :s"), {"s": slug})
    ).scalar_one_or_none()
    if found is not None:
        return UUID(str(found))
    new_id = uuid7()
    await uow.session.execute(
        text(
            f"INSERT INTO category (id, tenant_id, slug, name_he, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, :slug, :slug, now(), now())"
        ),
        {"id": new_id, "slug": slug},
    )
    return new_id


async def insert_item_uom(
    uow: UnitOfWork,
    item_id: UUID,
    *,
    uom_code: str,
    parent: str | None,
    factor_to_base: Decimal,
    sort: int = 0,
) -> None:
    await ensure_uom(uow, uom_code)
    await uow.session.execute(
        text(
            f"INSERT INTO item_uom (id, tenant_id, item_id, uom_code, parent_uom_code,"
            f" factor_to_base, sort, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, :item, :code, :parent, :f, :sort, now(), now())"
        ),
        {
            "id": uuid7(),
            "item": item_id,
            "code": uom_code,
            "parent": parent,
            "f": factor_to_base,
            "sort": sort,
        },
    )


async def insert_min_item(
    uow: UnitOfWork,
    *,
    sku: str,
    name_he: str = "פריט",
    name_en: str | None = None,
    barcode: str | None = None,
    spec: dict[str, Any] | None = None,
) -> UUID:
    """Insert an item (category and `unit` uom created on first use) plus its base item_uom."""
    category_id = await ensure_category(uow)
    await ensure_uom(uow, "unit")
    item_id = uuid7()
    await uow.session.execute(
        text(
            f"INSERT INTO item (id, tenant_id, sku, name_he, name_en, category_id,"
            f" base_uom_code, display_uom_code, barcode, spec, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, :sku, :he, :en, :cat, 'unit', 'unit', :bc,"
            f" CAST(:spec AS jsonb), now(), now())"
        ),
        {
            "id": item_id,
            "sku": sku,
            "he": name_he,
            "en": name_en,
            "cat": category_id,
            "bc": barcode,
            "spec": json.dumps(spec or {}),
        },
    )
    await insert_item_uom(uow, item_id, uom_code="unit", parent=None, factor_to_base=Decimal(1))
    return item_id


async def insert_location(uow: UnitOfWork, *, kind: str = "internal") -> UUID:
    new_id = uuid7()
    await uow.session.execute(
        text(
            f"INSERT INTO location (id, tenant_id, kind, name, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, :kind, :kind, now(), now())"
        ),
        {"id": new_id, "kind": kind},
    )
    return new_id


async def ensure_reason(uow: UnitOfWork, code: str = "damage", *, sort: int = 1) -> str:
    await uow.session.execute(
        text(
            f"INSERT INTO adjustment_reason (tenant_id, code, name_he, sort, created_at,"
            f" updated_at) VALUES ({_TENANT}, :code, :code, :sort, now(), now())"
            f" ON CONFLICT (tenant_id, code) DO NOTHING"
        ),
        {"code": code, "sort": sort},
    )
    return code


async def insert_user(uow: UnitOfWork, email: str) -> UUID:
    new_id = uuid7()
    await uow.session.execute(
        text(
            f'INSERT INTO "user" (id, tenant_id, email, display_name, role, created_at,'
            f" updated_at) VALUES (:id, {_TENANT}, :email, 'u', 'admin', now(), now())"
        ),
        {"id": new_id, "email": email},
    )
    return new_id


async def insert_document(
    uow: UnitOfWork,
    *,
    kind: str = "adjustment",
    partner_kind: str = "none",
    status: str = "draft",
    number: int | None = None,
    partner_id: UUID | None = None,
    external_ref: str | None = None,
    reason_code: str | None = None,
    ref_document_id: UUID | None = None,
    reversed_by_document_id: UUID | None = None,
    source: str = "manual",
) -> UUID:
    new_id = uuid7()
    await uow.session.execute(
        text(
            f"INSERT INTO document (id, tenant_id, kind, number, status, partner_kind,"
            f" partner_id, external_ref, ref_document_id, occurred_at, source, reason_code,"
            f" reversed_by_document_id, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, CAST(:kind AS document_kind), :number,"
            f" CAST(:status AS document_status), :pk, :partner, :ext, :ref, now(), :source,"
            f" :reason, :rev, now(), now())"
        ),
        {
            "id": new_id,
            "kind": kind,
            "number": number,
            "status": status,
            "pk": partner_kind,
            "partner": partner_id,
            "ext": external_ref,
            "ref": ref_document_id,
            "source": source,
            "reason": reason_code,
            "rev": reversed_by_document_id,
        },
    )
    return new_id


async def insert_document_line(
    uow: UnitOfWork,
    *,
    document_id: UUID,
    item_id: UUID,
    line_no: int = 1,
    qty: Decimal = Decimal(1),
    uom_code: str = "unit",
    location_from_id: UUID | None = None,
    location_to_id: UUID | None = None,
) -> UUID:
    new_id = uuid7()
    await uow.session.execute(
        text(
            f"INSERT INTO document_line (id, tenant_id, document_id, line_no, item_id, qty,"
            f" uom_code, location_from_id, location_to_id, created_at, updated_at)"
            f" VALUES (:id, {_TENANT}, :doc, :no, :item, :qty, :uom, :lf, :lt, now(), now())"
        ),
        {
            "id": new_id,
            "doc": document_id,
            "no": line_no,
            "item": item_id,
            "qty": qty,
            "uom": uom_code,
            "lf": location_from_id,
            "lt": location_to_id,
        },
    )
    return new_id


async def insert_stock_move(
    uow: UnitOfWork,
    *,
    item_id: UUID,
    location_from_id: UUID,
    location_to_id: UUID,
    document_id: UUID,
    line_id: UUID,
    user_id: UUID,
    qty_base: Decimal = Decimal(1),
    uom_code: str = "unit",
    reason_code: str | None = None,
    reverses_move_id: UUID | None = None,
    idempotency_key: str | None = None,
) -> UUID:
    new_id = uuid7()
    await uow.session.execute(
        text(
            f"INSERT INTO stock_move (id, tenant_id, item_id, qty_base, uom_code,"
            f" uom_factor_snapshot, qty_display, location_from_id, location_to_id, reason_code,"
            f" document_id, line_id, user_id, occurred_at, idempotency_key, reverses_move_id,"
            f" created_at) VALUES (:id, {_TENANT}, :item, :qty, :uom, 1, :qty, :lf, :lt,"
            f" :reason, :doc, :line, :user, now(), :key, :rev, now())"
        ),
        {
            "id": new_id,
            "item": item_id,
            "qty": qty_base,
            "uom": uom_code,
            "lf": location_from_id,
            "lt": location_to_id,
            "reason": reason_code,
            "doc": document_id,
            "line": line_id,
            "user": user_id,
            "key": idempotency_key or str(new_id),
            "rev": reverses_move_id,
        },
    )
    return new_id
