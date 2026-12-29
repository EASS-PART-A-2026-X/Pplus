# ruff: noqa: E501
"""The approval-gated write tools: they change Pplus data through the backend REST API.

Idempotency keys come from ``idem_key(ctx, step)`` (deterministic per tool call); versions come
from ``ctx.bound_versions``, bound out of band by the preview, never from the model.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx
from pydantic import Field

from app.argtypes import ExternalRef, ItemRef, Notes, OccurredOn, PartnerRef
from app.backend import BackendClient, BackendError, client_from_request
from app.main import mcp
from app.resolve import (
    PLAN_KEY,
    AdjustPlan,
    PlannedLine,
    Resolver,
    create_item_fingerprint,
    fingerprint,
    item_changes_fingerprint,
    lines_fingerprint,
    partner_fingerprint,
)
from app.validation import (
    LineArg,
    dec_str,
    doc_meta,
    item_extras,
    validate_barcode,
    validate_note_body,
    validate_reorder_point,
)

_WRITE = {"read_only_hint": False}

CustomerKind = Literal["municipality", "healthcare", "landscaping", "institution", "other"]
PartnerKind = Literal["customer", "supplier"]
Action = Literal["add", "remove", "set_to"]

UnitRef = Annotated[
    str | None,
    Field(
        description="Unit code or name: unit, roll, carton, pallet, kg, קרטון, גליל... Default: base unit"
    ),
]
Lines = Annotated[
    list[LineArg],
    Field(
        description=(
            "Lines like [{item_sku:'<sku from search_items>', quantity:3, unit:'carton'}]. "
            "quantity is in `unit`; the tool converts to base units."
        )
    ),
]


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


_CHANGED = BackendError(
    409,
    "version.conflict",
    "הנתונים השתנו מאז שהכרטיס הוצג; הציעו את הפעולה שוב",
    "the data changed since the card was shown; propose the action again",
)


def _plan_changed(client: BackendClient, fresh: int) -> dict[str, Any] | None:
    """A failure result when what this call would do differs from the approved card.

    The preview bound a digest of the resolved ids, units, factors and base quantities (and, for
    a ``set_to``, the stock it computed from); re-resolving now must give the same digest.
    """
    ctx = client.ctx
    if ctx is None or PLAN_KEY not in ctx.bound_versions:
        msg = "no bound plan: the preview must bind it"
        raise RuntimeError(msg)
    return None if ctx.bound_versions[PLAN_KEY] == fresh else _failed(_CHANGED)


def _resolver(client: BackendClient) -> Resolver:
    return Resolver(client)


def _doc_lines(
    planned: list[PlannedLine], extra: dict[str, str] | None = None
) -> list[dict[str, Any]]:
    return [
        {
            "item_id": str(p.item["id"]),
            "qty": dec_str(p.qty),
            "uom_code": p.unit.code,
            **(extra or {}),
        }
        for p in planned
    ]


def _applied_lines(planned: list[PlannedLine]) -> list[str]:
    return [
        f"{p.item['sku']}: {dec_str(p.qty)} {p.unit.code} = {dec_str(p.qty_base)} {p.base_unit}"
        for p in planned
    ]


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


@mcp.tool(
    annotations=_WRITE, meta={"group": "items", "label_he": "יצירת פריט", "invalidates": ["items"]}
)
async def create_item(
    sku: str,
    name_he: str,
    category: Annotated[str, Field(description="Category slug or name from list_categories")],
    base_unit: Annotated[
        str, Field(description="Base unit code or name from list_units, e.g. unit")
    ],
    reorder_point: Annotated[Decimal, Field(description="Reorder point in base units")] = Decimal(
        0
    ),
    name_en: str | None = None,
    barcode: Annotated[str | None, Field(description="8 to 14 digits")] = None,
    safety_stock: Annotated[Decimal, Field(description="Safety stock in base units")] = Decimal(0),
    tracks_lots: Annotated[
        bool, Field(description="true = the item is tracked by lot number")
    ] = False,
    sector_tags: Annotated[list[str] | None, Field(description="Sector tags, free words")] = None,
) -> dict[str, Any]:
    """Create a NEW catalog item (יצירת פריט). Search first: never create an item that exists. Needs approval."""
    validate_reorder_point(reorder_point)
    validate_reorder_point(safety_stock, "safety_stock")
    validate_barcode(barcode)
    client = client_from_request()
    try:
        r = _resolver(client)
        cat = await r.category(category)
        uom = await r.base_uom(base_unit)
    except BackendError as exc:
        return _failed(exc)
    body: dict[str, Any] = {
        "sku": sku,
        "name_he": name_he,
        "category_id": str(cat["id"]),
        "base_uom_code": str(uom["code"]),
        "display_uom_code": str(uom["code"]),
        "reorder_point": dec_str(reorder_point),
    }
    if name_en is not None:
        body["name_en"] = name_en
    body.update(
        item_extras(barcode, safety_stock, tracks_lots=tracks_lots, sector_tags=sector_tags)
    )
    if changed := _plan_changed(
        client, create_item_fingerprint(str(cat["id"]), str(uom["code"]), body)
    ):
        return changed  # the category or unit the name resolved to is not the one on the card
    try:
        item = await client.post("/api/v1/items", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["items"], item)


@mcp.tool(
    annotations=_WRITE, meta={"group": "items", "label_he": "עדכון פריט", "invalidates": ["items"]}
)
async def update_item(
    item_sku: ItemRef,
    reorder_point: Annotated[
        Decimal | None, Field(description="New reorder point, in `unit`")
    ] = None,
    safety_stock: Annotated[
        Decimal | None, Field(description="New safety stock, in `unit`")
    ] = None,
    unit: Annotated[
        str | None, Field(description="Unit of reorder_point/safety_stock. Default: base unit")
    ] = None,
    name_he: str | None = None,
    name_en: str | None = None,
    sku: Annotated[str | None, Field(description="NEW sku (renames the item)")] = None,
    barcode: str | None = None,
    lead_time_days: int | None = None,
    is_active: Annotated[
        bool | None, Field(description="false = deactivate (irreversible from chat)")
    ] = None,
    category: Annotated[
        str | None, Field(description="New category slug or name from list_categories")
    ] = None,
    tracks_lots: bool | None = None,
    sector_tags: Annotated[list[str] | None, Field(description="Replaces the sector tags")] = None,
) -> dict[str, Any]:
    """Change fields of an existing item (עדכון פריט, נקודת הזמנה, השבתת פריט = is_active false). Only pass fields to change. Needs approval."""
    client = client_from_request()
    try:
        r = _resolver(client)
        found = await r.item(item_sku)
        body = await r.plan_item_changes(
            found,
            reorder_point,
            safety_stock,
            unit,
            name_he,
            name_en,
            sku,
            barcode,
            lead_time_days,
            is_active,
            category=category,
            tracks_lots=tracks_lots,
            sector_tags=sector_tags,
        )
    except BackendError as exc:
        return _failed(exc)
    if changed := _plan_changed(client, item_changes_fingerprint(found, body)):
        return changed
    body["version"] = _bound_version(client, UUID(str(found["id"])))
    try:
        updated = await client.patch(f"/api/v1/items/{found['id']}", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["items"], updated, doc_id=str(found["id"]))


@mcp.tool(
    annotations=_WRITE, meta={"group": "items", "label_he": "פרסום פריט", "invalidates": ["items"]}
)
async def publish_item(item_sku: ItemRef) -> dict[str, Any]:
    """Publish an item in the catalog (פרסום פריט). Needs approval."""
    return await _item_toggle(item_sku, "publish")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "items", "label_he": "הסרת פרסום פריט", "invalidates": ["items"]},
)
async def unpublish_item(item_sku: ItemRef) -> dict[str, Any]:
    """Take an item off the published catalog (הסרת פרסום); not deactivation (השבתה: update_item). Needs approval."""
    return await _item_toggle(item_sku, "unpublish")


async def _item_toggle(ref: str, action: str) -> dict[str, Any]:
    client = client_from_request()
    try:
        found = await _resolver(client).item(ref)
        if changed := _plan_changed(
            client,
            fingerprint(tool="publication", item=str(found["id"]), publish=action == "publish"),
        ):
            return changed
        item = await client.post(f"/api/v1/items/{found['id']}/{action}", None, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["items"], item, doc_id=str(found["id"]))


# --- stock documents ---------------------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={
        "group": "stock",
        "label_he": "התאמת מלאי",
        "invalidates": ["stock", "documents", "items"],
    },
)
async def adjust_stock(
    item_sku: ItemRef,
    action: Annotated[
        Action,
        Field(
            description="add = increase stock, remove = decrease stock, "
            "set_to = ONLY when the user states the new total ('there are 30'); 'N more/fewer' is add/remove"
        ),
    ],
    quantity: Annotated[
        Decimal,
        Field(
            description=(
                "The number the user said, positive, in `unit`, never converted: "
                "'one carton' is 1 even when a carton holds 60 units"
            )
        ),
    ],
    reason_code: Annotated[
        str,
        Field(
            description="shrinkage (פחת), damage (נזק), count_error (טעות ספירה), "
            "typing_error (טעות הקלדה), samples (דוגמאות), other (אחר, needs note)"
        ),
    ],
    unit: UnitRef = None,
    note: str | None = None,
) -> dict[str, Any]:
    """Adjust stock of ONE item (התאמת מלאי): add/remove a quantity or set the counted total.
    Convert nothing yourself: pass the user's quantity and unit as spoken. Needs approval."""
    client = client_from_request()
    try:
        plan = await _resolver(client).plan_adjustment(
            item_sku, action, quantity, unit, reason_code, note
        )
    except BackendError as exc:
        return _failed(exc)
    if (changed := _plan_changed(client, plan.fingerprint())) is not None:
        return changed
    body: dict[str, Any] = {
        "reason_code": plan.reason["code"],
        "lines": [
            {
                "item_id": str(plan.item["id"]),
                "qty": dec_str(plan.delta_base),
                "uom_code": plan.base_unit,
            }
        ],
    }
    if note is not None:
        body["notes"] = note
    out = await _create_and_maybe_post(
        client,
        "/api/v1/adjustments",
        body,
        post=True,
        posted_invalidates=["stock", "documents", "items"],
    )
    out["applied"] = _adjust_summary(plan)
    return out


