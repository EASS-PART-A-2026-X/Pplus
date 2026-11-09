from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.modules.partners.schemas import (
    Address,
    Addresses,
    Contact,
    Contacts,
    CustomerKind,
    IlTaxId,
    PaymentTerms,
)


class _Holder(BaseModel):
    tax_id: IlTaxId


def test_il_tax_id_valid_and_loc() -> None:
    assert _Holder(tax_id="123456782").tax_id == "123456782"
    with pytest.raises(ValidationError) as exc:
        _Holder(tax_id="123456783")
    assert exc.value.errors()[0]["loc"] == ("tax_id",)


def test_enums() -> None:
    assert [e.value for e in CustomerKind] == [
        "municipality",
        "healthcare",
        "landscaping",
        "institution",
        "other",
    ]
    assert [e.value for e in PaymentTerms] == ["immediate", "net30", "net45", "net60", "net90"]


def test_address_defaults_and_strip() -> None:
    a = Address(street="  Herzl 1 ", city=" Haifa ", zip=None)
    assert (a.street, a.city, a.label, a.zip, a.is_default) == (
        "Herzl 1",
        "Haifa",
        None,
        None,
        False,
    )
    assert Address(street="x", city="y", zip=" 1234567 ").zip == "1234567"


def test_address_hebrew_data() -> None:
    assert Address(street="הרצל 1", city="חיפה", zip="3100001").city == "חיפה"


def test_address_extra_forbidden() -> None:
    with pytest.raises(ValidationError):
        Address.model_validate({"street": "a", "city": "b", "zip": None, "extra_field": 1})


@pytest.mark.parametrize("zip_code", ["123", "12345678", "12a4567", "١٢٣٤٥٦٧"])
def test_address_bad_zip(zip_code: str) -> None:
    with pytest.raises(ValidationError):
        Address(street="a", city="b", zip=zip_code)


@pytest.mark.parametrize("field", ["street", "city"])
def test_address_required_nonempty(field: str) -> None:
    data = {"street": "a", "city": "b", "zip": None, field: "   "}
    with pytest.raises(ValidationError):
        Address.model_validate(data)


def test_contact_validation() -> None:
    c = Contact(name=" Dana ", phone="+972-50 123 4567", email="d@x.co.il")
    assert c.name == "Dana"
    assert c.is_primary is False
    assert Contact(name="n", phone=None).email is None
    with pytest.raises(ValidationError):
        Contact(name="n", phone=None, email="not-an-email")
    with pytest.raises(ValidationError):
        Contact(name="n", phone="12")
    with pytest.raises(ValidationError):
        Contact(name="", phone=None)
    with pytest.raises(ValidationError):
        Contact.model_validate({"name": "n", "phone": None, "bogus": 1})


def test_two_default_addresses_rejected() -> None:
    ta = TypeAdapter(Addresses)
    one = {"street": "a", "city": "b", "zip": None, "is_default": True}
    assert len(ta.validate_python([one, {**one, "is_default": False}])) == 2
    with pytest.raises(ValidationError):
        ta.validate_python([one, one])


def test_two_primary_contacts_rejected() -> None:
    ta = TypeAdapter(Contacts)
    one = {"name": "n", "phone": None, "is_primary": True}
    assert len(ta.validate_python([one])) == 1
    with pytest.raises(ValidationError):
        ta.validate_python([one, one])


def test_max_length_20() -> None:
    addr = {"street": "a", "city": "b", "zip": None}
    assert len(TypeAdapter(Addresses).validate_python([addr] * 20)) == 20
    with pytest.raises(ValidationError):
        TypeAdapter(Addresses).validate_python([addr] * 21)


def test_no_hebrew_literals_in_app() -> None:
    app_dir = Path(__file__).resolve().parents[2] / "app" / "modules" / "partners"
    for path in app_dir.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        assert not any("֐" <= ch <= "׿" for ch in text), path.name
