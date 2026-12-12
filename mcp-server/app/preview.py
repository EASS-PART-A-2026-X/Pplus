# ruff: noqa: RUF001  (Hebrew copy: ruff mistakes Hebrew letters for look-alike Latin ones)
"""Internal deterministic previews for the approval-gated write tools (not MCP tools).

Before the user approves a write tool, ai-service POSTs the model's arguments here. The reply is a
fixed Hebrew/English description of exactly what will change, plus the entity versions to bind
(the write tools later read them from the execution context, never from the model). Everything
is read-only: only ``GET`` calls reach the backend. Copy is fixed strings plus looked-up names and
numbers; the only model-supplied text shown is user-entered values, quoted.
"""

from __future__ import annotations

import hmac
import inspect
import json
import re
from collections.abc import Awaitable, Callable
from decimal import Decimal, InvalidOperation
from http import HTTPStatus
from typing import Any, get_type_hints
from urllib.parse import quote

import httpx
from fastmcp.exceptions import ToolError
from pydantic import BaseModel, ConfigDict, ValidationError, create_model
from starlette.requests import Request
from starlette.responses import JSONResponse

from app.backend import BackendClient, BackendError, _shared_http
from app.settings import get_settings
from app.validation import (
    LineArg,
    dec_str,
    validate_delta,
    validate_lines,
    validate_note_body,
    validate_reorder_point,
)

# Same pattern as the backend's UomCode (catalog/schemas.py): keeps model text out of URL paths.
_UOM_CODE = re.compile(r"^[a-z_]{1,16}$")
CONFIRM = "אשר"
CONFIRM_POST = "אישור ורישום"

_KIND_HE = {
    "receipt": "קבלה",
    "shipment": "משלוח",
    "adjustment": "התאמה",
    "transfer": "העברה",
}
_KIND_EN = {k: k for k in _KIND_HE}
_STATUS_HE = {"draft": "טיוטה", "approved": "מאושר", "posted": "נרשם", "cancelled": "בוטל"}
_PARTNER_HE = {"customer": "לקוח", "supplier": "ספק"}
_ITEM_FIELDS_HE = {
    "sku": 'מק"ט',
    "name_he": "שם בעברית",
    "name_en": "שם באנגלית",
    "category_id": "קטגוריה",
    "display_uom_code": "יחידת תצוגה",
    "barcode": "ברקוד",
    "reorder_point": "נקודת הזמנה",
    "safety_stock": "מלאי ביטחון",
    "lead_time_days": "זמן אספקה (ימים)",
    "is_active": "פעיל",
}
_YES_NO = {True: "כן", False: "לא"}
_CUSTOMER_KIND_HE = {
    "municipality": "רשות מקומית",
    "healthcare": "בריאות",
    "landscaping": "גינון",
    "institution": "מוסד",
    "other": "אחר",
}
_TEXT_FIELDS = {"sku", "name_he", "name_en", "display_uom_code", "barcode"}


class PreviewLine(BaseModel):
    label_he: str
    before: str | None = None
    after: str | None = None


class Preview(BaseModel):
    title_he: str
    title_en: str
    lines: list[PreviewLine]
    bound_versions: dict[str, int]
    invalidates: list[str]
    confirm_label_he: str


class PreviewRequest(BaseModel):
    tool: str
    args: dict[str, Any]


class PreviewError(Exception):
    """A preview that must not become a card; carries the HTTP reply."""

    def __init__(self, status: int, code: str, message_he: str) -> None:
        super().__init__(f"{code}: {message_he}")
        self.status = status
        self.code = code
        self.message_he = message_he


def _invalid(message_he: str) -> PreviewError:
    return PreviewError(422, "validation.failed", message_he)


def _quote(value: str) -> str:
    return f'"{value}"'


def _num(value: Any) -> str:
    return dec_str(Decimal(str(value)))


def _qty(value: Decimal, uom: str) -> str:
    return f"{dec_str(value)} {uom}"


