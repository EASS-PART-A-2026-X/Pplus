from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

from app.modules.partners.tax_id import is_valid_il_tax_id
from app.platform.openapi_examples import examples_for


def _check_tax_id(value: str) -> str:
    if not is_valid_il_tax_id(value):
        msg = "invalid Israeli tax id"
        raise ValueError(msg)
    return value


IlTaxId = Annotated[str, AfterValidator(_check_tax_id)]


class CustomerKind(StrEnum):
    municipality = "municipality"
    healthcare = "healthcare"
    landscaping = "landscaping"
    institution = "institution"
    other = "other"


class PaymentTerms(StrEnum):
    immediate = "immediate"
    net30 = "net30"
    net45 = "net45"
    net60 = "net60"
    net90 = "net90"


class Address(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    label: str | None = None
    street: str = Field(min_length=1)
    city: str = Field(min_length=1)
    zip: str | None = Field(default=None, pattern=r"^[0-9]{7}$")
    is_default: bool = False


class Contact(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1)
    role: str | None = None
    phone: str | None = Field(default=None, pattern=r"^\+?[0-9\- ]{7,20}$")
    email: str | None = Field(default=None, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    is_primary: bool = False


def _at_most_one_default(items: list[Address]) -> list[Address]:
    if sum(1 for a in items if a.is_default) > 1:
        msg = "at most one default address is allowed"
        raise ValueError(msg)
    return items


def _at_most_one_primary(items: list[Contact]) -> list[Contact]:
    if sum(1 for c in items if c.is_primary) > 1:
        msg = "at most one primary contact is allowed"
        raise ValueError(msg)
    return items


Addresses = Annotated[list[Address], Field(max_length=20), AfterValidator(_at_most_one_default)]
Contacts = Annotated[list[Contact], Field(max_length=20), AfterValidator(_at_most_one_primary)]


# --------------------------------------------------------------------------------------
# Customers and suppliers (spec 6.4)
# --------------------------------------------------------------------------------------

_Name = Annotated[str, Field(min_length=1, max_length=200)]
_ValidityDays = Annotated[int, Field(ge=1, le=365)]


def _reject_null(value: object) -> object:
    if value is None:
        msg = "must not be null"
        raise ValueError(msg)
    return value


class CustomerIn(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("CustomerIn"),
    )

    name: _Name
    kind: CustomerKind
    tax_id: IlTaxId | None = None
    payment_terms: PaymentTerms | None = None
    addresses: Addresses = []
    contacts: Contacts = []
    default_quote_validity_days: _ValidityDays | None = None
    is_active: bool = True


class CustomerPatch(BaseModel):
    """Every field optional; an explicit null is only valid for the nullable columns."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("CustomerPatch"),
    )

    name: _Name | None = None
    kind: CustomerKind | None = None
    tax_id: IlTaxId | None = None
    payment_terms: PaymentTerms | None = None
    addresses: Addresses | None = None
    contacts: Contacts | None = None
    default_quote_validity_days: _ValidityDays | None = None
    is_active: bool | None = None

    @field_validator("name", "kind", "addresses", "contacts", "is_active")
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class CustomerOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    name: str
    kind: CustomerKind
    tax_id: str | None
    payment_terms: PaymentTerms | None
    addresses: list[Address]
    contacts: list[Contact]
    default_quote_validity_days: int | None
    is_active: bool
    created_at: datetime
    updated_at: datetime


class CustomerFilters(BaseModel):
    """Query parameters; shares the query string with `PageParams`, so extras are ignored."""

    q: str | None = None
    kind: CustomerKind | None = None
    is_active: bool | None = None


class SupplierIn(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("SupplierIn"),
    )

    name: _Name
    lead_time_days: int = Field(0, ge=0)
    contacts: Contacts = []
    is_active: bool = True


class SupplierPatch(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("SupplierPatch"),
    )

    name: _Name | None = None
    lead_time_days: int | None = Field(None, ge=0)
    contacts: Contacts | None = None
    is_active: bool | None = None

    @field_validator("name", "lead_time_days", "contacts", "is_active")
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class SupplierOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    name: str
    lead_time_days: int
    contacts: list[Contact]
    is_active: bool
    created_at: datetime
    updated_at: datetime


class SupplierFilters(BaseModel):
    """Query parameters; shares the query string with `PageParams`, so extras are ignored."""

    q: str | None = None
    is_active: bool | None = None


PartnerKind = Literal["customer", "supplier"]


class NoteIn(BaseModel):
    """A note on a customer or supplier (backlog D2)."""

    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("NoteIn")
    )

    body: str = Field(min_length=1, max_length=2000)


class NoteOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    body: str
    author_user_id: UUID
    author_name: str | None
    created_at: datetime
