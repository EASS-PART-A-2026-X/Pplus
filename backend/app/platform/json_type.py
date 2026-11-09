from __future__ import annotations

from typing import Any

from pydantic import BaseModel, TypeAdapter
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import Dialect
from sqlalchemy.types import TypeDecorator


class PydanticJSON(TypeDecorator[Any]):
    """JSONB column validated through a Pydantic model or TypeAdapter.

    Decimals are serialised as strings (``mode="json"``), so they round-trip exactly.
    """

    impl = JSONB
    # The model/adapter is not part of the cache key, so caching would conflate types.
    cache_ok = False

    def __init__(self, model: type[BaseModel] | TypeAdapter[Any]) -> None:
        super().__init__()
        self._adapter: TypeAdapter[Any] = (
            model if isinstance(model, TypeAdapter) else TypeAdapter(model)
        )

    @property
    def python_type(self) -> type[Any]:  # pragma: no cover - SQLAlchemy introspection only
        return object

    def process_bind_param(self, value: Any, dialect: Dialect) -> Any:  # noqa: ARG002
        if value is None:
            return None
        return self._adapter.dump_python(value, mode="json")

    def process_result_value(self, value: Any, dialect: Dialect) -> Any:  # noqa: ARG002
        if value is None:
            return None
        return self._adapter.validate_python(value)