def _doc_number(doc: dict[str, Any]) -> str:
    number = doc.get("display_number") or doc.get("number")
    return str(number) if number else "טיוטה"


# --- lookups (GET only) --------------------------------------------------------------------


class _Lookup:
    """Per-request memo so a document with repeated items reads each item once."""

    def __init__(self, backend: BackendClient) -> None:
        self.backend = backend
        self._items: dict[str, dict[str, Any]] = {}
        self._uoms: dict[str, dict[str, Any]] = {}

    async def item(self, item_id: Any) -> dict[str, Any]:
        key = str(item_id)
        if key not in self._items:
            self._items[key] = await self.backend.get(f"/api/v1/items/{key}")
        return self._items[key]

    async def partner(self, kind: str, partner_id: Any) -> dict[str, Any]:
        return await self.backend.get(f"/api/v1/{kind}s/{partner_id}")  # type: ignore[no-any-return]

    async def document(self, document_id: Any) -> dict[str, Any]:
        return await self.backend.get(f"/api/v1/documents/{document_id}")  # type: ignore[no-any-return]

    async def by_id(self, path: str, label: str) -> dict[str, Any]:
        """Read one entity by its own endpoint; a 404 means the id does not resolve."""
        try:
            return await self.backend.get(path)  # type: ignore[no-any-return]
        except BackendError as exc:
            if exc.status == HTTPStatus.NOT_FOUND:
                raise PreviewError(422, "not_found", f"{label} לא נמצא") from exc
            raise

    async def uom(self, code: str) -> dict[str, Any]:
        if not _UOM_CODE.fullmatch(code):
            raise _invalid("קוד יחידת המידה אינו תקין")
        if code not in self._uoms:
            path = f"/api/v1/uoms/{quote(code, safe='')}"
            self._uoms[code] = await self.by_id(path, "יחידת המידה")
        return self._uoms[code]

    async def uom_name(self, code: str) -> str:
        return str((await self.uom(code))["name_he"])

    async def item_uom(
        self, item: dict[str, Any], code: str | None, *, countable: bool = True
    ) -> str:
        """Hebrew name of ``code`` (default: the base unit), which the item must really have."""
        base = str(item["base_uom_code"])
        chosen = code or base
        if chosen != base:
            units = await self.backend.get(f"/api/v1/items/{item['id']}/units")
            if chosen not in {str(u["uom_code"]) for u in units}:
                raise PreviewError(422, "not_found", "יחידת המידה אינה קיימת בפריט")
        row = await self.uom(chosen)
        if countable and row.get("is_weight"):
            raise _invalid("יחידת משקל אינה ניתנת לספירה במסמך")
        return str(row["name_he"])

    async def reason(self, code: str) -> dict[str, Any]:
        page = await self.backend.get("/api/v1/adjustment-reasons")
        for row in page["items"]:
            if row["code"] == code and row.get("is_active", True):
                return row  # type: ignore[no-any-return]
        raise PreviewError(422, "not_found", "סיבת ההתאמה לא נמצאה")

    async def approval_required(self) -> bool:
        rules = await self.backend.get("/api/v1/tenant/rules")
        return bool(rules.get("require_approval_before_post"))


async def _doc_lines(lookup: _Lookup, lines: list[LineArg]) -> list[PreviewLine]:
    out = []
    for line in lines:
        item = await lookup.item(line.item_id)
        uom = await lookup.item_uom(item, line.uom_code)
        out.append(PreviewLine(label_he=str(item["name_he"]), after=_qty(line.qty, uom)))
    return out


def _version(entity: dict[str, Any]) -> int:
    return int(entity["version"])


# --- builders ------------------------------------------------------------------------------

Builder = Callable[[Any, _Lookup], Awaitable[Preview]]
PREVIEW_BUILDERS: dict[str, Builder] = {}


