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
from collections.abc import Awaitable, Callable
from decimal import Decimal, InvalidOperation
from http import HTTPStatus
from typing import Any, get_type_hints

import httpx
from fastmcp.exceptions import ToolError
from fastmcp.tools import FunctionTool
from pydantic import BaseModel, ConfigDict, ValidationError, create_model
from starlette.requests import Request
from starlette.responses import JSONResponse

from app.backend import BackendClient, BackendError, _shared_http
from app.resolve import (
    PLAN_KEY,
    PlannedLine,
    Resolver,
    create_item_fingerprint,
    fingerprint,
    item_changes_fingerprint,
    lines_fingerprint,
    partner_fingerprint,
)
from app.settings import get_settings
from app.telemetry import TRACEPARENT_HEADER, get_traceparent, parse_traceparent
from app.validation import (
    SEARCH_FIRST_CODE,
    LineArg,
    SearchFirstError,
    dec_str,
    doc_meta,
    item_extras,
    validate_barcode,
    validate_lines,
    validate_note_body,
    validate_reorder_point,
)

CONFIRM = "אשר"
CONFIRM_POST = "אישור ורישום"
CONFIRM_DANGER = "אישור פעולה בלתי הפיכה"
DANGER_LABEL = "אזהרה"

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
    "tracks_lots": "מעקב אצוות",
    "sector_tags": "תגיות מגזר",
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
    # An irreversible action: the card shows a bilingual warning line and a danger-styled confirm.
    danger: bool = False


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
    """The backend client plus the two lookups every card needs besides the resolver."""

    def __init__(self, backend: BackendClient) -> None:
        self.backend = backend

    async def document(self, document_id: Any) -> dict[str, Any]:
        return await self.backend.get(f"/api/v1/documents/{document_id}")  # type: ignore[no-any-return]

    async def approval_required(self) -> bool:
        rules = await self.backend.get("/api/v1/tenant/rules")
        return bool(rules.get("require_approval_before_post"))


def _planned_preview(planned: list[PlannedLine]) -> list[PreviewLine]:
    out = []
    for p in planned:
        text = _qty(p.qty, p.unit.name_he)
        if p.unit.code != p.base_unit:
            text += f" (= {_qty(p.qty_base, p.base_unit)})"
        out.append(PreviewLine(label_he=str(p.item["name_he"]), after=text))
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
    danger: tuple[str, str] | None = None,
) -> Preview:
    """``danger`` = (Hebrew, English) sentence naming the irreversible effect (a danger card)."""
    out = list(lines)
    if danger is not None:
        out.append(PreviewLine(label_he=DANGER_LABEL, after=f"{danger[0]} / {danger[1]}"))
        confirm = CONFIRM_DANGER
    return Preview(
        title_he=title_he,
        title_en=title_en,
        lines=out,
        bound_versions=bound or {},
        invalidates=invalidates,
        confirm_label_he=confirm,
        danger=danger is not None,
    )


@_builder("create_item")
async def _create_item(a: Any, lookup: _Lookup) -> Preview:
    validate_reorder_point(a.reorder_point)
    validate_reorder_point(a.safety_stock, "safety_stock")
    validate_barcode(a.barcode)
    r = Resolver(lookup.backend)
    category = await r.category(a.category)
    uom = await r.base_uom(a.base_unit)
    base_uom = str(uom["name_he"])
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
    extras = item_extras(
        a.barcode, a.safety_stock, tracks_lots=a.tracks_lots, sector_tags=a.sector_tags
    )
    for field, value in extras.items():
        shown = _extra_item_value(field, value)
        lines.append(PreviewLine(label_he=_ITEM_FIELDS_HE[field], after=shown))
    body: dict[str, Any] = {
        "sku": a.sku,
        "name_he": a.name_he,
        "category_id": str(category["id"]),
        "base_uom_code": str(uom["code"]),
        "display_uom_code": str(uom["code"]),
        "reorder_point": dec_str(a.reorder_point),
    }
    if a.name_en is not None:
        body["name_en"] = a.name_en
    body.update(extras)
    return _preview(
        f"יצירת פריט: {_quote(a.name_he)}",
        f"Create item: {_quote(a.name_he)}",
        lines,
        invalidates=["items"],
        bound={PLAN_KEY: create_item_fingerprint(str(category["id"]), str(uom["code"]), body)},
    )


