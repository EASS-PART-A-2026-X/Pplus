from __future__ import annotations

from decimal import Decimal
from uuid import UUID

import pytest

from app.modules.catalog.units import UnitTreeError
from app.modules.documents.planner import plan
from app.modules.documents.types import OriginalMove, PlanDocument, PlanLine
from app.platform.errors import Unprocessable
from tests.unit._builders import (
    ADJ,
    CTX,
    CUS,
    DOC,
    L1,
    L1R,
    L2,
    L2R,
    LOC,
    M1,
    M2,
    MAIN,
    REV,
    SUP,
    A,
    B,
)


def line(qty: str, uom: str = "carton", f: str = "250", lid: UUID = L1, item: UUID = A) -> PlanLine:
    return PlanLine(id=lid, item_id=item, qty=Decimal(qty), uom_code=uom, factor_to_base=Decimal(f))


def test_receipt_moves_supplier_to_default() -> None:
    doc = PlanDocument(
        id=DOC, kind="receipt", source="manual", reason_code=None, lines=(line("2"),)
    )
    [m] = plan(doc, CTX, LOC)
    assert (
        m.location_from_id,
        m.location_to_id,
        m.qty_base,
        m.qty_display,
        m.uom_factor_snapshot,
    ) == (
        SUP,
        MAIN,
        Decimal("500"),
        Decimal("2"),
        Decimal("250"),
    )


def test_shipment_moves_default_to_customer() -> None:
    doc = PlanDocument(
        id=DOC, kind="shipment", source="manual", reason_code=None, lines=(line("1"),)
    )
    [m] = plan(doc, CTX, LOC)
    assert (m.location_from_id, m.location_to_id, m.qty_base) == (MAIN, CUS, Decimal("250"))


@pytest.mark.parametrize(
    ("qty", "frm", "to", "base"), [("5", ADJ, MAIN, "5"), ("-3", MAIN, ADJ, "3")]
)
def test_adjustment_sign_handling(qty: str, frm: UUID, to: UUID, base: str) -> None:
    doc = PlanDocument(
        id=DOC,
        kind="adjustment",
        source="manual",
        reason_code="damage",
        lines=(line(qty, uom="unit", f="1"),),
    )
    [m] = plan(doc, CTX, LOC)
    assert (m.location_from_id, m.location_to_id, m.qty_base, m.qty_display, m.reason_code) == (
        frm,
        to,
        Decimal(base),
        Decimal(base),
        "damage",
    )


def test_reversal_mirrors_every_original_move() -> None:
    originals = (
        OriginalMove(
            id=M1,
            line_id=L1,
            item_id=A,
            qty_base=Decimal("500"),
            qty_display=Decimal("2"),
            uom_code="carton",
            uom_factor_snapshot=Decimal("250"),
            location_from_id=SUP,
            location_to_id=MAIN,
            reason_code=None,
        ),
        OriginalMove(
            id=M2,
            line_id=L2,
            item_id=B,
            qty_base=Decimal("10"),
            qty_display=Decimal("10"),
            uom_code="unit",
            uom_factor_snapshot=Decimal("1"),
            location_from_id=SUP,
            location_to_id=MAIN,
            reason_code=None,
        ),
    )
    doc = PlanDocument(
        id=REV,
        kind="receipt",
        source="reversal",
        reason_code=None,
        lines=(line("2", lid=L1R), line("10", uom="unit", f="1", lid=L2R, item=B)),
        original_moves=originals,
    )
    assert [
        (
            m.line_id,
            m.location_from_id,
            m.location_to_id,
            m.qty_base,
            m.uom_factor_snapshot,
            m.reverses_move_id,
        )
        for m in plan(doc, CTX, LOC)
    ] == [
        (L1R, MAIN, SUP, Decimal("500"), Decimal("250"), M1),
        (L2R, MAIN, SUP, Decimal("10"), Decimal("1"), M2),
    ]


@pytest.mark.parametrize(
    ("qty", "f"), [("999999.5", "2000000"), ("999999999999.999999", "999999999999.999999")]
)
def test_base_overflow_is_uom_error(qty: str, f: str) -> None:
    doc = PlanDocument(
        id=DOC, kind="receipt", source="manual", reason_code=None, lines=(line(qty, f=f),)
    )
    with pytest.raises(UnitTreeError) as e:
        plan(doc, CTX, LOC)
    assert e.value.code == "uom.factor_invalid"


@pytest.mark.parametrize(("qty", "f"), [("0", "1"), ("0.0000005", "1")])
def test_zero_base_quantity_rejected(qty: str, f: str) -> None:
    doc = PlanDocument(
        id=DOC,
        kind="adjustment",
        source="manual",
        reason_code="damage",
        lines=(line(qty, uom="unit", f=f),),
    )
    with pytest.raises(Unprocessable) as e:
        plan(doc, CTX, LOC)
    assert e.value.code == "uom.factor_invalid"
