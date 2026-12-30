"""`GET /items?sort=` (backlog IF5): the admin list's column order, on the server.

Each case pins the admin's `sortValue` (items-list.tsx) for that column: natural Hebrew order
for text, display units for quantities, state then ratio, days at the last 30 days' pace."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.factories import (
    make_category,
    make_customer,
    make_item,
    make_shipment,
    post_doc,
    stock_in,
)
from tests.helpers import assert_problem

UNIT_ONLY: list[dict[str, Any]] = [{"uom_code": "unit"}]


async def _skus(client: httpx.AsyncClient, **params: Any) -> list[str]:
    r = await client.get("/api/v1/items", params=params)
    assert r.status_code == 200, r.text
    return [i["sku"] for i in r.json()["items"]]


async def _both(client: httpx.AsyncClient, key: str) -> tuple[list[str], list[str]]:
    return await _skus(client, sort=key), await _skus(client, sort=f"-{key}")


async def _stat(engine: AsyncEngine, item_id: UUID, on_hand: str, reserved: str = "0") -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO item_stat (tenant_id, item_id, on_hand, reserved, available,"
                " updated_at) SELECT tenant_id, id, CAST(:o AS numeric), CAST(:r AS numeric),"
                " CAST(:o AS numeric) - CAST(:r AS numeric), now() FROM item WHERE id = :i"
            ),
            {"o": on_hand, "r": reserved, "i": item_id},
        )


async def test_names_and_skus_sort_naturally(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="S-10", name_he="שקית 120")
    await make_item(client, sku="s-2", name_he="שקית 9")
    await make_item(client, sku="S-9", name_he="שקית 50")
    assert await _both(client, "name") == (["s-2", "S-9", "S-10"], ["S-10", "S-9", "s-2"])
    assert await _both(client, "sku") == (["s-2", "S-9", "S-10"], ["S-10", "S-9", "s-2"])


async def test_category_sorts_by_its_name(client: httpx.AsyncClient) -> None:
    bet = await make_category(client, slug="sort-bet", name_he="ב קטגוריה")
    alef = await make_category(client, slug="sort-alef", name_he="א קטגוריה")
    await make_item(client, sku="C-B1", category_id=str(bet.id))
    await make_item(client, sku="C-A", category_id=str(alef.id))
    await make_item(client, sku="C-B2", category_id=str(bet.id))
    asc, desc = await _both(client, "category")
    assert asc == ["C-A", "C-B1", "C-B2"]
    assert desc == ["C-B1", "C-B2", "C-A"]  # ties stay by id either way


async def test_quantities_sort_in_display_units(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cartons = await make_item(client, sku="Q-CTN")  # display carton = 250 units
    units = await make_item(client, sku="Q-UNIT", display="unit", units=UNIT_ONLY)
    await make_item(client, sku="Q-NONE", display="unit", units=UNIT_ONLY)  # no stat: 0
    await _stat(migrator_engine, cartons.id, "500", reserved="250")  # 2 ctn, 1 reserved
    await _stat(migrator_engine, units.id, "10", reserved="3")
    assert await _both(client, "on_hand") == (
        ["Q-NONE", "Q-CTN", "Q-UNIT"],
        ["Q-UNIT", "Q-CTN", "Q-NONE"],
    )
    assert (await _both(client, "available"))[0] == ["Q-NONE", "Q-CTN", "Q-UNIT"]
    assert (await _both(client, "reserved"))[0] == ["Q-NONE", "Q-CTN", "Q-UNIT"]


async def test_state_then_ratio(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    out = await make_item(client, sku="ST-OUT", reorder_point="10", display="unit", units=UNIT_ONLY)
    low = await make_item(client, sku="ST-LOW", reorder_point="10", display="unit", units=UNIT_ONLY)
    ok2 = await make_item(client, sku="ST-2X", reorder_point="10", display="unit", units=UNIT_ONLY)
    ok5 = await make_item(client, sku="ST-5X", reorder_point="10", display="unit", units=UNIT_ONLY)
    no_rp = await make_item(
        client, sku="ST-NORP", reorder_point="0", display="unit", units=UNIT_ONLY
    )
    await _stat(migrator_engine, out.id, "0")
    await _stat(migrator_engine, low.id, "4")
    await _stat(migrator_engine, ok2.id, "20")
    await _stat(migrator_engine, ok5.id, "5000")  # ratio 500: above the no-reorder 99
    await _stat(migrator_engine, no_rp.id, "1")
    asc, desc = await _both(client, "state")
    assert asc == ["ST-OUT", "ST-LOW", "ST-2X", "ST-NORP", "ST-5X"]
    assert desc == list(reversed(asc))


async def test_days_left_at_the_shipping_pace(client: httpx.AsyncClient) -> None:
    customer = await make_customer(client)
    paced: dict[str, tuple[str, str | None]] = {
        "D-70": ("100", "30"),  # 70 left at 1/day -> 70 days
        "D-20": ("100", "60"),  # 40 left at 2/day -> 20 days
        "D-NONE": ("100", None),  # nothing shipped -> no figure, always last
    }
    for sku, (stock, shipped) in paced.items():
        item = await make_item(client, sku=sku, display="unit", units=UNIT_ONLY)
        await stock_in(client, item.id, stock, "unit")
        if shipped is not None:
            doc = await make_shipment(client, customer.id, [(item.id, shipped, "unit")])
            assert (await post_doc(client, doc)).status_code == 200
    assert await _both(client, "days") == (["D-20", "D-70", "D-NONE"], ["D-70", "D-20", "D-NONE"])


async def test_sort_pages_with_filters(client: httpx.AsyncClient) -> None:
    for i, name in enumerate(("ה", "ד", "ג", "ב", "א")):
        await make_item(client, sku=f"P-{5 - i}", name_he=name, spec={"micron": "30"})
    await make_item(client, sku="P-X", name_he="אא")  # no micron: filtered out
    first = await _skus(client, sort="name", thickness="mid", limit=2)
    second = await _skus(client, sort="name", thickness="mid", limit=2, page=2)
    third = await _skus(client, sort="name", thickness="mid", limit=2, page=3)
    assert [first, second, third] == [["P-1", "P-2"], ["P-3", "P-4"], ["P-5"]]
    r = await client.get("/api/v1/items", params={"sort": "-name", "page": 3, "limit": 2})
    assert r.headers["X-Total-Count"] == "6" and r.json()["next_cursor"] is None


async def test_bad_sort_requests(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="B-1")
    await make_item(client, sku="B-2")
    assert_problem(
        await client.get("/api/v1/items", params={"sort": "price"}), 422, "validation.failed"
    )
    cursor = (await client.get("/api/v1/items", params={"limit": 1})).json()["next_cursor"]
    r = await client.get("/api/v1/items", params={"sort": "name", "cursor": cursor})
    assert_problem(r, 422, "validation.failed")
