from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from app.modules.documents.guards import assert_not_negative, assert_postable
from app.modules.documents.types import PostableDoc
from app.platform.errors import AppError
from tests.unit._builders import CTX, MAIN, A, ctx_with, pdoc


@pytest.mark.parametrize(
    ("kind", "allow", "raises"),
    [
        ("internal", False, True),
        ("internal", True, False),
        ("customer", False, False),
        ("supplier", False, False),
    ],
)
def test_negative_guard(kind: str, allow: bool, raises: bool) -> None:
    ctx = ctx_with(allow_negative_stock=allow)

    def call() -> None:
        assert_not_negative(
            Decimal("100"),
            Decimal("-150"),
            location_kind=kind,
            ctx=ctx,
            item_id=A,
            location_id=MAIN,
        )

    if raises:
        with pytest.raises(AppError) as e:
            call()
        assert e.value.code == "stock.negative"
        assert e.value.extra["resulting_on_hand"] == "-50"
        assert e.value.extra["item_id"] == str(A)
        assert e.value.extra["location_id"] == str(MAIN)
    else:
        call()


def test_negative_guard_allows_exact_zero() -> None:
    assert_not_negative(
        Decimal("100"),
        Decimal("-100"),
        location_kind="internal",
        ctx=CTX,
        item_id=A,
        location_id=MAIN,
    )


@pytest.mark.parametrize("delta", ["25", "0"])
def test_negative_guard_accepts_increase_on_negative_balance(delta: str) -> None:
    """R47: only a decrease is guarded; an increase onto -250 (-> -225) is accepted."""
    assert_not_negative(
        Decimal("-250"),
        Decimal(delta),
        location_kind="internal",
        ctx=CTX,
        item_id=A,
        location_id=MAIN,
    )


@pytest.mark.parametrize(
    ("doc", "rules", "code"),
    [
        (pdoc(status="posted"), {}, "document.already_posted"),
        (pdoc(status="cancelled"), {}, "document.immutable"),
        (pdoc(version=2), {}, "version.conflict"),
        (
            pdoc(status="draft"),
            {"require_approval_before_post": True},
            "document.approval_required",
        ),
        (pdoc(line_count=0), {}, "document.no_lines"),
        (pdoc(inactive_item_ids=(A,)), {}, "document.item_inactive"),
    ],
)
def test_assert_postable_rejects(doc: PostableDoc, rules: dict[str, Any], code: str) -> None:
    with pytest.raises(AppError) as e:
        assert_postable(doc, ctx_with(**rules), expected_version=1)
    assert e.value.code == code


@pytest.mark.parametrize(
    ("status", "rules"),
    [("draft", {}), ("approved", {"require_approval_before_post": True}), ("approved", {})],
)
def test_assert_postable_accepts(status: Any, rules: dict[str, Any]) -> None:
    assert_postable(pdoc(status=status), ctx_with(**rules), expected_version=1)


@pytest.mark.parametrize(
    ("doc", "rules", "code"),
    [
        (pdoc(status="posted", version=2), {}, "document.already_posted"),
        (pdoc(status="cancelled", line_count=0), {}, "document.immutable"),
        (
            pdoc(status="draft", line_count=0),
            {"require_approval_before_post": True},
            "document.approval_required",
        ),
    ],
)
def test_assert_postable_check_order(doc: PostableDoc, rules: dict[str, Any], code: str) -> None:
    with pytest.raises(AppError) as e:
        assert_postable(doc, ctx_with(**rules), expected_version=1)
    assert e.value.code == code


def test_item_inactive_extra_names_item() -> None:
    with pytest.raises(AppError) as e:
        assert_postable(pdoc(inactive_item_ids=(A,)), CTX, expected_version=1)
    assert e.value.extra["item_id"] == str(A)


def test_reversal_skips_approval_and_active_item_checks() -> None:
    """D11: a reversal mirrors accepted moves; it is posted in the same step it is made."""
    doc = pdoc(source="reversal", inactive_item_ids=(A,))
    assert_postable(doc, ctx_with(require_approval_before_post=True), expected_version=1)


@pytest.mark.parametrize(
    ("status", "version", "code"),
    [("posted", 1, "document.already_posted"), ("draft", 2, "version.conflict")],
)
def test_reversal_still_gets_state_and_version_checks(status: Any, version: int, code: str) -> None:
    with pytest.raises(AppError) as e:
        assert_postable(pdoc(source="reversal", status=status), CTX, expected_version=version)
    assert e.value.code == code