def _adjust_summary(plan: AdjustPlan) -> str:
    return (
        f"{plan.item['sku']}: {dec_str(plan.on_hand)} -> {dec_str(plan.after)} {plan.base_unit} "
        f"(change {dec_str(plan.delta_base)})"
    )


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "receipts", "label_he": "יצירת קבלה", "invalidates": ["stock", "documents"]},
)
async def create_receipt(
    supplier_id: PartnerRef,
    lines: Lines,
    post: Annotated[bool, Field(description="true = also add to stock")] = False,
    notes: Notes = None,
    external_ref: ExternalRef = None,
    occurred_on: OccurredOn = None,
) -> dict[str, Any]:
    """Create a goods receipt from a supplier (קבלת סחורה). post=false saves a draft (user said open/prepare), post=true also adds to stock (user said record/register/תרשום). Needs approval."""
    client = client_from_request()
    try:
        r = _resolver(client)
        partner = await r.partner("supplier", supplier_id)
        planned = await r.plan_lines(lines)
        meta = doc_meta(notes, external_ref, occurred_on)
        body = {"supplier_id": str(partner["id"]), "lines": _doc_lines(planned), **meta}
    except BackendError as exc:
        return _failed(exc)
    if changed := _plan_changed(
        client,
        fingerprint(
            tool="receipt", who=[str(partner["id"])], lines=lines_fingerprint(planned), **meta
        ),
    ):
        return changed
    out = await _create_and_maybe_post(
        client, "/api/v1/receipts", body, post=post, posted_invalidates=["stock", "documents"]
    )
    out["applied"] = _applied_lines(planned)
    return out


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "shipments", "label_he": "יצירת משלוח", "invalidates": ["stock", "documents"]},
)
async def create_shipment(
    customer_id: PartnerRef,
    lines: Lines,
    post: Annotated[bool, Field(description="true = also deduct from stock")] = False,
    notes: Notes = None,
    external_ref: ExternalRef = None,
    occurred_on: OccurredOn = None,
) -> dict[str, Any]:
    """Create a shipment to a customer (משלוח). post=false saves a draft (user said open/prepare), post=true also deducts from stock (user said record/register/תרשום). Needs approval."""
    client = client_from_request()
    try:
        r = _resolver(client)
        partner = await r.partner("customer", customer_id)
        planned = await r.plan_lines(lines)
        meta = doc_meta(notes, external_ref, occurred_on)
        body = {"customer_id": str(partner["id"]), "lines": _doc_lines(planned), **meta}
    except BackendError as exc:
        return _failed(exc)
    if changed := _plan_changed(
        client,
        fingerprint(
            tool="shipment", who=[str(partner["id"])], lines=lines_fingerprint(planned), **meta
        ),
    ):
        return changed
    out = await _create_and_maybe_post(
        client, "/api/v1/shipments", body, post=post, posted_invalidates=["stock", "documents"]
    )
    out["applied"] = _applied_lines(planned)
    return out


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "transfers", "label_he": "יצירת העברה", "invalidates": ["stock", "documents"]},
)
async def create_transfer(
    from_location: Annotated[
        str, Field(description="Source location name or code from list_locations")
    ],
    to_location: Annotated[
        str, Field(description="Target location name or code from list_locations")
    ],
    lines: Lines,
    post: bool = False,
    notes: Notes = None,
    occurred_on: OccurredOn = None,
) -> dict[str, Any]:
    """Move stock between two locations (העברה בין מיקומים), same locations for all lines. Needs approval."""
    client = client_from_request()
    try:
        r = _resolver(client)
        source = await r.location(from_location)
        target = await r.location(to_location)
        planned = await r.plan_lines(lines)
        meta = doc_meta(notes, None, occurred_on)
        body = {
            "lines": _doc_lines(
                planned,
                {"location_from_id": str(source["id"]), "location_to_id": str(target["id"])},
            ),
            **meta,
        }
    except BackendError as exc:
        return _failed(exc)
    if changed := _plan_changed(
        client,
        fingerprint(
            tool="transfer",
            who=[str(source["id"]), str(target["id"])],
            lines=lines_fingerprint(planned),
            **meta,
        ),
    ):
        return changed
    out = await _create_and_maybe_post(
        client, "/api/v1/transfers", body, post=post, posted_invalidates=["stock", "documents"]
    )
    out["applied"] = _applied_lines(planned)
    return out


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
    meta={"group": "doc_admin", "label_he": "אישור מסמך", "invalidates": ["stock", "documents"]},
)
async def approve_document(document_id: UUID) -> dict[str, Any]:
    """Approve a draft document (אישור מסמך). Needs approval."""
    return await _document_command(document_id, "approve", versioned=True)