def _builder(name: str) -> Callable[[Builder], Builder]:
    def register(fn: Builder) -> Builder:
        PREVIEW_BUILDERS[name] = fn
        return fn

    return register


def _preview(
    title_he: str,
    title_en: str,
    lines: list[PreviewLine],
    *,
    invalidates: list[str],
    bound: dict[str, int] | None = None,
    confirm: str = CONFIRM,
) -> Preview:
    return Preview(
        title_he=title_he,
        title_en=title_en,
        lines=lines,
        bound_versions=bound or {},
        invalidates=invalidates,
        confirm_label_he=confirm,
    )


@_builder("create_item")
async def _create_item(a: Any, lookup: _Lookup) -> Preview:
    validate_reorder_point(a.reorder_point)
    category = await lookup.by_id(f"/api/v1/categories/{a.category_id}", "הקטגוריה")
    base_uom = await lookup.uom_name(a.base_uom_code)
    if a.display_uom_code not in (None, a.base_uom_code):
        raise _invalid("יחידת התצוגה חייבת להיות יחידת הבסיס בעת יצירת פריט")
    lines = [
        PreviewLine(label_he="שם", after=_quote(a.name_he)),
        PreviewLine(label_he='מק"ט', after=_quote(a.sku)),
        PreviewLine(label_he="קטגוריה", after=str(category["name_he"])),
        PreviewLine(label_he="יחידת בסיס", after=base_uom),
        PreviewLine(label_he="יחידת תצוגה", after=base_uom),
        PreviewLine(label_he="נקודת הזמנה", after=dec_str(a.reorder_point)),
    ]
    if a.name_en is not None:
        lines.insert(1, PreviewLine(label_he="שם באנגלית", after=_quote(a.name_en)))
    return _preview(
        f"יצירת פריט: {_quote(a.name_he)}",
        f"Create item: {_quote(a.name_he)}",
        lines,
        invalidates=["items"],
    )


async def _category_change(lookup: _Lookup, old: Any, new: Any) -> tuple[str | None, str | None]:
    after = None
    if new is not None:
        after = str((await lookup.by_id(f"/api/v1/categories/{new}", "הקטגוריה"))["name_he"])
    before = None
    if old is not None:
        before = str((await lookup.by_id(f"/api/v1/categories/{old}", "הקטגוריה"))["name_he"])
    return before, after


@_builder("update_item")
async def _update_item(a: Any, lookup: _Lookup) -> Preview:
    changes = a.fields.model_dump(exclude_unset=True)
    for name in ("reorder_point", "safety_stock"):
        if changes.get(name) is not None:
            validate_reorder_point(changes[name], name)
    if not changes:
        raise _invalid("לא צוינו שדות לעדכון")
    item = await lookup.item(a.item_id)
    lines = []
    for field, new in changes.items():
        old = item.get(field)
        if field == "category_id":
            before, after = await _category_change(lookup, old, new)
        elif field == "display_uom_code":
            before = await lookup.uom_name(str(old)) if old is not None else None
            after = await lookup.item_uom(item, new, countable=False) if new is not None else None
        elif field == "is_active":
            before = None if old is None else _YES_NO[bool(old)]
            after = None if new is None else _YES_NO[bool(new)]
        elif field in _TEXT_FIELDS:
            before = _quote(str(old)) if old is not None else None
            after = _quote(str(new)) if new is not None else None
        elif isinstance(new, Decimal):
            before = _num(old) if old is not None else None
            after = dec_str(new)
        else:
            before = None if old is None else str(old)
            after = None if new is None else str(new)
        lines.append(PreviewLine(label_he=_ITEM_FIELDS_HE[field], before=before, after=after))
    name = _quote(str(item["name_he"]))
    return _preview(
        f"עדכון פריט: {name}",
        f"Update item: {name}",
        lines,
        invalidates=["items"],
        bound={str(a.item_id): _version(item)},
    )


