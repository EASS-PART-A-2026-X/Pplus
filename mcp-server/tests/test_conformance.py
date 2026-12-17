from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.conftest import ConformanceError, _check_query

SNAPSHOT: dict[str, Any] = {
    "components": {"schemas": {"Kind": {"type": "string", "enum": ["receipt", "shipment"]}}}
}
OPERATION: dict[str, Any] = {
    "parameters": [
        {
            "name": "kind",
            "in": "query",
            "required": False,
            "schema": {"$ref": "#/components/schemas/Kind"},
        }
    ]
}


def test_ref_query_param_valid_value_passes() -> None:
    _check_query(SNAPSHOT, OPERATION, httpx.Request("GET", "http://api/x?kind=receipt"))


def test_ref_query_param_invalid_value_is_a_conformance_error() -> None:
    with pytest.raises(ConformanceError):
        _check_query(SNAPSHOT, OPERATION, httpx.Request("GET", "http://api/x?kind=bogus"))
