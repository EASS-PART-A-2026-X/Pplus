# ruff: noqa: E501
"""Argument types shared by several write tools (kept apart so the tool modules do not import each other)."""

from __future__ import annotations

from datetime import date
from typing import Annotated

from pydantic import Field

ItemRef = Annotated[
    str,
    Field(
        description="Item SKU exactly as returned by search_items in this conversation; never type one from memory (or its id)"
    ),
]
PartnerRef = Annotated[str, Field(description="The `id` from search_partners (not the name)")]

Notes = Annotated[str | None, Field(description="Free text on the document, up to 2000 chars")]
ExternalRef = Annotated[
    str | None,
    Field(description="The paper's own number, e.g. the supplier's delivery-note number"),
]
OccurredOn = Annotated[
    date | None, Field(description="YYYY-MM-DD the goods moved, if not today (Israel time)")
]