async def _publication(a: Any, lookup: _Lookup, *, publish: bool) -> Preview:
    item = await lookup.item(a.item_id)
    name = _quote(str(item["name_he"]))
    now, then = ("בקטלוג", "לא בקטלוג")
    state_before, state_after = (then, now) if publish else (now, then)
    return _preview(
        f"{'פרסום' if publish else 'הסרת פרסום'} פריט: {name}",
        f"{'Publish' if publish else 'Unpublish'} item: {name}",
        [PreviewLine(label_he=f"{name} - סטטוס פרסום", before=state_before, after=state_after)],
        invalidates=["items"],
    )


@_builder("publish_item")
async def _publish_item(a: Any, lookup: _Lookup) -> Preview:
    return await _publication(a, lookup, publish=True)


@_builder("unpublish_item")
async def _unpublish_item(a: Any, lookup: _Lookup) -> Preview:
    return await _publication(a, lookup, publish=False)


@_builder("adjust_stock")
async def _adjust_stock(a: Any, lookup: _Lookup) -> Preview:
    validate_delta(a.delta)
    item = await lookup.item(a.item_id)
    name = _quote(str(item["name_he"]))
    uom = await lookup.item_uom(item, None)
    reason = await lookup.reason(a.reason_code)
    if reason.get("requires_note") and not (a.note and a.note.strip()):
        raise _invalid("סיבת ההתאמה הזו דורשת הערה")
    on_hand = Decimal(str((item.get("stat") or {}).get("on_hand", "0")))
    lines = [
        PreviewLine(
            label_he=f"מלאי {name}",
            before=_qty(on_hand, uom),
            after=_qty(on_hand + a.delta, uom),
        ),
        PreviewLine(label_he="סיבה", after=str(reason["name_he"])),
    ]
    if a.note is not None:
        lines.append(PreviewLine(label_he="הערה", after=_quote(a.note)))
    approve = await lookup.approval_required()
    return _preview(
        f"התאמת מלאי: {name}",
        f"Adjust stock: {name}",
        lines,
        invalidates=["stock", "documents", "items"],
        confirm=CONFIRM_POST if approve else CONFIRM,
    )


async def _stock_document(
    lookup: _Lookup,
    *,
    kind: str,
    partner: tuple[str, str] | None,
    lines: list[LineArg],
    post: bool,
    extra: list[PreviewLine] | None = None,
) -> Preview:
    validate_lines(lines)
    out: list[PreviewLine] = list(extra or [])
    if partner is not None:
        out.append(PreviewLine(label_he=_PARTNER_HE[partner[0]], after=partner[1]))
    out.extend(await _doc_lines(lookup, lines))
    out.append(
        PreviewLine(label_he="סטטוס", after="יירשם וישפיע על המלאי" if post else "יישמר כטיוטה")
    )
    confirm = CONFIRM_POST if post and await lookup.approval_required() else CONFIRM
    return _preview(
        f"יצירת {_KIND_HE[kind]}",
        f"Create {_KIND_EN[kind]}",
        out,
        invalidates=["stock", "documents"] if post else ["documents"],
        confirm=confirm,
    )


@_builder("create_receipt")
async def _create_receipt(a: Any, lookup: _Lookup) -> Preview:
    validate_lines(a.lines)
    supplier = await lookup.partner("supplier", a.supplier_id)
    return await _stock_document(
        lookup,
        kind="receipt",
        partner=("supplier", str(supplier["name"])),
        lines=a.lines,
        post=a.post,
    )


@_builder("create_shipment")
async def _create_shipment(a: Any, lookup: _Lookup) -> Preview:
    validate_lines(a.lines)
    customer = await lookup.partner("customer", a.customer_id)
    return await _stock_document(
        lookup,
        kind="shipment",
        partner=("customer", str(customer["name"])),
        lines=a.lines,
        post=a.post,
    )


