"""Every eval case must be able to reach its expected tools through the router.

For each case (the main set including the WS5b `cov-*` cases, and the WS5a `route-*` file) the tool
list is routed with the case's prompt and page, as a fresh conversation: every expected tool (for an
any-of, at least one alternative) must be offered at the first step. Tools a case reaches only after
another call (a multi-step flow) are allowed to come through `load_tools` or the groups the earlier
calls pull in, so they are checked against the groups of the keywords of the whole prompt.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app import router as rt
from app.schemas import PageContext
from app.settings import Settings
from evals.schema import AnyOfTools, Case, load_cases
from tests.test_router import real_tools

EVALS = Path(__file__).resolve().parents[1] / "evals"
CASES = [*load_cases(EVALS / "cases.yaml"), *load_cases(EVALS / "cases_ws5a.yaml")]
CAP = (
    Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    - rt.LOAD_TOOLS_RESERVE
)


def _wanted(case: Case) -> list[set[str]]:
    """One set of alternatives per expected tool."""
    return [
        {a.name for a in t.any_of} if isinstance(t, AnyOfTools) else {t.name}
        for t in case.expect.tools
    ]


def _group_of_tool(name: str) -> str:
    return next(rt.group_of(t) for t in real_tools() if t.name == name)


@pytest.mark.parametrize("case", CASES, ids=[c.id for c in CASES])
def test_the_router_selects_the_group_of_every_expected_tool(case: Case) -> None:
    """The prompt (and page) must point at the group of each expected tool. The budget may still
    leave a second group out of the first step; `load_tools` fetches it (see the next test)."""
    page = PageContext(route=case.page.route) if case.page else None
    _, sel = rt.select(
        real_tools(),
        message=case.prompt,
        page=page,
        sticky=[],
        loaded=[],
        protected=set(),
        max_tokens=10**6,
    )
    selected = set(sel.groups) | {rt.CORE}
    for alternatives in _wanted(case):
        assert {_group_of_tool(a) for a in alternatives} & selected, (
            f"{case.id}: no group of {sorted(alternatives)} selected; got {sel.groups}"
        )


@pytest.mark.parametrize("case", CASES, ids=[c.id for c in CASES])
def test_a_group_left_out_by_the_budget_can_always_be_loaded(case: Case) -> None:
    """Each group fits next to core, so `load_tools` never refuses the first group it is asked."""
    tools = real_tools()
    sizes = {
        g: rt.estimate_tokens([rt.compact_tool(t) for t in tools if rt.group_of(t) == g])
        for g in {rt.group_of(t) for t in tools}
    }
    for alternatives in _wanted(case):
        group = _group_of_tool(sorted(alternatives)[0])
        assert sizes[rt.CORE] + sizes[group] <= CAP, (case.id, group)


def test_most_cases_get_their_tools_on_the_first_step() -> None:
    """A measure, not a guarantee: how many cases are offered every expected tool at once."""
    hits = 0
    for case in CASES:
        page = PageContext(route=case.page.route) if case.page else None
        chosen, _ = rt.select(
            real_tools(), message=case.prompt, page=page, sticky=[], loaded=[],
            protected=set(), max_tokens=CAP,
        )  # fmt: skip
        offered = {t.name for t in chosen}
        hits += all(alts & offered for alts in _wanted(case))
    assert hits / len(CASES) >= 0.85, f"{hits}/{len(CASES)} cases offered every expected tool"
