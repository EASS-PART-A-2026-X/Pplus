"""The `uoms`, `categories` and `items` seed sections (spec §10; plan D21)."""

from __future__ import annotations

import httpx
from sqlalchemy.ext.asyncio import AsyncEngine

from app.seed.loader import DATA_DIR, load_with_engine

CATALOG = {"uoms", "categories", "items"}


async def test_seed_loads_14_items_idempotently(
    app_engine: AsyncEngine, client: httpx.AsyncClient
) -> None:
    first = await load_with_engine(app_engine, DATA_DIR, only=CATALOG)
    await load_with_engine(app_engine, DATA_DIR, only=CATALOG)
    assert first.counts == {"uoms": 5, "categories": 4, "items": 14}
    r = await client.get("/api/v1/items", params={"limit": 50})
    assert r.headers["X-Total-Count"] == "14"
    assert sum(i["is_published"] for i in r.json()["items"]) == 6
    assert len((await client.get("/api/v1/uoms")).json()["items"]) == 5
    assert len((await client.get("/api/v1/categories")).json()["items"]) == 4


async def test_get_items_q_75_finds_the_75x90_bags(
    client: httpx.AsyncClient, seeded_catalog: None
) -> None:
    r = await client.get("/api/v1/items", params={"q": "75"})
    assert sorted(i["sku"] for i in r.json()["items"]) == ["BAG-75x90-28-LD", "BAG-75x90-40-HD"]


async def test_seed_hierarchy_of_bag_75(client: httpx.AsyncClient, seeded_catalog: None) -> None:
    item = (await client.get("/api/v1/items", params={"q": "BAG-75x90-28-LD"})).json()["items"][0]
    assert item["reorder_point"] == "5000"
    assert item["display_uom_code"] == "carton"
    assert item["spec"]["micron"] == "28"
    units = {
        u["uom_code"]: u["factor_to_base"]
        for u in (await client.get(f"/api/v1/items/{item['id']}/units")).json()
    }
    assert units == {"unit": "1", "roll": "25", "carton": "250", "pallet": "12000"}


async def test_seeded_kg_is_a_weight_uom(client: httpx.AsyncClient, seeded_catalog: None) -> None:
    kg = (await client.get("/api/v1/uoms/kg")).json()
    assert (kg["precision"], kg["is_weight"]) == (3, True)
