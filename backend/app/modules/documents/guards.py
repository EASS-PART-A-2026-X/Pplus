from __future__ import annotations

from decimal import Decimal
from uuid import UUID

from app.modules.documents.types import PostableDoc
from app.modules.tenant.context import TenantContext
from app.platform.errors import Conflict, Unprocessable
from app.platform.types import plain_decimal


def assert_postable(doc: PostableDoc, ctx: TenantContext, *, expected_version: int) -> None:
    """State/shape checks that need no DB. UoM and duplicate-ref checks run in the port.

    A reversal (D11) is created and posted in one step by `reverse`: it mirrors moves that
    were already accepted, so the approval rule and the active-item check do not apply.
    """
    if doc.status == "posted":
        raise Conflict("document.already_posted")
    if doc.status == "cancelled":
        raise Conflict("document.immutable")
    if doc.version != expected_version:
        raise Conflict("version.conflict")
    if doc.source == "reversal":
        return
    if ctx.rules.require_approval_before_post and doc.status == "draft":
        raise Unprocessable("document.approval_required")
    if doc.line_count == 0:
        raise Unprocessable("document.no_lines")
    if doc.inactive_item_ids:
        raise Unprocessable(
            "document.item_inactive", extra={"item_id": str(doc.inactive_item_ids[0])}
        )


def assert_not_negative(
    on_hand: Decimal,
    delta: Decimal,
    *,
    location_kind: str,
    ctx: TenantContext,
    item_id: UUID,
    location_id: UUID,
) -> None:
    """Only internal locations may not go below zero; counterparties may, by design.

    Only a decrease is refused (R47): stock arriving on a balance that is already negative
    (allowed earlier, rule now off) moves it toward zero and must be accepted.
    """
    if delta >= 0 or location_kind != "internal" or ctx.rules.allow_negative_stock:
        return
    resulting = on_hand + delta
    if resulting < 0:
        raise Unprocessable(
            "stock.negative",
            extra={
                "item_id": str(item_id),
                "location_id": str(location_id),
                "resulting_on_hand": plain_decimal(resulting),
            },
        )
