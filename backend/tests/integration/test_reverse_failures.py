"""Reversal when the ledger post fails for a reason the reversal does not own.

Only a unique violation on the reversal link (`stock_move.reverses_move_id`) is a client
conflict (`document.already_reversed`). Any other integrity error must surface as the
generic internal problem, never as a leaked driver message.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy.exc import IntegrityError

from app.modules.ledger.service import LedgerService
from tests.conftest import key
from tests.factories import make_item, make_receipt, make_supplier, post_doc
from tests.helpers import assert_problem


class _UnrelatedViolationError(Exception):
    """A unique violation on an index that is not the reversal link."""

    sqlstate = "23505"
    constraint_name = "uq_some_unrelated_index"


async def test_reverse_surfaces_an_unrelated_integrity_error_as_internal(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    receipt = await make_receipt(client, sup.id, [(item.id, "2", "carton")])
    posted = await post_doc(client, receipt)
    assert posted.status_code == 200, posted.text

    failing_post = AsyncMock(
        side_effect=IntegrityError("INSERT stock_move", {}, _UnrelatedViolationError())
    )
    monkeypatch.setattr(LedgerService, "post_document", failing_post)

    r = await client.post(f"/api/v1/documents/{receipt.id}/reverse", headers=key())
    assert failing_post.await_count == 1
    assert_problem(r, 500, "internal")