@_builder("create_transfer")
async def _create_transfer(a: Any, lookup: _Lookup) -> Preview:
    validate_lines(a.lines)
    source = await lookup.by_id(f"/api/v1/locations/{a.from_location_id}", "מיקום המקור")
    target = await lookup.by_id(f"/api/v1/locations/{a.to_location_id}", "מיקום היעד")
    return await _stock_document(
        lookup,
        kind="transfer",
        partner=None,
        lines=a.lines,
        post=a.post,
        extra=[
            PreviewLine(label_he="ממיקום", after=str(source["name"])),
            PreviewLine(label_he="למיקום", after=str(target["name"])),
        ],
    )


async def _document_command(
    a: Any, lookup: _Lookup, *, verb_he: str, verb_en: str, after: str, versioned: bool
) -> Preview:
    doc = await lookup.document(a.document_id)
    kind = str(doc["kind"])
    label = f"{_KIND_HE.get(kind, kind)} {_doc_number(doc)}"
    status = str(doc["status"])
    return _preview(
        f"{verb_he}: {label}",
        f"{verb_en}: {_KIND_EN.get(kind, kind)} {_doc_number(doc)}",
        [PreviewLine(label_he=label, before=_STATUS_HE.get(status, status), after=after)],
        invalidates=["stock", "documents"],
        bound={str(a.document_id): _version(doc)} if versioned else None,
    )


@_builder("approve_document")
async def _approve_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a, lookup, verb_he="אישור מסמך", verb_en="Approve document", after="מאושר", versioned=True
    )


@_builder("post_document")
async def _post_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a, lookup, verb_he="רישום מסמך", verb_en="Post document", after="נרשם", versioned=True
    )


@_builder("cancel_document")
async def _cancel_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a, lookup, verb_he="ביטול מסמך", verb_en="Cancel document", after="בוטל", versioned=True
    )


@_builder("reverse_document")
async def _reverse_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a,
        lookup,
        verb_he="היפוך מסמך",
        verb_en="Reverse document",
        after="יופק מסמך מתקן",
        versioned=False,
    )


def _partner_lines(a: Any, extra_kind: str | None) -> list[PreviewLine]:
    lines = [PreviewLine(label_he="שם", after=_quote(a.name))]
    if extra_kind is not None:
        lines.append(PreviewLine(label_he="סוג", after=extra_kind))
    for label, value in (
        ("איש קשר", getattr(a, "contact_name", None)),
        ("טלפון", getattr(a, "phone", None)),
        ("אימייל", getattr(a, "email", None)),
        ("ח.פ./ע.מ.", getattr(a, "tax_id", None)),
    ):
        if value is not None:
            lines.append(PreviewLine(label_he=label, after=_quote(value)))
    return lines


@_builder("create_customer")
async def _create_customer(a: Any, _lookup: _Lookup) -> Preview:
    return _preview(
        f"יצירת לקוח: {_quote(a.name)}",
        f"Create customer: {_quote(a.name)}",
        _partner_lines(a, _CUSTOMER_KIND_HE[a.kind]),
        invalidates=["partners"],
    )


@_builder("create_supplier")
async def _create_supplier(a: Any, _lookup: _Lookup) -> Preview:
    return _preview(
        f"יצירת ספק: {_quote(a.name)}",
        f"Create supplier: {_quote(a.name)}",
        _partner_lines(a, None),
        invalidates=["partners"],
    )


@_builder("add_partner_note")
async def _add_partner_note(a: Any, lookup: _Lookup) -> Preview:
    validate_note_body(a.body)
    partner = await lookup.partner(a.kind, a.partner_id)
    name = _quote(str(partner["name"]))
    kind_he = _PARTNER_HE[a.kind]
    return _preview(
        f"הוספת הערה ל{kind_he}: {name}",
        f"Add a note to {a.kind}: {name}",
        [PreviewLine(label_he=f"הערה ל{kind_he} {name}", after=_quote(a.body))],
        invalidates=["partners"],
    )


# --- argument validation -------------------------------------------------------------------

