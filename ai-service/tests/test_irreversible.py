from __future__ import annotations

import pytest

from app.irreversible import is_irreversible


@pytest.mark.parametrize("tool", ["post_document", "cancel_document", "reverse_document"])
def test_document_state_changes_are_irreversible(tool: str) -> None:
    assert is_irreversible(tool, {"document_id": "x"})


@pytest.mark.parametrize("tool", ["update_item", "update_partner"])
def test_deactivating_an_item_or_partner_is_irreversible_but_editing_is_not(tool: str) -> None:
    assert is_irreversible(tool, {"is_active": False})
    assert not is_irreversible(tool, {"is_active": True})
    assert not is_irreversible(tool, {"name_he": "x"})


@pytest.mark.parametrize(
    "tool", ["adjust_stock", "create_receipt", "update_vehicle", "approve_document"]
)
def test_ordinary_writes_are_not(tool: str) -> None:
    assert not is_irreversible(tool, {"is_active": False})
