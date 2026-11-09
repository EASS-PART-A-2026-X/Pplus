"""Referential protection once documents reference partners and reasons (Appendix C *.in_use)."""

from __future__ import annotations

import httpx

from tests.factories import (
    make_adjustment,
    make_customer,
    make_item,
    make_receipt,
    make_shipment,
    make_supplier,
)
from tests.helpers import assert_problem


async def test_delete_partner_and_reason_in_use_is_409(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    cus = await make_customer(client)
    await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    await make_adjustment(client, "damage", [(item.id, "-1", "unit")])
    assert_problem(await client.delete(f"/api/v1/suppliers/{sup.id}"), 409, "supplier.in_use")
    assert_problem(await client.delete(f"/api/v1/customers/{cus.id}"), 409, "customer.in_use")
    assert_problem(
        await client.delete("/api/v1/adjustment-reasons/damage"), 409, "adjustment_reason.in_use"
    )
    assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")
