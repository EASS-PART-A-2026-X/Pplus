"""Dock assignments (backlog L1-L2): where each truck of a shipment draft loads."""

from __future__ import annotations

import asyncio
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.documents.schemas import DocumentOutT
from tests.conftest import key
from tests.factories import (
    make_customer,
    make_item,
    make_receipt,
    make_shipment,
    make_supplier,
    make_vehicle,
    post_doc,
    stock_in,
)
from tests.helpers import assert_problem
from tests.integration.test_warehouse_layout import (
    default_location,
    enable_locations,
    plan,
    put,
    rack,
)

CANDIDATES = ["d1", "d2"]


def _url(doc: DocumentOutT | str, vehicle: dict[str, Any] | str) -> str:
    doc_id = doc if isinstance(doc, str) else str(doc.id)
    veh_id = vehicle if isinstance(vehicle, str) else vehicle["id"]
    return f"/api/v1/documents/{doc_id}/trucks/{veh_id}/dock"


def _body(
    wh: UUID, dock_id: str | None = None, candidates: list[str] | None = None
) -> dict[str, Any]:
    return {"location_id": str(wh), "dock_id": dock_id, "candidates": candidates or []}


async def _draft(client: httpx.AsyncClient, item_id: UUID | None = None) -> DocumentOutT:
    item_id = item_id or (await make_item(client)).id
    cus = await make_customer(client)
    return await make_shipment(client, cus.id, [(item_id, "1", "carton")])


async def _claim(
    client: httpx.AsyncClient, doc: DocumentOutT, truck: dict[str, Any], wh: UUID, **body: Any
) -> httpx.Response:
    return await client.put(_url(doc, truck), json=_body(wh, **body), headers=key())


async def _rows(client: httpx.AsyncClient, wh: UUID) -> list[dict[str, Any]]:
    r = await client.get("/api/v1/docks", params={"location_id": str(wh)})
    assert r.status_code == 200, r.text
    rows: list[dict[str, Any]] = r.json()
    return rows