@mcp.tool(
    annotations=_WRITE,
    meta={
        "group": "doc_admin",
        "label_he": "רישום מסמך",
        "irreversible": True,
        "invalidates": ["stock", "documents"],
    },
)
async def post_document(document_id: UUID) -> dict[str, Any]:
    """Post a document and update stock (רישום מסמך). Needs approval."""
    return await _document_command(document_id, "post", versioned=True)


@mcp.tool(
    annotations=_WRITE,
    meta={
        "group": "doc_admin",
        "label_he": "ביטול מסמך",
        "irreversible": True,
        "invalidates": ["stock", "documents"],
    },
)
async def cancel_document(document_id: UUID) -> dict[str, Any]:
    """Cancel a document that is not posted yet (ביטול מסמך). Needs approval."""
    return await _document_command(document_id, "cancel", versioned=True)


@mcp.tool(
    annotations=_WRITE,
    meta={
        "group": "doc_admin",
        "label_he": "היפוך מסמך",
        "irreversible": True,
        "invalidates": ["stock", "documents"],
    },
)
async def reverse_document(document_id: UUID) -> dict[str, Any]:
    """Reverse a posted document with a correcting document (היפוך מסמך). Needs approval."""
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


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "partners", "label_he": "יצירת לקוח", "invalidates": ["partners"]},
)
async def create_customer(
    name: str,
    kind: Annotated[CustomerKind, Field(description="Customer sector")],
    tax_id: str | None = None,
    contact_name: str | None = None,
    phone: str | None = None,
    email: str | None = None,
    allow_similar: Annotated[
        bool,
        Field(
            description="true only after the user confirmed a new customer despite a similar one"
        ),
    ] = False,
) -> dict[str, Any]:
    """Create a NEW customer (יצירת לקוח). ONLY when the user asked to add a new one: first search_partners; if it exists use it. Needs approval."""
    client = client_from_request()
    try:
        await _resolver(client).ensure_not_duplicate("customer", name, allow_similar=allow_similar)
    except BackendError as exc:
        return _failed(exc)
    if changed := _plan_changed(
        client,
        partner_fingerprint(
            "create_customer",
            name=name,
            kind=kind,
            tax_id=tax_id,
            contact_name=contact_name,
            phone=phone,
            email=email,
        ),
    ):
        return changed
    body: dict[str, Any] = {"name": name, "kind": kind}
    if tax_id is not None:
        body["tax_id"] = tax_id
    contacts = _contacts(name, contact_name, phone, email)
    if contacts:
        body["contacts"] = contacts
    try:
        customer = await client.post("/api/v1/customers", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["partners"], customer)


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "partners", "label_he": "יצירת ספק", "invalidates": ["partners"]},
)
async def create_supplier(
    name: str,
    contact_name: str | None = None,
    phone: str | None = None,
    email: str | None = None,
    allow_similar: Annotated[
        bool,
        Field(
            description="true only after the user confirmed a new supplier despite a similar one"
        ),
    ] = False,
) -> dict[str, Any]:
    """Create a NEW supplier (יצירת ספק). ONLY when the user asked to add a new one: first search_partners; if it exists use it. Needs approval."""
    client = client_from_request()
    try:
        await _resolver(client).ensure_not_duplicate("supplier", name, allow_similar=allow_similar)
    except BackendError as exc:
        return _failed(exc)
    if changed := _plan_changed(
        client,
        partner_fingerprint(
            "create_supplier",
            name=name,
            contact_name=contact_name,
            phone=phone,
            email=email,
        ),
    ):
        return changed
    body: dict[str, Any] = {"name": name}
    contacts = _contacts(name, contact_name, phone, email)
    if contacts:
        body["contacts"] = contacts
    try:
        supplier = await client.post("/api/v1/suppliers", body, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["partners"], supplier)


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "partner_info", "label_he": "הוספת הערה", "invalidates": ["partners"]},
)
async def add_partner_note(
    kind: PartnerKind,
    partner_id: PartnerRef,
    body: Annotated[str, Field(description="Note text, up to 2000 chars")],
) -> dict[str, Any]:
    """Add a note to an existing customer or supplier (הוספת הערה). Needs approval."""
    validate_note_body(body)
    client = client_from_request()
    try:
        found = await _resolver(client).partner(kind, partner_id)
        if changed := _plan_changed(
            client, fingerprint(tool="note", kind=kind, partner=str(found["id"]))
        ):
            return changed
        note = await client.post(f"/api/v1/{kind}s/{found['id']}/notes", {"body": body}, step=0)
    except BackendError as exc:
        return _failed(exc)
    return _result(["partners"], note)
