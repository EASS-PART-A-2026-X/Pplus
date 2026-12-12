"""The read-only MCP tools: thin, compact wrappers over the backend REST API."""

from __future__ import annotations

from datetime import UTC, date, datetime, time
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastmcp.exceptions import ToolError
from pydantic import Field

from app.backend import BackendError, client_from_request
from app.format import (
    compact_category,
    compact_document,
    compact_explain,
    compact_item,
    compact_location,
    compact_move,
    compact_partner,
    compact_reason,
    compact_stock,
    compact_unit,
)
from app.main import mcp

_TZ = ZoneInfo("Asia/Jerusalem")
_READ_ONLY = {"readOnlyHint": True}

DocKind = Literal["receipt", "shipment", "adjustment", "transfer"]
DocStatus = Literal["draft", "approved", "posted", "cancelled"]
PartnerKind = Literal["customer", "supplier"]
Limit = Annotated[int, Field(ge=1, le=200)]


def _occurred_from(since: date | None) -> str | None:
    """Local (Asia/Jerusalem) midnight of ``since`` as an aware UTC timestamp."""
    if since is None:
        return None
    return (
        datetime.combine(since, time.min, tzinfo=_TZ).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    )


def _clean(params: dict[str, Any]) -> dict[str, Any]:
    return {k: str(v) if isinstance(v, UUID) else v for k, v in params.items() if v is not None}


async def _get(path: str, params: dict[str, Any] | None = None) -> Any:
    try:
        return await client_from_request().get(path, _clean(params or {}))
    except BackendError as exc:
        raise ToolError(f"{exc.code}: {exc.message_he} / {exc.message_en}") from exc


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "רשימת קטגוריות"})
async def list_categories() -> dict[str, Any]:
    """מחזיר את כל קטגוריות המוצרים (מזהה, מק"ט-קטגוריה ושם בעברית)."""
    page = await _get("/api/v1/categories")
    return {"categories": [compact_category(c) for c in page["items"]]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "חיפוש פריטים"})
async def search_items(query: str, limit: Limit = 10) -> dict[str, Any]:
    """מחפש פריטים לפי שם או מק"ט. מחזיר מזהה, מק"ט, שם, יחידת בסיס, כמות במלאי ונקודת הזמנה."""
    page = await _get("/api/v1/items", {"q": query, "limit": limit})
    return {
        "items": [compact_item(i) for i in page["items"]],
        "has_more": page.get("next_cursor") is not None,
    }


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "פרטי פריט"})
async def get_item(item_id: UUID) -> dict[str, Any]:
    """מחזיר את פרטי הפריט לפי מזהה: מק"ט, שם, יחידת בסיס, כמות במלאי ונקודת הזמנה."""
    return compact_item(await _get(f"/api/v1/items/{item_id}"))


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "מלאי פריט"})
async def get_stock(item_id: UUID) -> dict[str, Any]:
    """מחזיר את המלאי של פריט: פיזי, שמור וזמין, ופירוט לפי מיקום."""
    return compact_stock(await _get(f"/api/v1/items/{item_id}/availability"))


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "הסבר חישוב מלאי"})
async def explain_stock(item_id: UUID) -> dict[str, Any]:
    """מסביר כיצד חושבה הכמות הזמינה של פריט: חשבון, שריונות ותנועות אחרונות."""
    return compact_explain(await _get(f"/api/v1/items/{item_id}/explain"))


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "פריטים מתחת לנקודת הזמנה"})
async def list_low_stock() -> dict[str, Any]:
    """מחזיר פריטים שהמלאי שלהם מתחת לנקודת ההזמנה (on_hand מול reorder_point)."""
    page = await _get("/api/v1/items", {"below_reorder_point": "true", "limit": 200})
    return {
        "items": [compact_item(i) for i in page["items"]],
        "has_more": page.get("next_cursor") is not None,
    }


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "תנועות מלאי"})
async def list_moves(
    item_id: UUID | None = None, since: date | None = None, limit: Limit = 20
) -> dict[str, Any]:
    """מחזיר תנועות מלאי אחרונות, אפשר לסנן לפי פריט ולפי תאריך התחלה (שעון ישראל)."""
    page = await _get(
        "/api/v1/moves",
        {"item_id": item_id, "occurred_from": _occurred_from(since), "limit": limit},
    )
    return {"moves": [compact_move(m) for m in page["items"]]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "חיפוש מסמכים"})
