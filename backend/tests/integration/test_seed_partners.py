"""The `partners` seed section (spec 10; plan D21): idempotent by name."""

from __future__ import annotations

import httpx
from sqlalchemy.ext.asyncio import AsyncEngine

from app.seed.loader import DATA_DIR, load_with_engine


async def test_seed_loads_partners_idempotently(
    app_engine: AsyncEngine, client: httpx.AsyncClient
) -> None:
    first = await load_with_engine(app_engine, DATA_DIR, only={"partners"})
    await load_with_engine(app_engine, DATA_DIR, only={"partners"})
    assert first.counts == {"customers": 2, "suppliers": 1}

    customers = (await client.get("/api/v1/customers")).json()["items"]
    assert sorted((c["name"], c["kind"], c["payment_terms"], c["tax_id"]) for c in customers) == [
        ("בית חולים וולפסון", "healthcare", "net30", None),
        ("עיריית חולון", "municipality", "net60", None),
    ]
    suppliers = (await client.get("/api/v1/suppliers")).json()["items"]
    assert [(s["name"], s["lead_time_days"]) for s in suppliers] == [("פלסטופק", 7)]


async def test_full_seed_reports_counts(app_engine: AsyncEngine) -> None:
    report = await load_with_engine(app_engine, DATA_DIR)
    assert report.counts["locations"] == 4
    assert report.counts["customers"] == 2
    assert report.counts["suppliers"] == 1
