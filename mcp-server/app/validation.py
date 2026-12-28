"""Argument validators shared by the write tools and the approval previews (Task 8)."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Final

from fastmcp.exceptions import ToolError
from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_NOTE_LENGTH = 2000


_LINE_ALIASES = {
    "item": "item_sku",
    "item_id": "item_sku",
    "sku": "item_sku",
    "qty": "quantity",
    "amount": "quantity",
    "uom_code": "unit",
    "uom": "unit",
}


class LineArg(BaseModel):
    """One document line; ``unit`` defaults to the item's base unit and is converted by the tool."""

    model_config = ConfigDict(extra="forbid")

    item_sku: Annotated[
        str,
        Field(
            description=(
                "Item SKU as returned by search_items in this conversation; "
                "never type one from memory (or its id)"
            )
        ),
    ]
    quantity: Annotated[
        Decimal, Field(description="Positive number in `unit`, e.g. 3 (not text, no commas)")
    ]
    unit: Annotated[
        str | None,
        Field(
            description="Unit code or name: unit, roll, carton, pallet, קרטון... Default: base unit"
        ),
    ] = None

    @model_validator(mode="before")
    @classmethod
    def _accept_common_names(cls, data: Any) -> Any:
        if isinstance(data, dict):
            return {_LINE_ALIASES.get(k, k): v for k, v in data.items()}
        return data


SEARCH_FIRST_CODE: Final = "reference.search_first"


class SearchFirstError(ToolError):
    """A reference (item, partner) that was named or guessed instead of found with a search.

    Its own type, not a phrase in the text: callers decide on the type / the code, never on words
    that may echo stored data.
    """


def search_first(message_he: str, message_en: str) -> SearchFirstError:
    return SearchFirstError(f"{SEARCH_FIRST_CODE}: {message_he} / {message_en}")


def fail(message_he: str, message_en: str) -> ToolError:
    return ToolError(f"validation.failed: {message_he} / {message_en}")


def dec_str(value: Decimal) -> str:
    """Plain (non-exponent) decimal string, the form quantities cross JSON in."""
    return format(value, "f")


def require_finite(name: str, value: Decimal) -> None:
    if not value.is_finite():
        raise fail(f"הערך {name} חייב להיות מספר סופי", f"{name} must be a finite number")


def validate_reorder_point(value: Decimal, name: str = "reorder_point") -> None:
    require_finite(name, value)
    if value < 0:
        raise fail(f"הערך {name} אינו יכול להיות שלילי", f"{name} must be >= 0")


def validate_lines(lines: list[LineArg]) -> None:
    if not lines:
        raise fail("חובה לפחות שורה אחת", "at least one line is required")
    for index, line in enumerate(lines, start=1):
        require_finite(f"quantity (שורה {index})", line.quantity)
        if line.quantity <= 0:
            raise fail(
                f"כמות בשורה {index} חייבת להיות גדולה מאפס",
                f"line {index}: quantity must be > 0",
            )


def validate_note_body(body: str) -> None:
    if not body.strip() or len(body) > MAX_NOTE_LENGTH:
        raise fail(
            "תוכן ההערה חייב להיות בין 1 ל-2000 תווים", "note body must be 1-2000 characters"
        )
