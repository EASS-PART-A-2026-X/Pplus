"""Display numbers (spec 5.4)."""

from __future__ import annotations

import pytest

from app.modules.documents.numbering import display_number


def test_display_number() -> None:
    assert display_number("receipt", 7) == "RCT-000007"
    assert display_number("shipment", 123456) == "SHP-123456"
    assert display_number("adjustment", 1) == "ADJ-000001"
    assert display_number("adjustment", None) is None


def test_display_number_unknown_kind_raises() -> None:
    with pytest.raises(KeyError):
        display_number("quote", 1)
