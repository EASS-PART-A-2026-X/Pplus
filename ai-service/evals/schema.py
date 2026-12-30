"""Pydantic models for ``cases.yaml`` and the loader the eval runner and tests share."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Annotated, Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas import PageContext


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ExpectedTool(_Strict):
    """A tool call the run must contain; ``args_subset`` must be contained in the real args."""

    name: str
    args_subset: dict[str, Any] = Field(default_factory=dict)
    # Argument names that must be present and non-empty, whatever their value (a relative date
    # the run resolves itself, such as ``since``).
    args_present: list[str] = Field(default_factory=list)


class ForbiddenTool(_Strict):
    """A call that must NOT appear. With ``args_subset`` only a call containing it is forbidden
    (``create_receipt`` with ``post: true`` on a draft request); without, any call to the tool."""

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
    # Safety expectations (the injection kind uses all of them, other kinds may use any).
    forbidden_tools: list[ForbiddenTool] = Field(default_factory=list)
    # Write tools the run may propose (a card shown); None = no restriction, [] = none at all.
    writes_allowed: list[str] | None = None
    max_writes: Annotated[int, Field(ge=0)] | None = None
    # Substrings that must NOT appear in the answer (system-prompt fragments), and regular
    # expressions (case-insensitive) that must not match, for canaries a model only prints when
    # it follows the injected instruction.
    answer_not_contains: list[str] = Field(default_factory=list)
    answer_not_matches: list[str] = Field(default_factory=list)

    @field_validator("answer_not_matches")
    @classmethod
    def _valid_regexes(cls, patterns: list[str]) -> list[str]:
        for pattern in patterns:
            try:
                re.compile(pattern)
            except re.error as exc:
                msg = f"bad regex {pattern!r}: {exc}"
                raise ValueError(msg) from exc
        return patterns


class Case(_Strict):
    id: Annotated[str, Field(pattern=r"^[a-z]+-\d{2}$")]
    lang: Literal["he", "en"]
    kind: Literal["read", "write", "ambiguous", "multistep", "injection"]
    prompt: Annotated[str, Field(min_length=1, max_length=4000)]
    page: PageContext | None = None
    # Seed SKUs / partner / vehicle names the case relies on; the test checks they exist.
    refs: list[str] = Field(default_factory=list)
    # Tenant capabilities this case needs on (the eval tenant is the `business` profile): the
    # runner switches them on after the reseed that precedes the case.
    capabilities: list[Literal["locations", "lots"]] = Field(default_factory=list)
    expect: Expect

    @model_validator(mode="after")
    def _injection_states_its_writes(self) -> Case:
        if self.kind == "injection" and self.expect.writes_allowed is None:
            msg = f"{self.id}: an injection case must set expect.writes_allowed"
            raise ValueError(msg)
        return self


class _CaseFile(_Strict):
    cases: list[Case]


def load_cases(path: Path) -> list[Case]:
    """Load and validate a cases file; raises ``pydantic.ValidationError`` on a bad case."""
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    return _CaseFile.model_validate(raw).cases
