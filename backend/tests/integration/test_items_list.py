"""`GET /items`: search, filters, cursor pagination, `X-Total-Count`
(spec 4.4, 6.3, 8.3 test 17; plan D9, D14, D19, D20, Review Focus 5)."""

from __future__ import annotations

from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.pagination import encode_cursor
from tests.factories import make_category, make_item
from tests.helpers import assert_problem


async def _skus(client: httpx.AsyncClient, **params: str) -> list[str]:
    r = await client.get("/api/v1/items", params=params)
    assert r.status_code == 200, r.text
    return [i["sku"] for i in r.json()["items"]]


async def test_items_cursor_walks_all_rows_once(client: httpx.AsyncClient) -> None:
    """Spec 8.3 test 17."""
    ids = {(await make_item(client, sku=f"P-{i}")).id for i in range(5)}
    seen: list[UUID] = []
    sizes: list[int] = []
    cursor: str | None = None
    while True:
        params: dict[str, str | int] = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        r = await client.get("/api/v1/items", params=params)
        assert r.status_code == 200, r.text
        assert r.headers["X-Total-Count"] == "5"
        page = r.json()
        sizes.append(len(page["items"]))
        seen += [UUID(i["id"]) for i in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert sizes == [2, 2, 1] and len(seen) == 5 and set(seen) == ids
    assert seen == sorted(seen)  # ascending by id (D20)


async def test_exact_page_has_no_next_cursor(client: httpx.AsyncClient) -> None:
    for i in range(2):
        await make_item(client, sku=f"E-{i}")
    page = (await client.get("/api/v1/items", params={"limit": 2})).json()
    assert len(page["items"]) == 2 and page["next_cursor"] is None


async def test_limit_over_200_is_422(client: httpx.AsyncClient) -> None:
    assert_problem(
        await client.get("/api/v1/items", params={"limit": 201}), 422, "validation.failed"
    )
    assert_problem(await client.get("/api/v1/items", params={"limit": 0}), 422, "validation.failed")


async def test_invalid_cursor_is_400(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/items", params={"cursor": "not*a*cursor"})
    assert_problem(r, 400, "request.malformed")


async def test_cursor_past_the_end_is_empty(client: httpx.AsyncClient) -> None:
    item = await make_item(client, sku="END-1")
    r = await client.get("/api/v1/items", params={"cursor": encode_cursor(item.id)})
    assert r.json() == {"items": [], "next_cursor": None}
    assert r.headers["X-Total-Count"] == "1"


async def test_barcode_filter_is_exact(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="B-1", barcode="7290000000011")
    await make_item(client, sku="B-2", barcode="7290000000012")
    assert await _skus(client, barcode="7290000000011") == ["B-1"]
    assert await _skus(client, barcode="729000000001") == []


async def test_q_matches_sku_substring(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="BAG-75x90-28-LD")
    await make_item(client, sku="BAG-50x60-20-LD")
    assert await _skus(client, q="75x90") == ["BAG-75x90-28-LD"]
    assert await _skus(client, q="bag-75x90") == ["BAG-75x90-28-LD"]  # case-insensitive


async def test_q_escapes_like_wildcards(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="W-1", name_he="הנחה 50% מיוחד")
    await make_item(client, sku="W-2", name_he="פריט רגיל")
    assert await _skus(client, q="%") == ["W-1"]
    assert await _skus(client, q="_") == []
    r = await client.get("/api/v1/items", params={"q": "%"})
    assert r.headers["X-Total-Count"] == "1"


async def test_q_uses_trigram_word_similarity(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="T-1", name_he="x", name_en="Garbage bag heavy duty")
    await make_item(client, sku="T-2", name_he="x", name_en="Stretch film")
    # Words out of order: no substring match, but every trigram of q is in one extent.
    assert await _skus(client, q="bag garbage") == ["T-1"]


async def test_q_matches_search_aliases(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="A-1", spec={"search_aliases_he": ["שקיות זבל"]})
    await make_item(client, sku="A-2")
    assert await _skus(client, q="זבל") == ["A-1"]


async def test_q_length_bounds(client: httpx.AsyncClient) -> None:
    assert_problem(await client.get("/api/v1/items", params={"q": ""}), 422, "validation.failed")
    r = await client.get("/api/v1/items", params={"q": "x" * 101})
    assert_problem(r, 422, "validation.failed")


async def test_hebrew_names_roundtrip_and_search(client: httpx.AsyncClient) -> None:
    """Review Focus 5: geresh (U+05F3) and gershayim (U+05F4) survive byte-identical."""
    name = "שקית ק״ג יח׳ – בדיקה"  # noqa: RUF001 - Hebrew geresh/gershayim under test
    item = await make_item(client, sku="HE-1", name_he=name)
    await make_item(client, sku="HE-2", name_he="שקית אחרת")
    got = (await client.get(f"/api/v1/items/{item.id}")).json()["name_he"]
    assert got == name and got.encode() == name.encode()
    assert await _skus(client, q="ק״ג") == ["HE-1"]
    assert await _skus(client, q="יח׳") == ["HE-1"]  # noqa: RUF001 - Hebrew geresh under test
    listed = (await client.get("/api/v1/items", params={"q": "ק״ג"})).json()["items"][0]
    assert listed["name_he"].encode() == name.encode()


async def test_filters_category_active_published(client: httpx.AsyncClient) -> None:
    a = await make_item(client, sku="F-1")
    await make_item(client, sku="F-2", is_active=False)
    other = await make_category(client, slug="other")
    await make_item(client, sku="F-3", category_id=str(other.id))
    assert await _skus(client, is_active="false") == ["F-2"]
    assert await _skus(client, category_id=str(a.category_id), is_active="true") == ["F-1"]
    assert await _skus(client, category_id=str(other.id)) == ["F-3"]
    assert await _skus(client, is_published="true") == []
    assert sorted(await _skus(client, is_published="false")) == ["F-1", "F-2", "F-3"]


async def test_below_reorder_point(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    await make_item(client, sku="R-1", reorder_point="10")
    await make_item(client, sku="R-0", reorder_point="0")
    stocked = await make_item(client, sku="R-2", reorder_point="10")
    low = await make_item(client, sku="R-3", reorder_point="500")
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO item_stat (tenant_id, item_id, on_hand, reserved, available,"
                " updated_at) SELECT tenant_id, id, 250, 0, 250, now() FROM item"
                " WHERE id IN (:a, :b)"
            ),
            {"a": stocked.id, "b": low.id},
        )
    assert await _skus(client, below_reorder_point="true") == ["R-1", "R-3"]
    assert await _skus(client, below_reorder_point="false") == ["R-0", "R-2"]
    rows = (await client.get("/api/v1/items", params={"below_reorder_point": "true"})).json()
    assert rows["items"][1]["stat"]["available"] == "250"
    assert rows["items"][1]["stat"]["available_display"] == "1"  # 250 units = 1 carton


async def test_list_rows_are_summaries_with_stat(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="S-1")
    r = await client.get("/api/v1/items")
    row = r.json()["items"][0]
    assert "units" not in row and row["stat"]["on_hand"] == "0"
    assert row["stat"]["display_uom_code"] == "carton"


async def test_other_tenant_list_is_empty(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    await make_item(client, sku="X-1")
    r = await second_tenant_client.get("/api/v1/items")
    assert r.json()["items"] == [] and r.headers["X-Total-Count"] == "0"
