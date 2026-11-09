from __future__ import annotations

from dataclasses import replace
from decimal import Decimal
from typing import Any
from uuid import UUID

from app.modules.documents.types import PostableDoc
from app.modules.ledger.types import LocationIndex, MovePlan
from app.modules.tenant.capabilities import PROFILES, Profile
from app.modules.tenant.context import TenantContext
from app.modules.tenant.rules import Rules


def _id(n: int) -> UUID:
    return UUID(int=n)


A, B, C = _id(0xA1), _id(0xB2), _id(0xC3)
T = _id(0x7E)
DOC, REV = _id(0xD0), _id(0xD1)
L1, L2, L1R, L2R = _id(0x11), _id(0x12), _id(0x21), _id(0x22)
M1, M2 = _id(0x31), _id(0x32)
SUP, CUS, ADJ, MAIN = _id(0x51), _id(0x52), _id(0x53), _id(0x54)

LOC = LocationIndex(
    default_internal=MAIN,
    supplier=SUP,
    customer=CUS,
    adjustment=ADJ,
    kind_of={MAIN: "internal", SUP: "supplier", CUS: "customer", ADJ: "adjustment"},
)


def ctx_with(**rules: Any) -> TenantContext:  # rule overrides of any type
    return TenantContext(
        tenant_id=T,
        profile=Profile.basic,
        capabilities=PROFILES[Profile.basic],
        rules=Rules(**rules),
        terminology={},
    )


CTX = ctx_with()


def pdoc(**over: Any) -> PostableDoc:  # field overrides of any type
    base = PostableDoc(
        id=DOC,
        kind="receipt",
        status="draft",
        version=1,
        line_count=1,
        inactive_item_ids=(),
        source="manual",
    )
    return replace(base, **over)


def mp(*, item: UUID, frm: UUID, to: UUID, q: str, lot: UUID | None = None) -> MovePlan:
    return MovePlan(
        line_id=L1,
        item_id=item,
        qty_base=Decimal(q),
        qty_display=Decimal(q),
        uom_code="unit",
        uom_factor_snapshot=Decimal("1"),
        location_from_id=frm,
        location_to_id=to,
        reason_code=None,
        lot_id=lot,
    )
