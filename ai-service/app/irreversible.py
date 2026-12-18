"""Writes that cannot be taken back or that post stock: never batched with another write.

mcp-server marks the document-state tools with ``meta.irreversible``; the same names are kept here
because the runner decides on the model's proposal before any card exists. Deactivating an item or
a partner (``is_active=false``) counts too. The approval card of every one of them carries a
``danger`` flag and a bilingual warning line (mcp-server ``Preview.danger``).
"""

from __future__ import annotations

from typing import Any, Final

IRREVERSIBLE_TOOLS: Final = frozenset({"post_document", "cancel_document", "reverse_document"})
DEACTIVATING_TOOLS: Final = frozenset({"update_item", "update_partner"})
IRREVERSIBLE_CODE: Final = "irreversible_batched"
IRREVERSIBLE_TEXT: Final = (
    "פעולה בלתי הפיכה (רישום, ביטול, היפוך, השבתה או שינוי מלאי) מוצעת לבדה, בלי פעולות כתיבה "
    "אחרות באותה בקשה; "
    "הצע רק אותה ובקש מהמשתמש להמשיך בנפרד / an irreversible action (post, cancel, reverse, "
    "deactivate, or a stock change: adjust_stock, adjust_stock_multi, create_* with post) is "
    "proposed alone, never with another write in the same request: propose only "
    "that one and ask the user to continue separately"
)


POSTING_TOOLS: Final = frozenset({"adjust_stock", "adjust_stock_multi"})
POSTING_CREATES: Final = frozenset({"create_receipt", "create_shipment", "create_transfer"})
_TRUE: Final = frozenset({"true", "1", "yes", "y", "on", "t"})
_FALSE: Final = frozenset({"false", "0", "no", "n", "off", "f"})


def _as_bool(value: Any) -> bool | None:
    """Mirror the tool's lax bool coercion, so "false" and 0 count like False."""
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float) and value in (0, 1):
        return bool(value)
    word = value.strip().lower() if isinstance(value, str) else ""
    if word in _TRUE:
        return True
    return False if word in _FALSE else None


def is_irreversible(tool: str, args: dict[str, Any]) -> bool:
    """Danger-card actions: post, cancel, reverse, deactivate an item or a partner."""
    if tool in IRREVERSIBLE_TOOLS:
        return True
    return tool in DEACTIVATING_TOOLS and _as_bool(args.get("is_active")) is False


def changes_stock_for_good(tool: str, args: dict[str, Any]) -> bool:
    """Writes that must not share an approval batch with another write: the irreversible ones
    plus everything that posts (a stock adjustment, or a receipt/shipment/transfer with post)."""
    if is_irreversible(tool, args) or tool in POSTING_TOOLS:
        return True
    return tool in POSTING_CREATES and _as_bool(args.get("post")) is True
