"""Writes that cannot be taken back from chat: never batched with another write in one turn.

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
    "פעולה בלתי הפיכה (רישום, ביטול, היפוך או השבתה) מוצעת לבדה, בלי פעולות כתיבה "
    "אחרות באותה בקשה; "
    "הצע רק אותה ובקש מהמשתמש להמשיך בנפרד / an irreversible action (post, cancel, reverse, "
    "deactivate) is proposed alone, never with another write in the same request: propose only "
    "that one and ask the user to continue separately"
)


def is_irreversible(tool: str, args: dict[str, Any]) -> bool:
    if tool in IRREVERSIBLE_TOOLS:
        return True
    return tool in DEACTIVATING_TOOLS and args.get("is_active") is False
