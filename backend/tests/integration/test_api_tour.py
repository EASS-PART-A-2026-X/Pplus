"""The root README's "API tour", step by step through the ASGI client (spec §9.5 item 6).

The bodies below are the README's `-d` payloads with the shell variables (`$CAT`, `$SUP`,
`$ITEM`, `$CUS`) as placeholders; `test_readme_carries_the_tour_bodies` keeps both in sync.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncEngine

from app.seed.loader import DATA_DIR, load_with_engine
from tests.conftest import key
from tests.helpers import assert_problem

REPO_ROOT = Path(__file__).resolve().parents[3]

TOUR_ITEM: dict[str, Any] = {
    "sku": "DEMO-001",
    "name_he": "פריט הדגמה",
    "name_en": "Demo item",
    "category_id": "$CAT",
    "base_uom_code": "unit",
    "display_uom_code": "unit",
    "reorder_point": "10",
}
TOUR_RECEIPT: dict[str, Any] = {
    "supplier_id": "$SUP",
    "external_ref": "DN-1001",
    "lines": [{"item_id": "$ITEM", "qty": "100", "uom_code": "unit"}],
}
TOUR_SHIPMENT: dict[str, Any] = {
    "customer_id": "$CUS",
    "lines": [{"item_id": "$ITEM", "qty": "150", "uom_code": "unit"}],
}


def fill(body: Any, **values: str) -> Any:
    """`body` with every `"$NAME"` string replaced by `values["NAME"]`."""
    if isinstance(body, dict):
        return {k: fill(v, **values) for k, v in body.items()}
    if isinstance(body, list):
        return [fill(v, **values) for v in body]
    if isinstance(body, str) and body.startswith("$"):
        return values[body[1:]]
    return body


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text)


def _tour_section() -> str:
    readme = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
    return readme.split("## API tour", 1)[1].split("\n## ", 1)[0]


def test_readme_carries_the_tour_bodies() -> None:
    tour = _squash(_tour_section())
    for body in (TOUR_ITEM, TOUR_RECEIPT, TOUR_SHIPMENT):
        shell = json.dumps(body, ensure_ascii=False, separators=(",", ":")).replace('"', '\\"')
        assert _squash(shell) in tour, shell
    assert "TODO(controller)" not in tour


def test_backend_readme_links_to_the_root_tour() -> None:
    backend = (REPO_ROOT / "backend" / "README.md").read_text(encoding="utf-8")
    section = backend.split("## API tour", 1)[1].split("\n## ", 1)[0]
    assert "(../README.md" in section
    assert "curl" not in section.replace("`curl`", "")


async def _first_id(client: httpx.AsyncClient, path: str) -> str:
    r = await client.get(f"/api/v1/{path}")
    assert r.status_code == 200, r.text
    return str(r.json()["items"][0]["id"])


async def test_readme_api_tour(app_engine: AsyncEngine, client: httpx.AsyncClient) -> None:
    await load_with_engine(app_engine, DATA_DIR)  # the tour runs on a seeded stack
    cat = await _first_id(client, "categories")
    sup = await _first_id(client, "suppliers")
    cus = await _first_id(client, "customers")

    # 1. create an item
    r = await client.post("/api/v1/items", json=fill(TOUR_ITEM, CAT=cat), headers=key())
    assert r.status_code == 201, r.text
    assert r.headers["Location"].endswith(r.json()["id"])
    item = r.json()["id"]

    # 2. receipt draft
    r = await client.post(
        "/api/v1/receipts", json=fill(TOUR_RECEIPT, SUP=sup, ITEM=item), headers=key()
    )
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "draft"
    doc_id, doc_ver = r.json()["id"], r.json()["version"]

    # 3. post it
    r = await client.post(
        f"/api/v1/documents/{doc_id}/post", json={"version": doc_ver}, headers=key()
    )
    assert r.status_code == 200, r.text
    posted = r.json()
    assert (posted["status"], posted["number"], posted["display_number"]) == (
        "posted",
        1,
        "RCT-000001",
    )
    assert [m["qty_base"] for ln in posted["lines"] for m in ln["moves"]] == ["100"]

    # 4. availability
    r = await client.get(f"/api/v1/items/{item}/availability")
    assert r.status_code == 200, r.text
    avail = r.json()
    assert (avail["on_hand"], avail["reserved"], avail["available"]) == ("100", "0", "100")

    # 5. a shipment for more than is on hand: the draft is fine, posting it is not
    r = await client.post(
        "/api/v1/shipments", json=fill(TOUR_SHIPMENT, CUS=cus, ITEM=item), headers=key()
    )
    assert r.status_code == 201, r.text
    shp_id, shp_ver = r.json()["id"], r.json()["version"]
    r = await client.post(
        f"/api/v1/documents/{shp_id}/post", json={"version": shp_ver}, headers=key()
    )
    assert_problem(r, 422, "stock.negative")

    # 6. reverse the receipt; a second reversal is refused
    r = await client.post(f"/api/v1/documents/{doc_id}/reverse", headers=key())
    assert r.status_code == 200, r.text
    rev = r.json()
    assert (rev["kind"], rev["source"], rev["status"], rev["display_number"]) == (
        "receipt",
        "reversal",
        "posted",
        "RCT-000002",
    )
    assert rev["ref_document_id"] == doc_id
    r = await client.post(f"/api/v1/documents/{doc_id}/reverse", headers=key())
    assert_problem(r, 409, "document.already_reversed")
    r = await client.get(f"/api/v1/items/{item}/availability")
    assert r.json()["on_hand"] == "0"
