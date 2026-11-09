from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from pydantic import BaseModel, ConfigDict, TypeAdapter, ValidationError
from sqlalchemy.dialects import postgresql

from app.platform.json_type import PydanticJSON


class Item(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: Decimal


def _dialect() -> Any:
    return postgresql.dialect()  # type: ignore[no-untyped-call]


def test_pydantic_json_roundtrip_keeps_decimal_exact() -> None:
    t = PydanticJSON(Item)
    bound = t.process_bind_param(Item(x=Decimal("0.3")), _dialect())
    assert bound == {"x": "0.3"}
    assert t.process_result_value(bound, _dialect()) == Item(x=Decimal("0.3"))


def test_pydantic_json_rejects_extra_key_on_read() -> None:
    t = PydanticJSON(Item)
    with pytest.raises(ValidationError):
        t.process_result_value({"x": 1, "zzz": 2}, _dialect())


def test_pydantic_json_none_passthrough() -> None:
    t = PydanticJSON(Item)
    assert t.process_bind_param(None, _dialect()) is None
    assert t.process_result_value(None, _dialect()) is None


def test_pydantic_json_with_type_adapter_list() -> None:
    t = PydanticJSON(TypeAdapter(list[Item]))
    bound = t.process_bind_param([Item(x=Decimal("1.5")), Item(x=Decimal("2"))], _dialect())
    assert bound == [{"x": "1.5"}, {"x": "2"}]
    assert t.process_result_value(bound, _dialect()) == [
        Item(x=Decimal("1.5")),
        Item(x=Decimal("2")),
    ]


def test_pydantic_json_uses_jsonb_impl() -> None:
    assert PydanticJSON(Item).load_dialect_impl(_dialect()).__class__.__name__ == "JSONB"


def test_cache_ok_is_false_so_models_do_not_share_a_cache_key() -> None:
    assert PydanticJSON.cache_ok is False
