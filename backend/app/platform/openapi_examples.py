"""Request-body examples for the OpenAPI document (`/api/v1/docs`).

The examples live in `openapi_examples.json` (realistic Hebrew/English values consistent with
the seed data) so that no Hebrew literal sits in a Python module. Models pass
`json_schema_extra=examples_for("ModelName")`; a test validates each against its model.
"""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path
from typing import Any, Final

_FILE: Final = Path(__file__).with_name("openapi_examples.json")


@cache
def _load() -> dict[str, list[dict[str, Any]]]:
    data: dict[str, list[dict[str, Any]]] = json.loads(_FILE.read_text(encoding="utf-8"))
    return data


def examples_for(model: str) -> dict[str, Any]:
    """The `json_schema_extra` value carrying `model`'s examples."""
    return {"examples": _load()[model]}
