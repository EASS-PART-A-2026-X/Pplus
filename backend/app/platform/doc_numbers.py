"""Display form of a document number (shared by documents, catalog and ledger views)."""

from __future__ import annotations

from typing import Final

PREFIX: Final = {"receipt": "RCT", "shipment": "SHP", "adjustment": "ADJ", "transfer": "TRF"}


def display_number(kind: str, number: int | None) -> str | None:
    """`RCT-000007`; None while the document has no number (draft)."""
    if number is None:
        return None
    return f"{PREFIX[kind]}-{number:06d}"
