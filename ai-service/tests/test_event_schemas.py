"""Pins the JSON schema of every event/payload model the backend mirrors.

The OpenAPI snapshot only holds the request models; `tests/fixtures/event_schemas.json` covers
the rest, and the backend's `tests/unit/test_ai_contract.py` compares its mirror against it.
Regenerate after an intentional change with:

    UPDATE_EVENT_SCHEMAS=1 uv run pytest tests/test_event_schemas.py
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from app import schemas

FIXTURE = Path(__file__).parent / "fixtures" / "event_schemas.json"
MODELS: tuple[type[BaseModel], ...] = (
    schemas.ToolResult,
    schemas.PreviewLine,
    schemas.Preview,
    schemas.PendingOut,
    schemas.CallMeta,
    schemas.ToolStart,
    schemas.ToolEnd,
    schemas.TextDelta,
    schemas.Queued,
    schemas.ApprovalRequired,
    schemas.Done,
    schemas.ErrorEvent,
)


def _current() -> dict[str, Any]:
    return {m.__name__: m.model_json_schema() for m in MODELS}


def _dump(data: dict[str, Any]) -> str:
    return json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def test_event_schemas_match_the_committed_fixture() -> None:
    current = _current()
    if os.environ.get("UPDATE_EVENT_SCHEMAS") == "1":
        FIXTURE.write_text(_dump(current), encoding="utf-8")
    committed = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert committed == current, (
        "event schemas changed: run `UPDATE_EVENT_SCHEMAS=1 uv run pytest "
        "tests/test_event_schemas.py` and mirror the change in backend/app/ai_client/schemas.py"
    )
