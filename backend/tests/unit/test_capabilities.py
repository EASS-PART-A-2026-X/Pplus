from __future__ import annotations

import pytest

from app.modules.tenant.capabilities import (
    PROFILES,
    C,
    Profile,
    parse_capabilities,
    resolve,
    validate_dependencies,
)
from app.platform.errors import AppError


@pytest.mark.parametrize(
    ("profile", "on", "off", "expected"),
    [
        (Profile.basic, [], [], {C.multi_uom}),
        (
            Profile.business,
            [C.locations],
            [C.tenders],
            (PROFILES[Profile.business] | {C.locations}) - {C.tenders},
        ),
        (Profile.basic, [C.lots], [C.lots], {C.multi_uom}),
        (Profile.advanced, [], [], set(C)),
    ],
)
def test_resolve(profile: Profile, on: list[C], off: list[C], expected: set[C]) -> None:
    assert resolve(profile, on, off) == expected


def test_twelve_capabilities() -> None:
    assert len(C) == 12


def test_lots_without_locations_names_missing() -> None:
    with pytest.raises(AppError) as e:
        validate_dependencies(frozenset({C.lots}))
    assert e.value.code == "capability.dependency_missing"
    assert e.value.status == 422
    assert e.value.extra["missing"] == "locations"
    assert e.value.extra["capability"] == "lots"


@pytest.mark.parametrize(
    ("cap", "missing"),
    [(C.abc_counting, "suppliers"), (C.computed_reorder, "suppliers")],
)
def test_other_dependencies(cap: C, missing: str) -> None:
    with pytest.raises(AppError) as e:
        validate_dependencies(frozenset({cap}))
    assert e.value.extra["missing"] == missing


def test_dependencies_met_and_first_in_sorted_order() -> None:
    validate_dependencies(frozenset({C.lots, C.locations}))
    validate_dependencies(PROFILES[Profile.advanced])
    with pytest.raises(AppError) as e:
        validate_dependencies(frozenset({C.lots, C.abc_counting}))
    assert e.value.extra["capability"] == "abc_counting"


def test_parse_capabilities() -> None:
    assert parse_capabilities(["lots", "barcode"]) == [C.lots, C.barcode]


def test_unknown_capability() -> None:
    with pytest.raises(AppError) as e:
        parse_capabilities(["teleport"])
    assert e.value.code == "capability.unknown"
    assert e.value.status == 422
