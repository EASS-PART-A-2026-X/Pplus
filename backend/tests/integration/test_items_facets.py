"""`GET /items` facet filters and `page`, and `GET /items/facets` (backlog IF1-IF4).

The derivations mirror the admin's `lib/item-facets.ts` / `lib/product-look.ts`; the cases below
are the edges of those functions (rounding, film, hex vs text colour, stems, band bounds)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.factories import make_category, make_item
from tests.helpers import assert_problem

X = "×"  # noqa: RUF001 - the size separator the admin prints


async def _skus(client: httpx.AsyncClient, params: Any) -> list[str]:
    r = await client.get("/api/v1/items", params=params)
    assert r.status_code == 200, r.text
    return [i["sku"] for i in r.json()["items"]]


async def _facets(client: httpx.AsyncClient, params: Any = None) -> dict[str, Any]:
    r = await client.get("/api/v1/items/facets", params=params)
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


def _counts(body: dict[str, Any], facet: str) -> dict[str, int]:
    return {o["value"]: o["count"] for o in body[facet]}


async def _set_available(engine: AsyncEngine, item_id: UUID, qty: str) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO item_stat (tenant_id, item_id, on_hand, reserved, available,"
                " updated_at) SELECT tenant_id, id, :q, 0, :q, now() FROM item WHERE id = :i"
            ),
            {"q": qty, "i": item_id},
        )


async def test_size_labels_match_the_admin(client: httpx.AsyncClient) -> None:
    cases = {
        "S-WH": ({"size_w_cm": "75", "size_h_cm": "90"}, "שקית", f"75{X}90"),
        "S-RND": ({"size_w_cm": "75.25", "size_h_cm": "90.0"}, "שקית", f"75.3{X}90"),
        "S-W": ({"size_w_cm": "50.0"}, "שקית", "50"),
        "S-FILM": ({"size_w_cm": "50", "size_h_cm": "30", "icon": "film"}, "x", "50"),
        "S-FNAME": ({"size_w_cm": "45", "size_h_cm": "30"}, "ניילון מתיחה", "45"),
        "S-ICON": ({"size_w_cm": "45", "size_h_cm": "30", "icon": "flat"}, "מתיחה", f"45{X}30"),
        "S-H": ({"size_h_cm": "30"}, "שקית", None),
        "S-ZERO": ({"size_w_cm": "0", "size_h_cm": "30"}, "שקית", None),
    }
    for sku, (spec, name, _) in cases.items():
        await make_item(client, sku=sku, name_he=name, spec=spec)
    for sku, (_, _, size) in cases.items():
        if size is not None:
            assert sku in await _skus(client, {"size": size}), (sku, size)
    assert await _skus(client, {"size": "50"}) == ["S-W", "S-FILM"]
    sizes = _counts(await _facets(client), "size")
    assert sizes == {f"45{X}30": 1, "45": 1, "50": 2, f"75{X}90": 1, f"75.3{X}90": 1}


async def test_size_options_are_ordered_by_area_with_a_sample(client: httpx.AsyncClient) -> None:
    big = await make_item(client, sku="Z-BIG", spec={"size_w_cm": "120", "size_h_cm": "140"})
    small = await make_item(client, sku="Z-SM", spec={"size_w_cm": "50", "size_h_cm": "60"})
    await make_item(client, sku="Z-SM2", spec={"size_w_cm": "50", "size_h_cm": "60"})
    sizes = (await _facets(client))["size"]
    assert [o["value"] for o in sizes] == [f"50{X}60", f"120{X}140"]
    assert sizes[0]["area"] == "3000" and sizes[0]["count"] == 2
    assert sizes[0]["sample"]["item_id"] == str(small.id)  # lowest id, as the admin picks
    assert sizes[1]["sample"]["spec"]["size_w_cm"] == "120"
    assert sizes[1]["sample"]["item_id"] == str(big.id)


async def test_thickness_bands(client: httpx.AsyncClient) -> None:
    for sku, micron in {"M-25": "25", "M-25.5": "25.5", "M-50": "50", "M-51": "51"}.items():
        await make_item(client, sku=sku, spec={"micron": micron})
    await make_item(client, sku="M-0", spec={"micron": "0"})
    await make_item(client, sku="M-NONE")
    assert await _skus(client, {"thickness": "thin"}) == ["M-25"]
    assert await _skus(client, {"thickness": "mid"}) == ["M-25.5", "M-50"]
    assert await _skus(client, [("thickness", "thin"), ("thickness", "thick")]) == ["M-25", "M-51"]
    body = await _facets(client)
    assert body["thickness"] == [
        {"value": "thin", "count": 1, "area": None, "sample": None},
        {"value": "mid", "count": 2, "area": None, "sample": None},
        {"value": "thick", "count": 1, "area": None, "sample": None},
    ]
    assert_problem(
        await client.get("/api/v1/items", params={"thickness": "huge"}), 422, "validation.failed"
    )


async def test_colors_match_the_admin_swatches(client: httpx.AsyncClient) -> None:
    cases: dict[str, tuple[dict[str, str], str | None]] = {
        "C-HEX": ({"color_hex": "#25282C", "color": "אדום"}, "שחור"),  # hex wins, any case
        "C-CUSTOM": ({"color_hex": "#123456", "color": "שחור"}, None),  # custom hex: no swatch
        "C-STEM": ({"color": "שחורה"}, "שחור"),
        "C-CLEAR": ({"color": "  שקופה "}, "שקוף"),
        "C-CLEAR-EN": ({"color": "Clear"}, "שקוף"),
        "C-SHORT": ({"color": "חומה"}, "חום"),
        "C-LAVAN": ({"color": "לבנה"}, "לבן"),
        "C-OTHER": ({"color": "ורוד"}, "אפור"),  # unknown names paint neutral grey
        "C-BLANK": ({"color": "   "}, None),
    }
    for sku, (spec, _) in cases.items():
        await make_item(client, sku=sku, spec=spec)
    await make_item(client, sku="C-NONE")
    colors = _counts(await _facets(client), "color")
    assert colors == {"שחור": 2, "שקוף": 2, "חום": 1, "לבן": 1, "אפור": 1}
    assert [o["value"] for o in (await _facets(client))["color"]] == [
        "שחור",
        "שקוף",
        "לבן",
        "אפור",
        "חום",
    ]  # the swatch picker's order
    assert await _skus(client, {"color": "שחור"}) == ["C-HEX", "C-STEM"]
    assert await _skus(client, [("color", "חום"), ("color", "לבן")]) == ["C-SHORT", "C-LAVAN"]


async def test_stock_state(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    await make_item(client, sku="K-OUT", reorder_point="10")  # no item_stat row: 0
    low = await make_item(client, sku="K-LOW", reorder_point="10")
    ok = await make_item(client, sku="K-OK", reorder_point="10")
    zero_rp = await make_item(client, sku="K-OK0", reorder_point="0")
    await _set_available(migrator_engine, low.id, "9.5")
    await _set_available(migrator_engine, ok.id, "10")
    await _set_available(migrator_engine, zero_rp.id, "1")
    assert await _skus(client, {"stock_state": "out"}) == ["K-OUT"]
    assert await _skus(client, {"stock_state": "low"}) == ["K-LOW"]
    assert await _skus(client, [("stock_state", "out"), ("stock_state", "low")]) == [
        "K-OUT",
        "K-LOW",
    ]
    assert await _skus(client, {"stock_state": "ok"}) == ["K-OK", "K-OK0"]
    assert _counts(await _facets(client), "stock_state") == {"out": 1, "low": 1, "ok": 2}


async def test_counts_apply_every_other_facet(client: httpx.AsyncClient) -> None:
    other = await make_category(client, slug="facet-other")
    black = {"color": "שחור"}
    await make_item(client, sku="A", spec={"size_w_cm": "50", "size_h_cm": "60", **black})
    await make_item(client, sku="B", spec={"size_w_cm": "50", "size_h_cm": "60", "color": "לבן"})
    await make_item(client, sku="C", spec={"size_w_cm": "75", "size_h_cm": "90", **black})
    await make_item(
        client,
        sku="D",
        category_id=str(other.id),
        spec={"size_w_cm": "75", "size_h_cm": "90", **black},
    )
    params = [("size", f"50{X}60"), ("color", "שחור"), ("category_id", str(other.id))]
    assert await _skus(client, params) == []
    body = await _facets(client, params)
    assert body["total"] == 0
    # size counts apply colour and category, not size
    assert _counts(body, "size") == {f"50{X}60": 0, f"75{X}90": 1}
    # colour counts apply size and category: nothing 50x60 is in `other`
    assert _counts(body, "color") == {"שחור": 0, "לבן": 0}
    # category counts apply size and colour
    cats = _counts(body, "category")
    assert cats[str(other.id)] == 0 and sum(cats.values()) == 1
    assert _counts(body, "is_published") == {"false": 0}
    without_cat = await _facets(client, params[:2])
    assert without_cat["total"] == 1 and _counts(without_cat, "size")[f"50{X}60"] == 1


async def test_facets_follow_the_base_filters(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="Q-1", name_he="שקית זבל", spec={"color": "כחול"})
    await make_item(client, sku="Q-2", name_he="ניילון", spec={"color": "ירוק"})
    await make_item(client, sku="Q-3", name_he="שקית זבל", spec={"color": "ירוק"}, is_active=False)
    body = await _facets(client, {"q": "זבל", "is_active": "true"})
    assert body["total"] == 1 and _counts(body, "color") == {"כחול": 1}
    assert _counts(body, "is_published") == {"false": 1}


async def test_is_published_facet(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="P-1")
    body = await _facets(client, {"is_published": "true"})
    assert body["total"] == 0 and _counts(body, "is_published") == {"false": 1}
    assert _counts(body, "stock_state") == {"out": 0}


async def test_page_numbers(client: httpx.AsyncClient) -> None:
    for i in range(5):
        await make_item(client, sku=f"PG-{i}")
    pages = [await _skus(client, {"page": n, "limit": 2}) for n in (1, 2, 3, 4)]
    assert pages == [["PG-0", "PG-1"], ["PG-2", "PG-3"], ["PG-4"], []]
    r = await client.get("/api/v1/items", params={"page": 2, "limit": 2})
    assert r.headers["X-Total-Count"] == "5" and r.json()["next_cursor"] is not None
    last = await client.get("/api/v1/items", params={"page": 3, "limit": 2})
    assert last.json()["next_cursor"] is None


async def test_page_with_facets_and_bad_paging(client: httpx.AsyncClient) -> None:
    for i in range(3):
        await make_item(client, sku=f"PF-{i}", spec={"micron": "30"})
    await make_item(client, sku="PF-X")
    assert await _skus(client, {"thickness": "mid", "page": 2, "limit": 2}) == ["PF-2"]
    cursor = (await client.get("/api/v1/items", params={"limit": 1})).json()["next_cursor"]
    r = await client.get("/api/v1/items", params={"page": 1, "cursor": cursor})
    assert_problem(r, 422, "validation.failed")
    assert_problem(await client.get("/api/v1/items", params={"page": 0}), 422, "validation.failed")


async def test_other_tenant_facets_are_empty(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    await make_item(client, sku="T-1", spec={"color": "שחור", "micron": "20"})
    body = await _facets(second_tenant_client)
    assert body["total"] == 0
    assert all(body[k] == [] for k in body if k != "total")