@_builder("update_item")
async def _update_item(a: Any, lookup: _Lookup) -> Preview:
    r = Resolver(lookup.backend)
    item = await r.item(a.item_sku)
    changes = await r.plan_item_changes(
        item,
        a.reorder_point,
        a.safety_stock,
        a.unit,
        a.name_he,
        a.name_en,
        a.sku,
        a.barcode,
        a.lead_time_days,
        a.is_active,
        category=a.category,
        tracks_lots=a.tracks_lots,
        sector_tags=a.sector_tags,
    )
    base = str(item["base_uom_code"])
    lines = []
    names = await _category_names(r) if "category_id" in changes else {}
    for field, new in changes.items():
        old = item.get(field)
        if field == "category_id":
            before = names.get(str(old), str(old)) if old is not None else None
            after = names.get(str(new), str(new))
        elif field == "tracks_lots":
            before = None if old is None else _YES_NO[bool(old)]
            after = _YES_NO[bool(new)]
        elif field == "sector_tags":
            before = ", ".join(old) if old else None
            after = ", ".join(new) or "-"
        elif field == "is_active":
            before = None if old is None else _YES_NO[bool(old)]
            after = _YES_NO[bool(new)]
        elif field in _TEXT_FIELDS:
            before = _quote(str(old)) if old is not None else None
            after = _quote(str(new))
        elif field in ("reorder_point", "safety_stock"):
            before = _qty(Decimal(str(old)), base) if old is not None else None
            after = _qty(Decimal(str(new)), base)
        else:
            before = None if old is None else str(old)
            after = str(new)
        lines.append(PreviewLine(label_he=_ITEM_FIELDS_HE[field], before=before, after=after))
    name = _quote(str(item["name_he"]))
    danger = None
    if changes.get("is_active") is False and item.get("is_active") is not False:
        danger = (
            "הפריט יוסתר מבחירה במסמכים חדשים; בצ׳אט זו פעולה שלא מבטלים",
            "The item will be hidden from new documents; treat this as irreversible from chat",
        )
    return _preview(
        f"עדכון פריט: {name}",
        f"Update item: {name}",
        lines,
        invalidates=["items"],
        bound={str(item["id"]): _version(item), PLAN_KEY: item_changes_fingerprint(item, changes)},
        danger=danger,
    )


def _extra_item_value(field: str, value: Any) -> str:
    if field == "barcode":
        return _quote(value)
    if field == "tracks_lots":
        return _YES_NO[bool(value)]
    if field == "sector_tags":
        return ", ".join(value) or "-"
    return str(value)


async def _category_names(r: Resolver) -> dict[str, str]:
    rows = (await r.backend.get("/api/v1/categories"))["items"]
    return {str(c["id"]): str(c["name_he"]) for c in rows}


async def _publication(a: Any, lookup: _Lookup, *, publish: bool) -> Preview:
    item = await Resolver(lookup.backend).item(a.item_sku)
    name = _quote(str(item["name_he"]))
    now, then = ("בקטלוג", "לא בקטלוג")
    state_before, state_after = (then, now) if publish else (now, then)
    return _preview(
        f"{'פרסום' if publish else 'הסרת פרסום'} פריט: {name}",
        f"{'Publish' if publish else 'Unpublish'} item: {name}",
        [PreviewLine(label_he=f"{name} - סטטוס פרסום", before=state_before, after=state_after)],
        invalidates=["items"],
        bound={PLAN_KEY: fingerprint(tool="publication", item=str(item["id"]), publish=publish)},
    )


@_builder("publish_item")
async def _publish_item(a: Any, lookup: _Lookup) -> Preview:
    return await _publication(a, lookup, publish=True)


@_builder("unpublish_item")
async def _unpublish_item(a: Any, lookup: _Lookup) -> Preview:
    return await _publication(a, lookup, publish=False)


@_builder("adjust_stock")
async def _adjust_stock(a: Any, lookup: _Lookup) -> Preview:
    plan = await Resolver(lookup.backend).plan_adjustment(
        a.item_sku, a.action, a.quantity, a.unit, a.reason_code, a.note
    )
    name = _quote(str(plan.item["name_he"]))
    base = plan.base_unit
    lines = [
        PreviewLine(
            label_he=f"מלאי {name}",
            before=_qty(plan.on_hand, base),
            after=_qty(plan.after, base),
        ),
    ]
    if plan.unit.code != base or plan.action == "set_to":
        sign = "+" if plan.delta_base > 0 else ""
        lines.append(
            PreviewLine(
                label_he="שינוי",
                after=f"{sign}{_qty(plan.delta_base, base)}"
                + (
                    f" ({_qty(plan.quantity, plan.unit.name_he)})"
                    if plan.unit.code != base and plan.action != "set_to"
                    else ""
                ),
            )
        )
    lines.append(PreviewLine(label_he="סיבה", after=str(plan.reason["name_he"])))
    if a.note is not None:
        lines.append(PreviewLine(label_he="הערה", after=_quote(a.note)))
    approve = await lookup.approval_required()
    return _preview(
        f"התאמת מלאי: {name}",
        f"Adjust stock: {name}",
        lines,
        invalidates=["stock", "documents", "items"],
        bound={PLAN_KEY: plan.fingerprint()},
        confirm=CONFIRM_POST if approve else CONFIRM,
    )


