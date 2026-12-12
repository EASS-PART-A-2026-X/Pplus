"""The approval-gated write tools: they change Pplus data through the backend REST API.

Idempotency keys come from ``idem_key(ctx, step)`` (deterministic per tool call); versions come
from ``ctx.bound_versions``, bound out of band by the preview, never from the model.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict

from app.backend import BackendClient, BackendError, client_from_request
from app.main import mcp
from app.validation import (
    LineArg,
    dec_str,
    validate_delta,
    validate_lines,
    validate_note_body,
    validate_reorder_point,
)

_WRITE = {"readOnlyHint": False}

CustomerKind = Literal["municipality", "healthcare", "landscaping", "institution", "other"]
PartnerKind = Literal["customer", "supplier"]


class ItemPatch(BaseModel):
    """Fields of an item that may change; omitted fields stay as they are."""

    model_config = ConfigDict(extra="forbid")

    sku: str | None = None
    name_he: str | None = None
    name_en: str | None = None
    category_id: UUID | None = None
    display_uom_code: str | None = None
    barcode: str | None = None
    reorder_point: Decimal | None = None
    safety_stock: Decimal | None = None
    lead_time_days: int | None = None
    is_active: bool | None = None


# --- result helpers ----------------------------------------------------------------------


def _number(doc: Any) -> str | None:
    if not isinstance(doc, dict):
        return None
    if doc.get("display_number"):
        return str(doc["display_number"])
    return str(doc["number"]) if doc.get("number") is not None else None


def _result(
    invalidates: list[str],
    doc: Any = None,
    *,
    ok: bool = True,
    doc_id: str | None = None,
    error: BackendError | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {"ok": ok}
    ident = doc_id or (str(doc["id"]) if isinstance(doc, dict) and doc.get("id") else None)
    if ident:
        out["id"] = ident
    number = _number(doc)
    if number:
        out["document_number"] = number
    if error is not None:
        out["error"] = {"code": error.code, "message_he": error.message_he}
    out["invalidates"] = invalidates
    return out


def _failed(exc: BackendError) -> dict[str, Any]:
    return _result([], ok=False, error=exc)


_UNAVAILABLE = BackendError(
    503,
    "backend.unavailable",
    "השרת לא הגיב; הטיוטה נשמרה אך ייתכן שלא נרשמה",
    "backend did not answer; the draft was saved but may not have been posted",
)


def _bound_version(client: BackendClient, entity_id: UUID) -> int:
    ctx = client.ctx
    if ctx is None or str(entity_id) not in ctx.bound_versions:
        msg = f"no bound version for {entity_id}: the preview must bind it"
        raise RuntimeError(msg)
    return ctx.bound_versions[str(entity_id)]


async def _build_lines(
    client: BackendClient, lines: list[LineArg], extra: dict[str, str] | None = None
) -> list[dict[str, Any]]:
    base_units: dict[UUID, str] = {}
    built = []
    for line in lines:
        uom = line.uom_code
        if uom is None:
            if line.item_id not in base_units:
                item = await client.get(f"/api/v1/items/{line.item_id}")
                base_units[line.item_id] = str(item["base_uom_code"])
            uom = base_units[line.item_id]
        built.append(
            {
                "item_id": str(line.item_id),
                "qty": dec_str(line.qty),
                "uom_code": uom,
                **(extra or {}),
            }
        )
    return built


async def _create_and_maybe_post(
    client: BackendClient,
    path: str,
    body: dict[str, Any],
    *,
    post: bool,
    posted_invalidates: list[str],
) -> dict[str, Any]:
    """Step 0 creates the draft; with ``post``, later steps approve (if required) and post."""
    try:
        draft = await client.post(path, body, step=0)
    except BackendError as exc:
        return _failed(exc)
    if not post:
        return _result(["documents"], draft)
    doc = draft
    posting = False  # once the post request is sent, a lost reply may hide a committed post
    try:
        rules = await client.get("/api/v1/tenant/rules")
        step = 1
        if rules.get("require_approval_before_post"):
            doc = await client.post(
                f"/api/v1/documents/{draft['id']}/approve", {"version": doc["version"]}, step=step
            )
            step += 1
        posting = True
        doc = await client.post(
            f"/api/v1/documents/{draft['id']}/post", {"version": doc["version"]}, step=step
        )
    except BackendError as exc:
        return _result(["documents"], draft, ok=False, error=exc)
    except (httpx.HTTPError, ValueError):
        # The draft exists; timeout or garbage reply: it may or may not have been posted.
        invalidates = posted_invalidates if posting else ["documents"]
        return _result(invalidates, draft, ok=False, error=_UNAVAILABLE)
    return _result(posted_invalidates, doc)


# --- items -------------------------------------------------------------------------------


@mcp.tool(annotations=_WRITE, meta={"label_he": "יצירת פריט", "invalidates": ["items"]})
async def create_item(
    sku: str,
    name_he: str,
    category_id: UUID,
    base_uom_code: str,
    display_uom_code: str | None = None,
    reorder_point: Decimal = Decimal(0),
    name_en: str | None = None,
) -> dict[str, Any]:
    """יוצר פריט חדש. category_id מ-list_categories ו-base_uom_code מ-list_units. דורש אישור."""
    validate_reorder_point(reorder_point)
    body: dict[str, Any] = {
        "sku": sku,
        "name_he": name_he,
        "category_id": str(category_id),
        "base_uom_code": base_uom_code,
        "display_uom_code": display_uom_code or base_uom_code,
        "reorder_point": dec_str(reorder_point),
    }
    if name_en is not None:
        body["name_en"] = name_en
    try:
        item = await client_from_request().post("/api/v1/items", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["items"], item)


@mcp.tool(annotations=_WRITE, meta={"label_he": "עדכון פריט", "invalidates": ["items"]})
async def update_item(item_id: UUID, fields: ItemPatch) -> dict[str, Any]:
    """מעדכן שדות של פריט קיים (שם, מק"ט, נקודת הזמנה ועוד). דורש אישור."""
    changes = fields.model_dump(exclude_unset=True)
    for name in ("reorder_point", "safety_stock"):
        if changes.get(name) is not None:
            validate_reorder_point(changes[name], name)
    body = {
        k: (dec_str(v) if isinstance(v, Decimal) else str(v) if isinstance(v, UUID) else v)
        for k, v in changes.items()
    }
    client = client_from_request()
    body["version"] = _bound_version(client, item_id)
    try:
        item = await client.patch(f"/api/v1/items/{item_id}", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["items"], item, doc_id=str(item_id))


@mcp.tool(annotations=_WRITE, meta={"label_he": "פרסום פריט", "invalidates": ["items"]})
async def publish_item(item_id: UUID) -> dict[str, Any]:
    """מפרסם פריט בקטלוג. דורש אישור."""
    return await _item_toggle(item_id, "publish")


@mcp.tool(annotations=_WRITE, meta={"label_he": "הסרת פרסום פריט", "invalidates": ["items"]})
async def unpublish_item(item_id: UUID) -> dict[str, Any]:
    """מסיר פריט מהקטלוג. דורש אישור."""
    return await _item_toggle(item_id, "unpublish")


async def _item_toggle(item_id: UUID, action: str) -> dict[str, Any]:
    try:
        item = await client_from_request().post(f"/api/v1/items/{item_id}/{action}", None, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["items"], item, doc_id=str(item_id))


# --- stock documents ---------------------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "התאמת מלאי", "invalidates": ["stock", "documents", "items"]},
)
async def adjust_stock(
    item_id: UUID, delta: Decimal, reason_code: str, note: str | None = None
) -> dict[str, Any]:
    """מתאים את מלאי הפריט ביחידת הבסיס: delta חיובי מוסיף ושלילי מוריד. דורש אישור."""
    validate_delta(delta)
    client = client_from_request()
    try:
        lines = await _build_lines(client, [LineArg(item_id=item_id, qty=delta)])
    except BackendError as exc:
        return _failed(exc)
    body: dict[str, Any] = {"reason_code": reason_code, "lines": lines}
    if note is not None:
        body["notes"] = note
    return await _create_and_maybe_post(
        client,
        "/api/v1/adjustments",
        body,
        post=True,
        posted_invalidates=["stock", "documents", "items"],
    )


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "יצירת קבלה", "invalidates": ["stock", "documents"]},
)
async def create_receipt(
    supplier_id: UUID, lines: list[LineArg], post: bool = False
) -> dict[str, Any]:
    """יוצר קבלת סחורה מספק; עם post=True גם מעדכן את המלאי. דורש אישור."""
    validate_lines(lines)
    client = client_from_request()
    try:
        body = {"supplier_id": str(supplier_id), "lines": await _build_lines(client, lines)}
    except BackendError as exc:
        return _failed(exc)
    return await _create_and_maybe_post(
        client, "/api/v1/receipts", body, post=post, posted_invalidates=["stock", "documents"]
    )


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "יצירת משלוח", "invalidates": ["stock", "documents"]},
)
async def create_shipment(
    customer_id: UUID, lines: list[LineArg], post: bool = False
) -> dict[str, Any]:
    """יוצר משלוח ללקוח; עם post=True גם מוריד מהמלאי. דורש אישור."""
    validate_lines(lines)
    client = client_from_request()
    try:
        body = {"customer_id": str(customer_id), "lines": await _build_lines(client, lines)}
    except BackendError as exc:
        return _failed(exc)
    return await _create_and_maybe_post(
        client, "/api/v1/shipments", body, post=post, posted_invalidates=["stock", "documents"]
    )


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "יצירת העברה", "invalidates": ["stock", "documents"]},
)
async def create_transfer(
    from_location_id: UUID, to_location_id: UUID, lines: list[LineArg], post: bool = False
) -> dict[str, Any]:
    """יוצר העברה בין שני מיקומים (אותם מיקומים לכל השורות); עם post=True גם מבצע. דורש אישור."""
    validate_lines(lines)
    client = client_from_request()
    try:
        body = {
            "lines": await _build_lines(
                client,
                lines,
                {"location_from_id": str(from_location_id), "location_to_id": str(to_location_id)},
            )
        }
    except BackendError as exc:
        return _failed(exc)
    return await _create_and_maybe_post(
        client, "/api/v1/transfers", body, post=post, posted_invalidates=["stock", "documents"]
    )


