from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel

from app.ai_client import schemas
from app.ai_client.schemas import (
    ToolResult,
    seal_reply,
    settled_return,
    superseded_return,
    unknown_return,
    user_prompt,
)

AI_SERVICE = Path(__file__).resolve().parents[3] / "ai-service"
SNAPSHOT = AI_SERVICE / "openapi.snapshot.json"
FIXTURES = AI_SERVICE / "tests" / "fixtures"
EVENT_SCHEMAS = FIXTURES / "event_schemas.json"
AT = datetime(2026, 12, 11, 10, 0, 0, tzinfo=UTC)

BUILT: dict[str, dict[str, Any]] = {
    "superseded_return": superseded_return("adjust_stock", "call_1", AT),
    "unknown_return": unknown_return("adjust_stock", "call_1", AT),
    "settled_return": settled_return(
        "adjust_stock",
        "call_1",
        ToolResult(tool_call_id="call_1", ok=True, document_number="D-1"),
        AT,
    ),
    "user_prompt": user_prompt("שלום", AT),
    "seal_reply": seal_reply(AT),
}


def _snapshot_schemas() -> dict[str, Any]:
    doc = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    out: dict[str, Any] = doc["components"]["schemas"]
    return out


def _rebase(node: Any) -> Any:
    """Make a pydantic schema comparable to OpenAPI.

    `#/$defs/X` becomes `#/components/schemas/X`, and `"default": null` is dropped (FastAPI's
    OpenAPI output is serialised with `exclude_none`).
    """
    if isinstance(node, dict):
        return {
            k: (v.replace("#/$defs/", "#/components/schemas/") if k == "$ref" else _rebase(v))
            for k, v in node.items()
            if k != "$defs" and not (k == "default" and v is None)
        }
    if isinstance(node, list):
        return [_rebase(v) for v in node]
    return node


def _event_schemas() -> dict[str, Any]:
    """Native pydantic schemas of the event models (ai-service `tests/test_event_schemas.py`)."""
    out: dict[str, Any] = json.loads(EVENT_SCHEMAS.read_text(encoding="utf-8"))
    return out


MIRRORED = [
    name
    for name in _snapshot_schemas()
    if isinstance(getattr(schemas, name, None), type)
    and issubclass(getattr(schemas, name), BaseModel)
]


def _mirror_models() -> set[str]:
    return {
        n
        for n, obj in vars(schemas).items()
        if isinstance(obj, type)
        and issubclass(obj, BaseModel)
        and obj.__module__ == schemas.__name__
        and n != "Strict"
    }


def test_snapshot_models_are_all_mirrored() -> None:
    framework = {"HTTPValidationError", "ValidationError"}
    missing = {n for n in _snapshot_schemas() if n not in MIRRORED and n not in framework}
    assert not missing
    assert {"ChatRequest", "ResumeRequest", "Decision", "PageContext"} <= set(MIRRORED)


def test_every_mirror_model_is_pinned_by_the_snapshot_or_the_event_fixture() -> None:
    pinned = set(MIRRORED) | set(_event_schemas())
    assert _mirror_models() == pinned
    assert len(pinned) == 16


@pytest.mark.parametrize("name", sorted(_event_schemas()))
def test_event_model_schema_equals_ai_service_fixture(name: str) -> None:
    mirror: type[BaseModel] = getattr(schemas, name)
    assert mirror.model_json_schema() == _event_schemas()[name]


@pytest.mark.parametrize("name", MIRRORED)
def test_model_schema_equals_ai_service_snapshot(name: str) -> None:
    mirror: type[BaseModel] = getattr(schemas, name)
    assert _rebase(mirror.model_json_schema()) == _snapshot_schemas()[name]


@pytest.mark.parametrize("name", list(BUILT))
def test_builders_equal_ai_service_fixtures(name: str) -> None:
    fixture = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    assert BUILT[name] == fixture


def test_builders_reject_naive_timestamps() -> None:
    with pytest.raises(ValueError, match="timezone-aware"):
        user_prompt("x", datetime(2026, 1, 1))  # noqa: DTZ001


def test_builder_timestamp_keeps_microseconds_in_utc() -> None:
    at = datetime(2026, 12, 11, 10, 0, 0, 123456, tzinfo=UTC)
    assert user_prompt("x", at)["parts"][0]["timestamp"] == "2026-12-11T10:00:00.123456Z"
