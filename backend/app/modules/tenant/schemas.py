from __future__ import annotations

from datetime import date, time
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
    model_validator,
)

from app.modules.partners.tax_id import is_valid_il_tax_id
from app.modules.tenant.capabilities import Capability, Profile
from app.modules.tenant.rules import Requirement, Rules
from app.platform.messages import DEFAULT_TERMINOLOGY
from app.platform.openapi_examples import examples_for

Weekday = Literal["sun", "mon", "tue", "wed", "thu", "fri", "sat"]


class TimeRange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: time
    end: time

    @model_validator(mode="after")
    def _ordered(self) -> Self:
        if self.start >= self.end:
            raise ValueError("start must be before end")
        return self


class Override(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: bool
    back_on: date | None = None
    reason: str | None = None


def _default_week() -> dict[Weekday, list[TimeRange]]:
    days: tuple[Weekday, ...] = ("sun", "mon", "tue", "wed", "thu")
    return {d: [TimeRange(start=time(8, 0), end=time(17, 0))] for d in days}


class BusinessHours(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timezone: str = "Asia/Jerusalem"
    week: dict[Weekday, list[TimeRange]] = Field(default_factory=_default_week)
    holidays: list[date] = Field(default_factory=list)
    override: Override | None = None


class Terminology(RootModel[dict[str, str]]):
    pass


class TenantSeed(BaseModel):
    """A tenant as declared in `app/seed/data/tenant.yaml` (natural key: `slug`)."""

    model_config = ConfigDict(extra="forbid")

    slug: str = Field(min_length=1, pattern=r"^[a-z0-9][a-z0-9-]*$")
    name_he: str = Field(min_length=1)
    name_en: str | None = None
    profile: Profile
    capabilities_on: list[Capability] = Field(default_factory=list)
    capabilities_off: list[Capability] = Field(default_factory=list)
    rules: Rules = Field(default_factory=Rules)
    business_hours: BusinessHours = Field(default_factory=BusinessHours)
    # Terms given here override the defaults; the stored map is always complete.
    terminology: dict[str, str] = Field(default_factory=dict, validate_default=True)

    @field_validator("terminology", mode="after")
    @classmethod
    def _complete_terminology(cls, value: dict[str, str]) -> dict[str, str]:
        return {**DEFAULT_TERMINOLOGY, **value}


class TenantShapeOut(BaseModel):
    """`GET /tenant/shape` (spec §6.2): everything the UI needs to adapt to the tenant."""

    model_config = ConfigDict(extra="forbid")

    profile: Profile
    capabilities: list[Capability]
    rules: Rules
    terminology: dict[str, str]
    document_requirements: dict[str, dict[str, Requirement]]


class CapabilitiesOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    profile: Profile
    capabilities: list[Capability]
    on: list[Capability]
    off: list[Capability]


class CapabilitiesPatch(BaseModel):
    """Names stay strings so an unknown one is `422 capability.unknown`, not a schema error."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=examples_for("CapabilitiesPatch"),
    )

    on: list[str] | None = None
    off: list[str] | None = None


def _check_tax_id(value: str | None) -> str | None:
    if value is not None and not is_valid_il_tax_id(value):
        msg = "not a valid Israeli company / business number"
        raise ValueError(msg)
    return value


class TenantProfileOut(BaseModel):
    """`GET /tenant/profile`: the business details printed on documents (backlog D3)."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    name_he: str
    name_en: str | None
    tax_id: str | None
    address: str | None


class TenantProfilePatch(BaseModel):
    """Partial update. `name_he` cannot be cleared; the other fields accept null."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("TenantProfilePatch"),
    )

    name_he: str | None = Field(None, min_length=1, max_length=200)
    name_en: str | None = Field(None, min_length=1, max_length=200)
    tax_id: Annotated[str | None, AfterValidator(_check_tax_id)] = Field(
        None, pattern=r"^[0-9]{9}$"
    )
    address: str | None = Field(None, min_length=1, max_length=300)

    @model_validator(mode="after")
    def _name_not_null(self) -> Self:
        if "name_he" in self.model_fields_set and self.name_he is None:
            msg = "name_he cannot be null"
            raise ValueError(msg)
        return self
