"""Document state machine (spec 6.5, plan D12) and spec 8.3 test 9."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.catalog.schemas import ItemOut
from app.modules.documents.schemas import DocumentOutT
from tests.conftest import key
from tests.factories import make_item, make_receipt, make_supplier, post_doc
from tests.helpers import assert_problem, audit_diff


async def _posted_receipt(client: httpx.AsyncClient) -> dict[str, Any]:
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "carton")]))
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


async def _draft_receipt(client: httpx.AsyncClient) -> tuple[ItemOut, DocumentOutT]:
    item = await make_item(client)
    sup = await make_supplier(client)
    return item, await make_receipt(client, sup.id, [(item.id, "1", "carton")])


async def test_post_twice_is_already_posted(client: httpx.AsyncClient) -> None:
    d = await _posted_receipt(client)
    r = await client.post(
        f"/api/v1/documents/{d['id']}/post", json={"version": d["version"]}, headers=key()
    )
    assert_problem(r, 409, "document.already_posted")


async def test_patch_posted_document_is_not_draft(client: httpx.AsyncClient) -> None:
    d = await _posted_receipt(client)
    r = await client.patch(
        f"/api/v1/documents/{d['id']}", json={"version": d["version"], "notes": "x"}, headers=key()
    )
    assert_problem(r, 409, "document.not_draft")


async def test_delete_and_cancel_posted_are_immutable(client: httpx.AsyncClient) -> None:
    d = await _posted_receipt(client)
    assert_problem(await client.delete(f"/api/v1/documents/{d['id']}"), 409, "document.immutable")
    r = await client.post(
        f"/api/v1/documents/{d['id']}/cancel", json={"version": d["version"]}, headers=key()
    )
    assert_problem(r, 409, "document.immutable")


async def test_post_stale_version_is_409(client: httpx.AsyncClient) -> None:
    _, doc = await _draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/post", json={"version": 7}, headers=key())
    assert assert_problem(r, 409, "version.conflict")["current_version"] == 1


async def test_post_without_lines_is_422(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, []))
    assert_problem(r, 422, "document.no_lines")


async def test_post_with_inactive_item_is_422(client: httpx.AsyncClient) -> None:
    item, doc = await _draft_receipt(client)
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "is_active": False}, headers=key()
    )
    assert r.status_code == 200, r.text
    assert_problem(await post_doc(client, doc), 422, "document.item_inactive")


async def test_approval_rule_requires_approve_before_post(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    r = await client.patch(
        "/api/v1/tenant/rules", json={"require_approval_before_post": True}, headers=key()
    )
    assert r.status_code == 200, r.text
    _, doc = await _draft_receipt(client)
    assert_problem(await post_doc(client, doc), 422, "document.approval_required")
    r = await client.post(f"/api/v1/documents/{doc.id}/approve", json={"version": 1}, headers=key())
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["version"]) == ("approved", 2)
    assert await audit_diff(migrator_engine, "document", doc.id, "update") == {
        "status": {"from": "draft", "to": "approved"}
    }
    r = await client.post(f"/api/v1/documents/{doc.id}/post", json={"version": 2}, headers=key())
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "posted"


async def test_approve_is_allowed_with_the_rule_off(client: httpx.AsyncClient) -> None:
    _, doc = await _draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/approve", json={"version": 1}, headers=key())
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "approved"


async def test_approve_and_cancel_stale_version_is_409(client: httpx.AsyncClient) -> None:
    _, doc = await _draft_receipt(client)
    for action in ("approve", "cancel"):
        r = await client.post(
            f"/api/v1/documents/{doc.id}/{action}", json={"version": 5}, headers=key()
        )
        body = assert_problem(r, 409, "version.conflict")
        assert body["current_version"] == 1
        assert body["changed_by"] and body["changed_at"]


async def test_cancel_draft(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    _, doc = await _draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/cancel", json={"version": 1}, headers=key())
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["status"], body["version"]) == ("cancelled", 2)
    assert body["cancelled_at"]
    assert await audit_diff(migrator_engine, "document", doc.id, "cancel") == {
        "status": {"from": "draft", "to": "cancelled"}
    }


async def test_cancel_approved(client: httpx.AsyncClient) -> None:
    _, doc = await _draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/approve", json={"version": 1}, headers=key())
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/v1/documents/{doc.id}/cancel", json={"version": 2}, headers=key())
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "cancelled"


async def test_reverse_draft_is_immutable(client: httpx.AsyncClient) -> None:
    _, doc = await _draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/reverse", headers=key())
    assert_problem(r, 409, "document.immutable")


async def test_state_commands_on_missing_document_are_404(client: httpx.AsyncClient) -> None:
    missing = "00000000-0000-7000-8000-000000000000"
    for action, body in (
        ("approve", {"version": 1}),
        ("cancel", {"version": 1}),
        ("reverse", None),
    ):
        r = await client.post(f"/api/v1/documents/{missing}/{action}", json=body, headers=key())
        assert_problem(r, 404, "not_found")


async def test_duplicate_delivery_note_blocked_until_first_cancelled(
    client: httpx.AsyncClient,
) -> None:  # spec test 9
    item = await make_item(client)
    sup = await make_supplier(client)
    other = await make_supplier(client, name="ספק ב")
    first = await make_receipt(client, sup.id, [(item.id, "1", "carton")], external_ref="DN-1001")
    body = {
        "supplier_id": str(sup.id),
        "external_ref": "dn-1001",
        "lines": [{"item_id": str(item.id), "qty": "1", "uom_code": "carton"}],
    }
    r = await client.post("/api/v1/receipts", json=body, headers=key())
    assert assert_problem(r, 409, "receipt.duplicate_external_ref")["existing_document_id"] == str(
        first.id
    )
    r = await client.post(
        "/api/v1/receipts", json={**body, "supplier_id": str(other.id)}, headers=key()
    )
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/v1/documents/{first.id}/cancel", json={"version": 1}, headers=key()
    )
    assert r.status_code == 200, r.text
    r = await client.post("/api/v1/receipts", json=body, headers=key())
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/v1/documents/{r.json()['id']}/post", json={"version": 1}, headers=key()
    )
    assert r.status_code == 200, r.text


# --------------------------------------------------------------------------------------
# D12: the whole (state x command) matrix
# --------------------------------------------------------------------------------------

STATES = ("draft", "approved", "posted", "cancelled", "reversed")
COMMANDS = ("patch", "approve", "delete", "post", "cancel", "reverse")
OK = "ok"

# Expected outcome per (state, command): OK or the 409 problem code (plan D12).
MATRIX: dict[str, dict[str, str]] = {
    "draft": {
        "patch": OK,
        "approve": OK,
        "delete": OK,
        "post": OK,
        "cancel": OK,
        "reverse": "document.immutable",
    },
    "approved": {
        "patch": "document.not_draft",
        "approve": "document.not_draft",
        "delete": "document.immutable",
        "post": OK,
        "cancel": OK,
        "reverse": "document.immutable",
    },
    "posted": {
        "patch": "document.not_draft",
        "approve": "document.not_draft",
        "delete": "document.immutable",
        "post": "document.already_posted",
        "cancel": "document.immutable",
        "reverse": OK,
    },
    "cancelled": {
        "patch": "document.not_draft",
        "approve": "document.not_draft",
        "delete": "document.immutable",
        "post": "document.immutable",
        "cancel": "document.immutable",
        "reverse": "document.immutable",
    },
    "reversed": {
        "patch": "document.not_draft",
        "approve": "document.not_draft",
        "delete": "document.immutable",
        "post": "document.already_posted",
        "cancel": "document.immutable",
        "reverse": "document.already_reversed",
    },
}


async def _in_state(client: httpx.AsyncClient, state: str) -> dict[str, Any]:
    """A receipt in `state`; returns its current JSON (id, version)."""
    _, doc = await _draft_receipt(client)
    url = f"/api/v1/documents/{doc.id}"
    step = {"approved": "approve", "posted": "post", "cancelled": "cancel"}
    if state in step:
        r = await client.post(f"{url}/{step[state]}", json={"version": 1}, headers=key())
        assert r.status_code == 200, r.text
    elif state == "reversed":
        r = await client.post(f"{url}/post", json={"version": 1}, headers=key())
        assert r.status_code == 200, r.text
        r = await client.post(f"{url}/reverse", headers=key())
        assert r.status_code == 200, r.text
    current: dict[str, Any] = (await client.get(url)).json()
    return current


def _command(
    client: httpx.AsyncClient, command: str, d: dict[str, Any]
) -> Callable[[], Awaitable[httpx.Response]]:
    url = f"/api/v1/documents/{d['id']}"
    version = {"version": d["version"]}
    calls: dict[str, Callable[[], Awaitable[httpx.Response]]] = {
        "patch": lambda: client.patch(url, json={**version, "notes": "x"}, headers=key()),
        "approve": lambda: client.post(f"{url}/approve", json=version, headers=key()),
        "delete": lambda: client.delete(url),
        "post": lambda: client.post(f"{url}/post", json=version, headers=key()),
        "cancel": lambda: client.post(f"{url}/cancel", json=version, headers=key()),
        "reverse": lambda: client.post(f"{url}/reverse", headers=key()),
    }
    return calls[command]


@pytest.mark.parametrize("state", STATES)
async def test_state_machine_matrix(client: httpx.AsyncClient, state: str) -> None:
    """Every command against every state (D12); a fresh document per command."""
    for command in COMMANDS:
        d = await _in_state(client, state)
        r = await _command(client, command, d)()
        expected = MATRIX[state][command]
        if expected == OK:
            assert r.status_code in {200, 204}, (state, command, r.text)
        else:
            assert_problem(r, 409, expected)
