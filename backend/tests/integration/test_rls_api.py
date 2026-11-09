"""Spec test 13 (API half): a second tenant cannot see or touch the first tenant's items."""

from __future__ import annotations

import httpx

from tests.conftest import key
from tests.factories import make_item
from tests.helpers import assert_problem


async def test_second_tenant_cannot_see_first_tenant_items(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    item = await make_item(client, sku="T1-ONLY")
    assert (await second_tenant_client.get("/api/v1/items")).json()["items"] == []
    assert_problem(await second_tenant_client.get(f"/api/v1/items/{item.id}"), 404, "not_found")
    r = await second_tenant_client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "x"}, headers=key()
    )
    assert_problem(r, 404, "not_found")
    assert (await client.get(f"/api/v1/items/{item.id}")).json()["name_en"] is None
