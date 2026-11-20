from __future__ import annotations

from app.modules.catalog.units import to_base
from app.modules.documents.types import PlanDocument, PlanLine
from app.modules.ledger.types import LocationIndex, MovePlan
from app.modules.tenant.context import TenantContext
from app.platform.errors import Unprocessable


def plan(
    doc: PlanDocument,
    ctx: TenantContext,  # noqa: ARG001 - part of the spec 7.2 signature; reserved for capability-dependent planning
    locations: LocationIndex,
) -> list[MovePlan]:
    """Pure translation of a document into stock moves (spec §7.2), in line order."""
    if doc.source == "reversal":
        return _plan_reversal(doc)
    return [_plan_line(doc, line, locations) for line in doc.lines]


def _plan_line(doc: PlanDocument, line: PlanLine, locations: LocationIndex) -> MovePlan:
    qty = line.qty
    if doc.kind == "receipt":
        frm, to = locations.supplier, line.location_to_id or locations.default_internal
    elif doc.kind == "shipment":
        frm, to = line.location_from_id or locations.default_internal, locations.customer
    elif doc.kind == "transfer":
        if line.location_from_id is None or line.location_to_id is None:
            msg = f"transfer line {line.id} has no from/to location"
            raise ValueError(msg)
        frm, to = line.location_from_id, line.location_to_id
    elif qty > 0:
        frm, to = locations.adjustment, locations.default_internal
    else:
        frm, to = locations.default_internal, locations.adjustment
    display = abs(qty)
    qty_base = to_base(display, line.factor_to_base)
    if qty_base == 0:
        raise Unprocessable("uom.factor_invalid", detail="base quantity rounds to zero")
    return MovePlan(
        line_id=line.id,
        item_id=line.item_id,
        qty_base=qty_base,
        qty_display=display,
        uom_code=line.uom_code,
        uom_factor_snapshot=line.factor_to_base,
        location_from_id=frm,
        location_to_id=to,
        reason_code=doc.reason_code,
    )


def _plan_reversal(doc: PlanDocument) -> list[MovePlan]:
    # Lines were copied 1:1 in the original's move order, so index i pairs them.
    return [
        MovePlan(
            line_id=line.id,
            item_id=orig.item_id,
            qty_base=orig.qty_base,
            qty_display=orig.qty_display,
            uom_code=orig.uom_code,
            uom_factor_snapshot=orig.uom_factor_snapshot,
            location_from_id=orig.location_to_id,
            location_to_id=orig.location_from_id,
            reason_code=orig.reason_code,
            reverses_move_id=orig.id,
        )
        for line, orig in zip(doc.lines, doc.original_moves, strict=True)
    ]