async def test_first_free_dock_and_staging(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    a, b, c = await _draft(client), await _draft(client), await _draft(client)
    got = []
    for doc in (a, b, c):
        r = await _claim(client, doc, truck, wh, candidates=CANDIDATES)
        assert r.status_code == 200, r.text
        got.append(r.json())
    assert [g["dock_id"] for g in got] == ["d1", "d2", None]
    assert got[0] == {
        "document_id": str(a.id),
        "vehicle_id": truck["id"],
        "location_id": str(wh),
        "dock_id": "d1",
    }

    rows = await _rows(client, wh)
    assert [(r["document_id"], r["dock_id"]) for r in rows] == [
        (str(a.id), "d1"),
        (str(b.id), "d2"),
        (str(c.id), None),
    ]
    assert rows[0]["partner_name"] is not None
    assert (rows[0]["document_number"], rows[0]["vehicle_id"]) == (None, truck["id"])
    assert len(rows[0]["document_date"]) == 10

    # The same truck asking again keeps its own dock rather than moving on.
    r = await _claim(client, a, truck, wh, candidates=CANDIDATES)
    assert r.json()["dock_id"] == "d1"
    assert len(await _rows(client, wh)) == 3


async def test_explicit_claim_taken(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    a, b = await _draft(client), await _draft(client)
    assert (await _claim(client, a, truck, wh, dock_id="d1")).status_code == 200
    body = assert_problem(await _claim(client, b, truck, wh, dock_id="d1"), 409, "dock.taken")
    assert (body["location_id"], body["dock_id"]) == (str(wh), "d1")
    # The holder may re-claim its own dock, and may move to a free one, freeing d1.
    assert (await _claim(client, a, truck, wh, dock_id="d1")).status_code == 200
    assert (await _claim(client, a, truck, wh, dock_id="d2")).json()["dock_id"] == "d2"
    assert (await _claim(client, b, truck, wh, dock_id="d1")).json()["dock_id"] == "d1"


async def test_concurrent_first_free_claims_get_different_docks(
    client: httpx.AsyncClient,
) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    a, b = await _draft(client), await _draft(client)
    ra, rb = await asyncio.gather(
        _claim(client, a, truck, wh, candidates=CANDIDATES),
        _claim(client, b, truck, wh, candidates=CANDIDATES),
    )
    assert (ra.status_code, rb.status_code) == (200, 200)
    assert {ra.json()["dock_id"], rb.json()["dock_id"]} == {"d1", "d2"}


async def test_unknown_dock_against_server_layout(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    assert (await put(client, wh, 0, plan(rack()))).status_code == 200  # docks: [d1]
    truck = await make_vehicle(client)
    a, b = await _draft(client), await _draft(client)
    body = assert_problem(await _claim(client, a, truck, wh, dock_id="d9"), 422, "dock.unknown")
    assert body["detail"] == "d9"
    assert (await _claim(client, a, truck, wh, dock_id="d1")).status_code == 200
    # Candidates the saved plan does not have are skipped: nothing free -> staging.
    r = await _claim(client, b, truck, wh, candidates=["d9", "d1"])
    assert r.json()["dock_id"] is None


async def test_post_cancel_delete_release(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    item = await make_item(client)
    await stock_in(client, item.id, "10", "carton")
    truck = await make_vehicle(client)
    posted = await _draft(client, item.id)
    cancelled = await _draft(client, item.id)
    deleted = await _draft(client, item.id)
    other = await _draft(client, item.id)

    async def claim_all() -> None:
        for doc, dock in ((posted, "d1"), (cancelled, "d2"), (deleted, "d3")):
            assert (await _claim(client, doc, truck, wh, dock_id=dock)).status_code == 200
        assert len(await _rows(client, wh)) == 3

    await claim_all()
    assert (await post_doc(client, posted)).status_code == 200
    assert [r["dock_id"] for r in await _rows(client, wh)] == ["d2", "d3"]
    assert (await _claim(client, other, truck, wh, dock_id="d1")).status_code == 200

    r = await client.post(
        f"/api/v1/documents/{cancelled.id}/cancel",
        json={"version": cancelled.version},
        headers=key(),
    )
    assert r.status_code == 200, r.text
    assert (
        await client.delete(f"/api/v1/documents/{deleted.id}", headers=key())
    ).status_code == 204
    assert [(r["document_id"], r["dock_id"]) for r in await _rows(client, wh)] == [
        (str(other.id), "d1")
    ]
    assert (
        await _claim(client, cancelled, truck, wh, dock_id="d2")
    ).status_code == 409  # not draft
    third = await _draft(client, item.id)
    assert (await _claim(client, third, truck, wh, dock_id="d2")).status_code == 200


async def test_not_draft(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    item = await make_item(client)
    await stock_in(client, item.id, "5", "carton")
    truck = await make_vehicle(client)
    doc = await _draft(client, item.id)
    assert (await post_doc(client, doc)).status_code == 200
    assert_problem(await _claim(client, doc, truck, wh, dock_id="d1"), 409, "document.not_draft")
    r = await client.delete(_url(doc, truck), headers=key())
    assert_problem(r, 409, "document.not_draft")


async def test_other_errors(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    doc = await _draft(client)
    missing = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99"
    ghost = await client.put(_url(missing, truck), json=_body(wh, "d1"), headers=key())
    assert assert_problem(ghost, 404, "not_found")["detail"] == "document"
    r = await client.put(_url(doc, missing), json=_body(wh, "d1"), headers=key())
    assert assert_problem(r, 404, "not_found")["detail"] == "vehicle"
    retired = await make_vehicle(client, is_active=False)
    r = await _claim(client, doc, retired, wh, dock_id="d1")
    assert assert_problem(r, 422, "vehicle.inactive")["detail"] == retired["id"]
    r = await client.put(_url(doc, truck), json=_body(UUID(missing), "d1"), headers=key())
    assert_problem(r, 404, "not_found")
    sup = await make_supplier(client)
    rct = await make_receipt(client, sup.id, [((await make_item(client)).id, "1", "carton")])
    r = await _claim(client, rct, truck, wh, dock_id="d1")
    assert assert_problem(r, 422, "document.kind_mismatch")["detail"] == "receipt"
    bad = _body(wh, "d1")
    bad["candidates"] = ["x"] * 101
    r = await client.put(_url(doc, truck), json=bad, headers=key())
    assert_problem(r, 422, "validation.failed")
    r = await client.get("/api/v1/docks", params={"location_id": missing})
    assert_problem(r, 404, "not_found")


async def test_unassign(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    a, b = await _draft(client), await _draft(client)
    assert (await _claim(client, a, truck, wh, dock_id="d1")).status_code == 200
    assert (await client.delete(_url(a, truck), headers=key())).status_code == 204
    assert await _rows(client, wh) == []
    assert (await client.delete(_url(a, truck), headers=key())).status_code == 204  # no row
    assert (await _claim(client, b, truck, wh, dock_id="d1")).status_code == 200


async def test_idempotent_put(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    doc = await _draft(client)
    headers = key()
    first = await client.put(
        _url(doc, truck), json=_body(wh, candidates=CANDIDATES), headers=headers
    )
    second = await client.put(
        _url(doc, truck), json=_body(wh, candidates=CANDIDATES), headers=headers
    )
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert second.headers["Idempotency-Replayed"] == "true"
    async with migrator_engine.connect() as conn:
        count = (await conn.execute(text("SELECT count(*) FROM dock_assignment"))).scalar_one()
    assert count == 1


async def test_deleting_a_vehicle_drops_its_rows(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    doc = await _draft(client)  # made first: no line names the truck
    truck = await make_vehicle(client)
    assert (await _claim(client, doc, truck, wh, dock_id="d1")).status_code == 200
    assert (
        await client.delete(f"/api/v1/vehicles/{truck['id']}", headers=key())
    ).status_code == 204
    assert await _rows(client, wh) == []


async def test_table_has_forced_rls(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        forced = (
            await conn.execute(
                text(
                    "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class"
                    " WHERE relkind = 'r' AND relname = 'dock_assignment'"
                )
            )
        ).scalar_one()
        policy = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM pg_policies WHERE tablename = 'dock_assignment'"
                    " AND policyname = 'tenant_isolation'"
                )
            )
        ).scalar_one()
    assert forced is True and policy == 1


async def test_rls_isolation(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    wh = await default_location(client)
    truck = await make_vehicle(client)
    doc = await _draft(client)
    assert (await _claim(client, doc, truck, wh, dock_id="d1")).status_code == 200
    assert len(await _rows(client, wh)) == 1
    other_wh = await default_location(second_tenant_client)
    assert await _rows(second_tenant_client, other_wh) == []
    r = await second_tenant_client.get("/api/v1/docks", params={"location_id": str(wh)})
    assert_problem(r, 404, "not_found")