def _meta_lines(meta: dict[str, Any]) -> list[PreviewLine]:
    out = []
    if "external_ref" in meta:
        out.append(PreviewLine(label_he="מספר תעודה", after=_quote(str(meta["external_ref"]))))
    if "occurred_at" in meta:
        out.append(PreviewLine(label_he="תאריך", after=str(meta["occurred_at"])[:10]))
    if "notes" in meta:
        out.append(PreviewLine(label_he="הערות", after=_quote(str(meta["notes"]))))
    return out


async def _stock_document(
    lookup: _Lookup,
    *,
    kind: str,
    partner: tuple[str, str] | None,
    lines: list[LineArg],
    post: bool,
    identity: list[str],
    extra: list[PreviewLine] | None = None,
    meta: dict[str, Any] | None = None,
) -> Preview:
    validate_lines(lines)
    meta = meta or {}
    out: list[PreviewLine] = list(extra or [])
    if partner is not None:
        out.append(PreviewLine(label_he=_PARTNER_HE[partner[0]], after=partner[1]))
    planned = await Resolver(lookup.backend).plan_lines(lines)
    out.extend(_planned_preview(planned))
    out.extend(_meta_lines(meta))
    out.append(
        PreviewLine(label_he="סטטוס", after="יירשם וישפיע על המלאי" if post else "יישמר כטיוטה")
    )
    confirm = CONFIRM_POST if post and await lookup.approval_required() else CONFIRM
    return _preview(
        f"יצירת {_KIND_HE[kind]}",
        f"Create {_KIND_EN[kind]}",
        out,
        invalidates=["stock", "documents"] if post else ["documents"],
        bound={
            PLAN_KEY: fingerprint(
                tool=kind, who=identity, lines=lines_fingerprint(planned), **meta
            ),
        },
        confirm=confirm,
    )


@_builder("create_receipt")
async def _create_receipt(a: Any, lookup: _Lookup) -> Preview:
    validate_lines(a.lines)
    supplier = await Resolver(lookup.backend).partner("supplier", a.supplier_id)
    return await _stock_document(
        lookup,
        kind="receipt",
        partner=("supplier", str(supplier["name"])),
        lines=a.lines,
        post=a.post,
        identity=[str(supplier["id"])],
        meta=doc_meta(a.notes, a.external_ref, a.occurred_on),
    )


@_builder("create_shipment")
async def _create_shipment(a: Any, lookup: _Lookup) -> Preview:
    validate_lines(a.lines)
    customer = await Resolver(lookup.backend).partner("customer", a.customer_id)
    return await _stock_document(
        lookup,
        kind="shipment",
        partner=("customer", str(customer["name"])),
        lines=a.lines,
        post=a.post,
        identity=[str(customer["id"])],
        meta=doc_meta(a.notes, a.external_ref, a.occurred_on),
    )


@_builder("create_transfer")
async def _create_transfer(a: Any, lookup: _Lookup) -> Preview:
    validate_lines(a.lines)
    resolver = Resolver(lookup.backend)
    source = await resolver.location(a.from_location)
    target = await resolver.location(a.to_location)
    return await _stock_document(
        lookup,
        kind="transfer",
        partner=None,
        lines=a.lines,
        post=a.post,
        identity=[str(source["id"]), str(target["id"])],
        meta=doc_meta(a.notes, None, a.occurred_on),
        extra=[
            PreviewLine(label_he="ממיקום", after=str(source["name"])),
            PreviewLine(label_he="למיקום", after=str(target["name"])),
        ],
    )


async def _document_command(
    a: Any,
    lookup: _Lookup,
    *,
    verb_he: str,
    verb_en: str,
    after: str,
    versioned: bool,
    danger: tuple[str, str] | None = None,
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
        danger=danger,
    )


@_builder("approve_document")
async def _approve_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a, lookup, verb_he="אישור מסמך", verb_en="Approve document", after="מאושר", versioned=True
    )


