"""Argument validators shared by the write tools and the approval previews (Task 8)."""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

from fastmcp.exceptions import ToolError
from pydantic import BaseModel

MAX_NOTE_LENGTH = 2000


class LineArg(BaseModel):
    """One document line as the model supplies it; ``uom_code`` defaults to the item's base unit."""

    item_id: UUID
    qty: Decimal
    uom_code: str | None = None


def fail(message_he: str, message_en: str) -> ToolError:
    return ToolError(f"validation.failed: {message_he} / {message_en}")


def dec_str(value: Decimal) -> str:
    """Plain (non-exponent) decimal string, the form quantities cross JSON in."""
    return format(value, "f")


def require_finite(name: str, value: Decimal) -> None:
    if not value.is_finite():
        raise fail(f"הערך {name} חייב להיות מספר סופי", f"{name} must be a finite number")


def validate_delta(delta: Decimal) -> None:
    require_finite("delta", delta)
    if delta == 0:
        raise fail("שינוי המלאי חייב להיות שונה מאפס", "delta must not be zero")


def validate_reorder_point(value: Decimal, name: str = "reorder_point") -> None:
    require_finite(name, value)
    if value < 0:
        raise fail(f"הערך {name} אינו יכול להיות שלילי", f"{name} must be >= 0")


def validate_lines(lines: list[LineArg]) -> None:
    if not lines:
        raise fail("חובה לפחות שורה אחת", "at least one line is required")
    for index, line in enumerate(lines, start=1):
        require_finite(f"qty (שורה {index})", line.qty)
        if line.qty <= 0:
            raise fail(
                f"כמות בשורה {index} חייבת להיות גדולה מאפס",
                f"line {index}: qty must be > 0",
            )


def validate_note_body(body: str) -> None:
    if not body.strip() or len(body) > MAX_NOTE_LENGTH:
        raise fail(
            "תוכן ההערה חייב להיות בין 1 ל-2000 תווים", "note body must be 1-2000 characters"
        )
