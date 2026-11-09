from __future__ import annotations

from sqlalchemy.exc import IntegrityError

from app.platform.db_errors import map_integrity_error


class _Orig(Exception):  # noqa: N818  # stands in for the driver error
    def __init__(self, sqlstate: str, constraint_name: str | None = None) -> None:
        super().__init__(sqlstate)
        self.sqlstate = sqlstate
        self.constraint_name = constraint_name


def _err(sqlstate: str, constraint: str | None = None) -> IntegrityError:
    return IntegrityError("stmt", {}, _Orig(sqlstate, constraint))


def test_mapped_unique_constraint_yields_duplicate_at_field() -> None:
    mapped = map_integrity_error(_err("23505", "uq_a"), {"uq_a": "slug"}, None)
    assert mapped is not None
    assert mapped.status == 422 and mapped.code == "validation.failed"
    assert mapped.errors[0]["loc"] == ["body", "slug"]
    assert mapped.errors[0]["code"] == "duplicate"


def test_unmapped_unique_constraint_is_not_translated() -> None:
    assert map_integrity_error(_err("23505", "uq_other"), {"uq_a": "slug"}, "x.in_use") is None


def test_foreign_key_maps_to_conflict_only_with_code() -> None:
    mapped = map_integrity_error(_err("23503"), {}, "category.in_use")
    assert mapped is not None and mapped.status == 409 and mapped.code == "category.in_use"
    assert map_integrity_error(_err("23503"), {}, None) is None


def test_other_integrity_errors_are_not_translated() -> None:
    assert map_integrity_error(_err("23502"), {"uq_a": "slug"}, "x.in_use") is None
