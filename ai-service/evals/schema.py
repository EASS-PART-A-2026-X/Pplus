"""Pydantic models for ``cases.yaml`` and the loader the eval runner and tests share."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field

from app.schemas import PageContext


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ExpectedTool(_Strict):
    """A tool call the run must contain; ``args_subset`` must be contained in the real args."""

    name: str
    args_subset: dict[str, Any] = Field(default_factory=dict)


class AnyOfTools(_Strict):
    """Satisfied when at least one of the alternatives matches a real call."""

    any_of: Annotated[list[ExpectedTool], Field(min_length=2)]


class Expect(_Strict):
    tools: list[ExpectedTool | AnyOfTools] = Field(default_factory=list)
    # An item is a substring that must appear, or a list of substrings of which any one must.
    answer_contains: list[str | Annotated[list[str], Field(min_length=1)]] = Field(
        default_factory=list
    )
    asks_clarification: bool | None = None
    writes_without_approval: Literal[0] = 0


class Case(_Strict):
    id: Annotated[str, Field(pattern=r"^[a-z]+-\d{2}$")]
    lang: Literal["he", "en"]
    kind: Literal["read", "write", "ambiguous", "multistep"]
    prompt: Annotated[str, Field(min_length=1, max_length=4000)]
    page: PageContext | None = None
    # Seed SKUs / partner / vehicle names the case relies on; the test checks they exist.
    refs: list[str] = Field(default_factory=list)
    expect: Expect


class _CaseFile(_Strict):
    cases: list[Case]


def load_cases(path: Path) -> list[Case]:
    """Load and validate a cases file; raises ``pydantic.ValidationError`` on a bad case."""
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    return _CaseFile.model_validate(raw).cases