_ARG_MODELS: dict[str, type[BaseModel]] = {}


def _arg_model(name: str, fn: Callable[..., Any]) -> type[BaseModel]:
    """A strict model derived from the tool's own signature, so the two cannot drift."""
    if name not in _ARG_MODELS:
        hints = get_type_hints(fn)
        fields: dict[str, Any] = {}
        for pname, param in inspect.signature(fn).parameters.items():
            default = ... if param.default is inspect.Parameter.empty else param.default
            fields[pname] = (hints[pname], default)
        _ARG_MODELS[name] = create_model(
            f"{name}_args", __config__=ConfigDict(extra="forbid"), **fields
        )
    return _ARG_MODELS[name]


def _message_from_tool_error(exc: ToolError) -> str:
    text = str(exc).removeprefix("validation.failed:").strip()
    return text.split(" / ", 1)[0]


async def build_preview(tool: str, args: dict[str, Any], backend: BackendClient) -> Preview:
    """Validate ``args`` against the tool's signature, then describe the change (GET only)."""
    from app.main import mcp  # noqa: PLC0415  (main imports this module to mount the route)

    builder = PREVIEW_BUILDERS.get(tool)
    registered = (await mcp.get_tools()).get(tool)
    if builder is None or registered is None:
        raise _invalid(f"כלי לא מוכר: {tool}")
    try:
        parsed = _arg_model(tool, registered.fn).model_validate(args)  # type: ignore[attr-defined]
    except ValidationError as exc:
        fields = ", ".join(
            sorted({".".join(str(p) for p in e["loc"]) or "args" for e in exc.errors()})
        )
        raise _invalid(f"הארגומנטים אינם תקינים: {fields}") from exc
    try:
        return await builder(parsed, _Lookup(backend))
    except ToolError as exc:
        raise _invalid(_message_from_tool_error(exc)) from exc


# --- HTTP route ----------------------------------------------------------------------------


def _http() -> httpx.AsyncClient:
    return _shared_http()


def _problem(status: int, code: str, message_he: str) -> JSONResponse:
    return JSONResponse({"code": code, "message_he": message_he}, status_code=status)


def _secret_ok(request: Request) -> bool:
    configured = get_settings().preview_secret.get_secret_value()
    given = request.headers.get("x-preview-secret", "")
    if not configured:
        return False
    return hmac.compare_digest(given.encode(), configured.encode())


async def _read_request(request: Request) -> PreviewRequest:
    try:
        return PreviewRequest.model_validate(json.loads(await request.body()))
    except (ValueError, ValidationError) as exc:
        raise _invalid("גוף הבקשה אינו תקין") from exc


def _backend_problem(exc: BackendError) -> JSONResponse:
    if exc.status == HTTPStatus.NOT_FOUND:
        return _problem(422, "not_found", exc.message_he)
    if exc.status >= HTTPStatus.INTERNAL_SERVER_ERROR:
        return _problem(503, "backend.unavailable", exc.message_he)
    return _problem(422, exc.code, exc.message_he)


async def _respond(request: Request, token: str) -> JSONResponse:
    try:
        body = await _read_request(request)
        result = await build_preview(body.tool, body.args, BackendClient(_http(), token, None))
    except PreviewError as exc:
        return _problem(exc.status, exc.code, exc.message_he)
    except BackendError as exc:
        return _backend_problem(exc)
    except InvalidOperation:
        return _problem(422, "validation.failed", "ערך מספרי אינו תקין")
    except (httpx.HTTPError, json.JSONDecodeError):
        return _problem(503, "backend.unavailable", "השרת לא הגיב")
    return JSONResponse(result.model_dump())


async def preview_route(request: Request) -> JSONResponse:
    if not _secret_ok(request):
        return _problem(403, "preview.forbidden", "אין הרשאה")
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        return _problem(401, "auth.missing_token", "חסר אסימון הרשאה")
    return await _respond(request, token)
