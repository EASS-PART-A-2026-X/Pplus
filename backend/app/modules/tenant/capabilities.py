from __future__ import annotations

from collections.abc import Iterable
from enum import StrEnum

from app.platform.errors import Unprocessable


class Capability(StrEnum):
    multi_uom = "multi_uom"
    reservations = "reservations"
    photo_receiving = "photo_receiving"
    suppliers = "suppliers"
    computed_reorder = "computed_reorder"
    barcode = "barcode"
    locations = "locations"
    lots = "lots"
    abc_counting = "abc_counting"
    api_webhooks = "api_webhooks"
    custom_fields = "custom_fields"
    tenders = "tenders"


class Profile(StrEnum):
    basic = "basic"
    business = "business"
    advanced = "advanced"


C = Capability

PROFILES: dict[Profile, frozenset[Capability]] = {
    Profile.basic: frozenset({C.multi_uom}),
    Profile.business: frozenset(
        {
            C.multi_uom,
            C.reservations,
            C.photo_receiving,
            C.suppliers,
            C.computed_reorder,
            C.barcode,
            C.tenders,
        }
    ),
    Profile.advanced: frozenset(Capability),
}

DEPENDS_ON: dict[Capability, frozenset[Capability]] = {
    C.lots: frozenset({C.locations}),
    C.abc_counting: frozenset({C.suppliers}),
    C.computed_reorder: frozenset({C.suppliers}),
}


def resolve(
    profile: Profile, on: Iterable[Capability], off: Iterable[Capability]
) -> frozenset[Capability]:
    """PROFILES[profile] | on - off (off wins over on)."""
    return (PROFILES[profile] | frozenset(on)) - frozenset(off)


def validate_dependencies(resolved: frozenset[Capability]) -> None:
    for cap in sorted(DEPENDS_ON):
        if cap not in resolved:
            continue
        for dep in sorted(DEPENDS_ON[cap]):
            if dep not in resolved:
                raise Unprocessable(
                    "capability.dependency_missing",
                    detail=f"{cap.value} requires {dep.value}",
                    extra={"capability": cap.value, "missing": dep.value},
                )


def parse_capabilities(names: list[str]) -> list[Capability]:
    out: list[Capability] = []
    for name in names:
        try:
            out.append(Capability(name))
        except ValueError:
            raise Unprocessable(
                "capability.unknown", detail=name, extra={"capability": name}
            ) from None
    return out