async def search_documents(
    kind: DocKind | None = None,
    status: DocStatus | None = None,
    partner_id: UUID | None = None,
    since: date | None = None,
    limit: Limit = 20,
) -> dict[str, Any]:
    """מחפש מסמכי מלאי (קבלה, משלוח, התאמה, העברה) לפי סוג, סטטוס, לקוח או ספק, ותאריך."""
    page = await _get(
        "/api/v1/documents",
        {
            "kind": kind,
            "status": status,
            "partner_id": partner_id,
            "occurred_from": _occurred_from(since),
            "limit": limit,
        },
    )
    return {"documents": [compact_document(d) for d in page["items"]]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "פרטי מסמך"})
async def get_document(document_id: UUID) -> dict[str, Any]:
    """מחזיר מסמך מלאי אחד כולל שורותיו."""
    return compact_document(await _get(f"/api/v1/documents/{document_id}"))


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "חיפוש לקוחות וספקים"})
async def search_partners(kind: PartnerKind, query: str) -> dict[str, Any]:
    """מחפש לקוחות (customer) או ספקים (supplier) לפי שם."""
    path = "/api/v1/customers" if kind == "customer" else "/api/v1/suppliers"
    page = await _get(path, {"q": query})
    return {"partners": [compact_partner(p, kind) for p in page["items"]]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "פרטי לקוח או ספק"})
async def get_partner(kind: PartnerKind, partner_id: UUID) -> dict[str, Any]:
    """מחזיר לקוח (customer) או ספק (supplier) לפי מזהה."""
    base = "/api/v1/customers" if kind == "customer" else "/api/v1/suppliers"
    return compact_partner(await _get(f"{base}/{partner_id}"), kind)


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "רשימת מיקומים"})
async def list_locations() -> dict[str, Any]:
    """מחזיר את מיקומי המחסן."""
    page = await _get("/api/v1/locations")
    return {"locations": [compact_location(loc) for loc in page["items"]]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "יחידות מידה"})
async def list_units(item_id: UUID | None = None) -> dict[str, Any]:
    """מחזיר יחידות מידה: כלליות, או (עם item_id) היחידות של הפריט ויחס ההמרה ליחידת הבסיס."""
    if item_id is None:
        page = await _get("/api/v1/uoms")
        rows = page["items"]
    else:
        rows = await _get(f"/api/v1/items/{item_id}/units")
    return {"units": [compact_unit(u) for u in rows]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "סיבות התאמה"})
async def list_adjustment_reasons() -> dict[str, Any]:
    """מחזיר את סיבות ההתאמה הזמינות להתאמות מלאי."""
    page = await _get("/api/v1/adjustment-reasons")
    return {"reasons": [compact_reason(r) for r in page["items"]]}


@mcp.tool(annotations=_READ_ONLY, meta={"label_he": "סיכום להיום"})
async def today_summary() -> dict[str, Any]:
    """סיכום מהיר: מספר פריטים מתחת לנקודת הזמנה, טיוטות פתוחות, ו-5 המסמכים האחרונים שנרשמו."""
    low = await _get("/api/v1/items", {"below_reorder_point": "true", "limit": 200})
    drafts = await _get("/api/v1/documents", {"status": "draft", "limit": 200})
    posted = await _get("/api/v1/documents", {"status": "posted", "limit": 5})
    return {
        "low_stock_count": len(low["items"]),
        "low_stock_count_is_lower_bound": low.get("next_cursor") is not None,
        "open_drafts": [compact_document(d) for d in drafts["items"]],
        "last_posted": [compact_document(d) for d in posted["items"]],
    }
