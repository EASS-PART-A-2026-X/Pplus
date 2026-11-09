"""Random posted documents leave the ledger consistent (spec 8.3 test 14, part a).

Every Hypothesis example posts up to 50 receipts, shipments and adjustments on two fixed
items, then `POST /admin/ledger/rebuild` must report zero drift. Examples share one
database (the test's fixtures are function-scoped), so items and partners are
get-or-create and the drift check covers every document posted so far.
`HYPOTHESIS_EXAMPLES` raises the example count locally; CI keeps the default (5).
"""

from __future__ import annotations

import os

import httpx
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from tests.conftest import key
from tests.factories import (
    LineSpec,
    ensure_items,
    ensure_partners,
    make_adjustment,
    make_receipt,
    make_shipment,
    post_doc,
)

OPS = st.lists(
    st.tuples(
        st.sampled_from(["receipt", "shipment", "adjustment"]),
        st.integers(0, 1),  # which item
        st.integers(1, 40),  # quantity
        st.sampled_from(["unit", "roll"]),  # roll = 25 units
    ),
    min_size=1,
    max_size=50,
)


@settings(
    max_examples=int(os.environ.get("HYPOTHESIS_EXAMPLES", "5")),
    deadline=None,
    derandomize=True,  # the same examples on every run (CI stability)
    database=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)
@given(ops=OPS)
async def test_random_posted_documents_leave_zero_drift(
    client: httpx.AsyncClient, ops: list[tuple[str, int, int, str]]
) -> None:
    items = await ensure_items(client, ["RP-0", "RP-1"])
    sup, cus = await ensure_partners(client)
    # Shipments and negative adjustments may take a balance below zero.
    r = await client.patch(
        "/api/v1/tenant/rules", json={"allow_negative_stock": True}, headers=key()
    )
    assert r.status_code == 200, r.text
    for kind, idx, qty, uom in ops:
        line: list[LineSpec] = [(items[idx].id, str(qty), uom)]
        if kind == "receipt":
            doc = await make_receipt(client, sup.id, line)
        elif kind == "shipment":
            doc = await make_shipment(client, cus.id, line)
        else:
            signed = qty if qty % 2 else -qty
            doc = await make_adjustment(client, "count_error", [(items[idx].id, str(signed), uom)])
        r = await post_doc(client, doc)
        assert r.status_code == 200, r.text
    r = await client.post("/api/v1/admin/ledger/rebuild", headers=key())
    assert r.status_code == 200, r.text
    assert r.json()["drift_count"] == 0