@_builder("post_document")
async def _post_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a,
        lookup,
        verb_he="רישום מסמך",
        verb_en="Post document",
        after="נרשם",
        versioned=True,
        danger=(
            "הרישום משנה את המלאי ואי אפשר לבטל אותו, רק להפוך אותו במסמך מתקן",
            "Posting changes stock and cannot be undone, only reversed by a correcting document",
        ),
    )


@_builder("cancel_document")
async def _cancel_document(a: Any, lookup: _Lookup) -> Preview:
    return await _document_command(
        a,
        lookup,
        verb_he="ביטול מסמך",
        verb_en="Cancel document",
        after="בוטל",
        versioned=True,
        danger=(
            "ביטול מסמך אינו ניתן לשחזור",
            "Cancelling a document cannot be undone",
        ),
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
        danger=(
            "ההיפוך יוצר מסמך מתקן, משנה את המלאי ואינו ניתן לביטול",
            "Reversing creates a correcting document, changes stock and cannot be undone",
        ),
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
async def _create_customer(a: Any, lookup: _Lookup) -> Preview:
    await Resolver(lookup.backend).ensure_not_duplicate(
        "customer", a.name, allow_similar=a.allow_similar
    )
    return _preview(
        f"יצירת לקוח: {_quote(a.name)}",
        f"Create customer: {_quote(a.name)}",
        _partner_lines(a, _CUSTOMER_KIND_HE[a.kind]),
        invalidates=["partners"],
        bound={
            PLAN_KEY: partner_fingerprint(
                "create_customer",
                name=a.name,
                kind=a.kind,
                tax_id=a.tax_id,
                contact_name=a.contact_name,
                phone=a.phone,
                email=a.email,
            )
        },
    )


@_builder("create_supplier")
async def _create_supplier(a: Any, lookup: _Lookup) -> Preview:
    await Resolver(lookup.backend).ensure_not_duplicate(
        "supplier", a.name, allow_similar=a.allow_similar
    )
    return _preview(
        f"יצירת ספק: {_quote(a.name)}",
        f"Create supplier: {_quote(a.name)}",
        _partner_lines(a, None),
        invalidates=["partners"],
        bound={
            PLAN_KEY: partner_fingerprint(
                "create_supplier",
                name=a.name,
                contact_name=a.contact_name,
                phone=a.phone,
                email=a.email,
            )
        },
    )


@_builder("add_partner_note")
async def _add_partner_note(a: Any, lookup: _Lookup) -> Preview:
    validate_note_body(a.body)
    partner = await Resolver(lookup.backend).partner(a.kind, a.partner_id)
    name = _quote(str(partner["name"]))
    kind_he = _PARTNER_HE[a.kind]
    return _preview(
        f"הוספת הערה ל{kind_he}: {name}",
        f"Add a note to {a.kind}: {name}",
        [PreviewLine(label_he=f"הערה ל{kind_he} {name}", after=_quote(a.body))],
        invalidates=["partners"],
        bound={PLAN_KEY: fingerprint(tool="note", kind=a.kind, partner=str(partner["id"]))},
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
    return str(exc).removeprefix("validation.failed:").removeprefix(SEARCH_FIRST_CODE + ":").strip()


async def build_preview(tool: str, args: dict[str, Any], backend: BackendClient) -> Preview:
    """Validate ``args`` against the tool's signature, then describe the change (GET only)."""
    from app.main import mcp  # noqa: PLC0415  (main imports this module to mount the route)

    builder = PREVIEW_BUILDERS.get(tool)
    registered = await mcp.get_tool(tool)
    if builder is None or not isinstance(registered, FunctionTool):
        raise _invalid(f"כלי לא מוכר: {tool}")
    try:
        parsed = _arg_model(tool, registered.fn).model_validate(args)
    except ValidationError as exc:
        fields = ", ".join(
            sorted({".".join(str(p) for p in e["loc"]) or "args" for e in exc.errors()})
        )
        raise _invalid(f"הארגומנטים אינם תקינים: {fields}") from exc
    try:
        return await builder(parsed, _Lookup(backend))
    except SearchFirstError as exc:
        raise PreviewError(422, SEARCH_FIRST_CODE, _message_from_tool_error(exc)) from exc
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
    parsed_tp = parse_traceparent(request.headers.get(TRACEPARENT_HEADER))
    traceparent = parsed_tp.traceparent if parsed_tp is not None else get_traceparent()
    try:
        body = await _read_request(request)
        result = await build_preview(
            body.tool, body.args, BackendClient(_http(), token, None, traceparent=traceparent)
        )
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
