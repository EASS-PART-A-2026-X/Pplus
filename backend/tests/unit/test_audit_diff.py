from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from enum import StrEnum
from uuid import UUID

from app.modules.audit.service import AuditAction, AuditEntity, diff


class _Color(StrEnum):
    red = "red"
    blue = "blue"


def test_diff_only_changed() -> None:
    assert diff({"a": 1, "b": 2}, {"a": 1, "b": 3}) == {"b": {"from": 2, "to": 3}}


def test_diff_decimal_as_string() -> None:
    assert diff({"q": Decimal("1.0")}, {"q": Decimal("2")})["q"] == {"from": "1.0", "to": "2"}


def test_diff_numerically_equal_decimals_are_unchanged() -> None:
    assert diff({"q": Decimal("1.0")}, {"q": Decimal("1.00")}) == {}


def test_diff_added_and_removed_keys_use_none() -> None:
    assert diff({"a": 1}, {"b": 2}) == {
        "a": {"from": 1, "to": None},
        "b": {"from": None, "to": 2},
    }


def test_diff_is_json_safe() -> None:
    uid = UUID("01890000-0000-7000-8000-000000000001")
    at = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
    result = diff(
        {"id": None, "at": None, "d": None, "c": _Color.red, "n": {"x": Decimal("1")}, "l": []},
        {
            "id": uid,
            "at": at,
            "d": date(2026, 1, 2),
            "c": _Color.blue,
            "n": {"x": Decimal("2")},
            "l": [Decimal("3"), uid],
        },
    )
    assert result == {
        "id": {"from": None, "to": str(uid)},
        "at": {"from": None, "to": "2026-01-02T03:04:05+00:00"},
        "d": {"from": None, "to": "2026-01-02"},
        "c": {"from": "red", "to": "blue"},
        "n": {"from": {"x": "1"}, "to": {"x": "2"}},
        "l": {"from": [], "to": ["3", str(uid)]},
    }


def test_enum_values_match_spec() -> None:
    assert {e.value for e in AuditEntity} == {
        "item", "document", "tenant", "customer", "supplier", "category", "uom",
        "conversation",  # EX3 hardening WS3: deleting an assistant conversation is audited
        "user", "invitation",  # B3/B4: account changes are audited
    }  # fmt: skip
    assert {a.value for a in AuditAction} == {
        "create", "update", "delete", "post", "cancel", "reverse", "capabilities", "rules",
        "totp_enabled", "totp_reset", "recovery_used", "invited", "accepted", "reset_link",
        "password_reset",
    }  # fmt: skip