async def _document_command(document_id: UUID, command: str, *, versioned: bool) -> dict[str, Any]:
    client = client_from_request()
    body = {"version": _bound_version(client, document_id)} if versioned else None
    try:
        doc = await client.post(f"/api/v1/documents/{document_id}/{command}", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    if command == "reverse":
        out = _result(["stock", "documents"], doc)
        out["reversed_document_id"] = str(document_id)
        return out
    return _result(["stock", "documents"], doc, doc_id=str(document_id))


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "אישור מסמך", "invalidates": ["stock", "documents"]},
)
async def approve_document(document_id: UUID) -> dict[str, Any]:
    """מאשר מסמך טיוטה. דורש אישור."""
    return await _document_command(document_id, "approve", versioned=True)


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "רישום מסמך", "invalidates": ["stock", "documents"]},
)
async def post_document(document_id: UUID) -> dict[str, Any]:
    """רושם מסמך ומעדכן את המלאי. דורש אישור."""
    return await _document_command(document_id, "post", versioned=True)


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "ביטול מסמך", "invalidates": ["stock", "documents"]},
)
async def cancel_document(document_id: UUID) -> dict[str, Any]:
    """מבטל מסמך שטרם נרשם. דורש אישור."""
    return await _document_command(document_id, "cancel", versioned=True)


