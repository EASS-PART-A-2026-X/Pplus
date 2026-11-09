"""The `opening` seed section: one posted opening-balance adjustment (spec §10; plan D21)."""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.seed.loader import DATA_DIR, load_with_engine

LOW_STOCK = ["BAG-50x60-20-LD", "TIE-300-BLK"]


async def test_seed_opening_adjustment_posts_once(
    app_engine: AsyncEngine, client: httpx.AsyncClient
) -> None:
    first = await load_with_engine(app_engine, DATA_DIR)
    second = await load_with_engine(app_engine, DATA_DIR)
    assert (first.counts["opening"], second.counts["opening"]) == (1, 0)

    r = await client.get("/api/v1/documents", params={"kind": "adjustment"})
    docs = r.json()["items"]
    assert [(d["status"], d["display_number"], d["line_count"]) for d in docs] == [
        ("posted", "ADJ-000001", 14)
    ]
    doc = (await client.get(f"/api/v1/documents/{docs[0]['id']}")).json()
    assert (doc["source"], doc["reason_code"], doc["notes"]) == (
        "seed",
        "count_error",
        "יתרת פתיחה",
    )

    low = (await client.get("/api/v1/items", params={"below_reorder_point": "true"})).json()
    assert sorted(i["sku"] for i in low["items"]) == LOW_STOCK
    stocked = (await client.get("/api/v1/items", params={"below_reorder_point": "false"})).json()
    assert len(stocked["items"]) == 12


async def test_seed_opening_gives_availability_numbers(
    app_engine: AsyncEngine, client: httpx.AsyncClient
) -> None:
    await load_with_engine(app_engine, DATA_DIR)
    item = (await client.get("/api/v1/items", params={"q": "BAG-75x90-28-LD"})).json()["items"][0]
    r = await client.get(f"/api/v1/items/{item['id']}/availability")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["on_hand"], body["available"], body["on_hand_display"]) == ("7500", "7500", "30")


async def test_opening_needs_the_items_seeded_first(
    app_engine: AsyncEngine, client: httpx.AsyncClient
) -> None:
    await load_with_engine(app_engine, DATA_DIR, only={"uoms", "categories"})
    with pytest.raises(LookupError, match="BAG-75x90-28-LD"):
        await load_with_engine(app_engine, DATA_DIR, only={"opening"})
    r = await client.get("/api/v1/documents", params={"kind": "adjustment"})
    assert r.json()["items"] == []