@mcp.tool(
    annotations=_WRITE,
    meta={"label_he": "היפוך מסמך", "invalidates": ["stock", "documents"]},
)
async def reverse_document(document_id: UUID) -> dict[str, Any]:
    """הופך מסמך שנרשם באמצעות מסמך מתקן. דורש אישור."""
    return await _document_command(document_id, "reverse", versioned=False)


# --- partners ----------------------------------------------------------------------------


def _contacts(
    name: str, contact_name: str | None, phone: str | None, email: str | None
) -> list[Any]:
    if phone is None and email is None:
        return []
    contact: dict[str, Any] = {"name": contact_name or name}
    if phone is not None:
        contact["phone"] = phone
    if email is not None:
        contact["email"] = email
    contact["is_primary"] = True
    return [contact]


@mcp.tool(annotations=_WRITE, meta={"label_he": "יצירת לקוח", "invalidates": ["partners"]})
async def create_customer(
    name: str,
    kind: CustomerKind,
    tax_id: str | None = None,
    contact_name: str | None = None,
    phone: str | None = None,
    email: str | None = None,
) -> dict[str, Any]:
    """יוצר לקוח חדש; טלפון או אימייל נשמרים כאיש קשר ראשי. דורש אישור."""
    body: dict[str, Any] = {"name": name, "kind": kind}
    if tax_id is not None:
        body["tax_id"] = tax_id
    contacts = _contacts(name, contact_name, phone, email)
    if contacts:
        body["contacts"] = contacts
    try:
        customer = await client_from_request().post("/api/v1/customers", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["partners"], customer)


@mcp.tool(annotations=_WRITE, meta={"label_he": "יצירת ספק", "invalidates": ["partners"]})
async def create_supplier(
    name: str,
    contact_name: str | None = None,
    phone: str | None = None,
    email: str | None = None,
) -> dict[str, Any]:
    """יוצר ספק חדש; טלפון או אימייל נשמרים כאיש קשר ראשי. דורש אישור."""
    body: dict[str, Any] = {"name": name}
    contacts = _contacts(name, contact_name, phone, email)
    if contacts:
        body["contacts"] = contacts
    try:
        supplier = await client_from_request().post("/api/v1/suppliers", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["partners"], supplier)


@mcp.tool(annotations=_WRITE, meta={"label_he": "הוספת הערה", "invalidates": ["partners"]})
async def add_partner_note(kind: PartnerKind, partner_id: UUID, body: str) -> dict[str, Any]:
    """מוסיף הערה (עד 2000 תווים) ללקוח או לספק. דורש אישור."""
    validate_note_body(body)
    try:
        note = await client_from_request().post(
            f"/api/v1/{kind}s/{partner_id}/notes", {"body": body}, step=0
        )
    except BackendError as exc:
        return _failed(exc)
    return _result(["partners"], note)
