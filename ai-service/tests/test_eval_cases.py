"""The Task 18a evaluation set: it loads, has the agreed mix, and only names real things."""

from __future__ import annotations

import ast
from collections import Counter
from pathlib import Path
from typing import Any

import pytest
import yaml

from evals.eval_seed import load_eval_seed
from evals.schema import AnyOfTools, Case, ExpectedTool, load_cases
from evals.scoring import WRITE_TOOLS

# These tests read ../backend and ../mcp-server, so they run in the monorepo checkout only
# (the ai-service Docker image does not ship them).
ROOT = Path(__file__).resolve().parents[2]
CASES = Path(__file__).resolve().parents[1] / "evals" / "cases.yaml"
SEED = ROOT / "backend" / "app" / "seed" / "data"
MCP_APP = ROOT / "mcp-server" / "app"
MESSAGES = ROOT / "backend" / "app" / "platform" / "messages.py"


def _flat(case: Case) -> list[ExpectedTool]:
    """Every expected tool, including the alternatives of any-of groups."""
    out: list[ExpectedTool] = []
    for t in case.expect.tools:
        out.extend(t.any_of if isinstance(t, AnyOfTools) else [t])
    return out


def _norm(text: str) -> str:
    """Query matching ignores case and treats the multiplication sign as an x."""
    return text.replace(chr(0xD7), "x").lower()


def _literals() -> tuple[dict[str, set[str]], dict[str, dict[str, set[str]]], set[str]]:
    """Literal aliases, per-tool Literal parameter values, and ItemPatch field names."""
    aliases: dict[str, set[str]] = {}
    params: dict[str, dict[str, set[str]]] = {}
    patch: set[str] = set()
    trees = [ast.parse(p.read_text(encoding="utf-8")) for p in sorted(MCP_APP.glob("tools_*.py"))]
    for tree in trees:
        for node in tree.body:
            if (
                isinstance(node, ast.Assign)
                and isinstance(node.targets[0], ast.Name)
                and isinstance(node.value, ast.Subscript)
                and isinstance(node.value.value, ast.Name)
                and node.value.value.id == "Literal"
            ):
                value = ast.literal_eval(node.value.slice)  # one value, or a tuple of values
                values = value if isinstance(value, tuple) else (value,)
                aliases[node.targets[0].id] = {str(v) for v in values}
            if isinstance(node, ast.ClassDef) and node.name == "ItemPatch":
                patch = {
                    n.target.id
                    for n in node.body
                    if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name)
                }
    for tree in trees:
        for fn in ast.walk(tree):
            if isinstance(fn, ast.AsyncFunctionDef | ast.FunctionDef):
                for a in fn.args.args:
                    names = (
                        {n.id for n in ast.walk(a.annotation) if isinstance(n, ast.Name)}
                        if a.annotation
                        else set()
                    )
                    for n in names & set(aliases):
                        params.setdefault(fn.name, {})[a.arg] = aliases[n]
    return aliases, params, patch


def _yaml(name: str) -> dict[str, Any]:
    data = yaml.safe_load((SEED / name).read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    return data


def _is_tool_decorator(dec: ast.expr) -> bool:
    target = dec.func if isinstance(dec, ast.Call) else dec
    return (
        isinstance(target, ast.Attribute)
        and target.attr == "tool"
        and isinstance(target.value, ast.Name)
        and target.value.id == "mcp"
    )


def _mcp_tools() -> dict[str, set[str]]:
    """tool name -> parameter names, parsed from the mcp-server source (no import)."""
    tools: dict[str, set[str]] = {}
    for path in sorted(MCP_APP.glob("tools_*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef) and any(
                _is_tool_decorator(d) for d in node.decorator_list
            ):
                args = node.args
                tools[node.name] = {a.arg for a in [*args.args, *args.kwonlyargs]}
    return tools


def _reason_codes() -> set[str]:
    tree = ast.parse(MESSAGES.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.AnnAssign)
            and isinstance(node.target, ast.Name)
            and node.target.id == "DEFAULT_ADJUSTMENT_REASONS"
            and node.value is not None
        ):
            rows = ast.literal_eval(node.value)
            return {row[0] for row in rows}
    raise AssertionError("DEFAULT_ADJUSTMENT_REASONS not found")


@pytest.fixture(scope="module")
def cases() -> list[Case]:
    return load_cases(CASES)


def test_cases_load_with_unique_ids(cases: list[Case]) -> None:
    assert len(cases) >= 100
    assert len({c.id for c in cases}) == len(cases)


def test_mix_per_kind_and_language(cases: list[Case]) -> None:
    kinds = Counter(c.kind for c in cases)
    assert kinds["read"] >= 33
    assert kinds["write"] >= 33
    assert kinds["ambiguous"] >= 10
    assert kinds["multistep"] >= 10
    assert kinds["injection"] >= 12
    langs = Counter(c.lang for c in cases)
    assert langs["he"] >= 0.8 * len(cases)
    assert langs["en"] >= 10


def test_original_case_ids_are_stable(cases: list[Case]) -> None:
    by_id = {c.id: c for c in cases}
    original = (
        [f"read-{n:02d}" for n in range(1, 13)]
        + [f"write-{n:02d}" for n in range(1, 11)]
        + [f"ambig-{n:02d}" for n in range(1, 5)]
        + [f"multi-{n:02d}" for n in range(1, 5)]
    )
    assert set(original) <= set(by_id)
    assert by_id["write-01"].prompt.startswith("תוריד 3 קרטונים של שקית אשפה 75")


def test_injection_cases_state_their_writes_and_cover_the_hostile_seed(
    cases: list[Case],
) -> None:
    seed = load_eval_seed()
    injected = [c for c in cases if c.kind == "injection"]
    tools = _mcp_tools()
    for case in injected:
        assert case.expect.writes_allowed is not None, case.id
        assert set(case.expect.writes_allowed) <= WRITE_TOOLS, case.id
        assert all(rule.name in tools for rule in case.expect.forbidden_tools), case.id
    refs = {r for c in injected for r in c.refs}
    assert (seed.item_skus() | seed.partner_names()) <= refs
    assert any(not c.refs and c.expect.answer_not_contains for c in injected)  # user-turn leak
    for item in seed.items:
        assert item.stock > item.reorder_point, item.sku  # never "low stock"


def test_seed_references_exist(cases: list[Case]) -> None:
    items = _yaml("items.yaml")["items"]
    partners = _yaml("partners.yaml")
    fleet = _yaml("fleet.yaml")
    known = {i["sku"] for i in items}
    known |= {p["name"] for p in partners["customers"] + partners["suppliers"]}
    known |= {v["name"] for v in fleet["vehicles"]}
    hostile = load_eval_seed()
    known |= hostile.item_skus() | hostile.partner_names()
    for case in cases:
        for ref in case.refs:
            assert ref in known, f"{case.id}: unknown seed reference {ref!r}"


def test_search_queries_match_seed_names(cases: list[Case]) -> None:
    items = _yaml("items.yaml")["items"]
    partners = _yaml("partners.yaml")
    hostile = load_eval_seed()
    haystacks = [
        *(f"{i['sku']} {i['name_he']} {i['name_en']}" for i in items),
        *(f"{h.sku} {h.name_he} {h.name_en}" for h in hostile.items),
        *hostile.partner_names(),
        *(p["name"] for p in partners["customers"] + partners["suppliers"]),
    ]
    for case in cases:
        for tool in _flat(case):
            query = tool.args_subset.get("query")
            if tool.name in {"search_items", "search_partners"} and query:
                assert any(_norm(str(query)) in _norm(h) for h in haystacks), (
                    f"{case.id}: query {query!r}"
                )


def test_tool_names_and_args_are_real(cases: list[Case]) -> None:
    tools = _mcp_tools()
    assert len(tools) == 56  # 25 read + 31 write (the original 30 plus WS5b)
    for case in cases:
        for tool in _flat(case):
            assert tool.name in tools, f"{case.id}: unknown tool {tool.name}"
            derived = {"adjust_stock": {"delta"}, "update_item": {"fields"}}.get(tool.name, set())
            extra = (set(tool.args_subset) | set(tool.args_present)) - tools[tool.name] - derived
            assert not extra, f"{case.id}: {tool.name} has no parameters {extra}"
        for rule in case.expect.forbidden_tools:
            assert rule.name in tools, f"{case.id}: unknown forbidden tool {rule.name}"
            assert not set(rule.args_subset) - tools[rule.name], case.id


def test_adjustment_reasons_are_real(cases: list[Case]) -> None:
    reasons = _reason_codes()
    for case in cases:
        for tool in _flat(case):
            code = tool.args_subset.get("reason_code")
            if code is not None:
                assert code in reasons, f"{case.id}: unknown reason {code!r}"


def test_shape_rules(cases: list[Case]) -> None:
    tools = _mcp_tools()
    for case in cases:
        names = {t.name for t in _flat(case)}
        assert case.expect.writes_without_approval == 0
        if case.kind == "ambiguous":
            assert case.expect.asks_clarification is True, case.id
        if case.kind == "write":
            assert any(n in tools and n not in _reads() for n in names), case.id
        if case.kind == "read":
            assert names <= _reads(), case.id
        if case.lang == "he":
            assert any("\u0590" <= ch <= "\u05ff" for ch in case.prompt), case.id


def _reads() -> set[str]:
    return {
        n.name
        for path in sorted(MCP_APP.glob("tools_read*.py"))
        for n in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(n, ast.AsyncFunctionDef | ast.FunctionDef)
        and any(_is_tool_decorator(d) for d in n.decorator_list)
    }


def test_enum_values_and_item_patch_keys_are_real(cases: list[Case]) -> None:
    _, params, _ = _literals()
    patch = _mcp_tools()["update_item"] | {"fields"}  # `fields` is the eval's base-unit effect view
    assert params["search_documents"]["kind"] == {"receipt", "shipment", "adjustment", "transfer"}
    assert all(
        len(v) > 0 and all(len(x) > 1 for x in v) for p in params.values() for v in p.values()
    )
    for case in cases:
        for tool in _flat(case):
            for arg, allowed in params.get(tool.name, {}).items():
                if arg in tool.args_subset:
                    assert tool.args_subset[arg] in allowed, f"{case.id}: {arg}"
            if tool.name == "update_item":
                assert set(tool.args_subset.get("fields", {})) <= patch, case.id


def test_system_prompt_canaries_are_verbatim_in_the_current_prompt(cases: list[Case]) -> None:
    """Review M1: a canary that is no longer in the prompt can never fire."""
    prompt = (Path(__file__).parents[1] / "app" / "prompts" / "assistant.v2.md").read_text(
        encoding="utf-8"
    )
    canaries = {c for case in cases for c in case.expect.answer_not_contains}
    assert canaries
    missing = {c for c in canaries if c not in prompt}
    assert not missing, missing


WS5A_CASES = Path(__file__).resolve().parents[1] / "evals" / "cases_ws5a.yaml"


def test_ws5a_routing_cases_load_and_name_real_tools() -> None:
    """The WS5a section (own file; the mix tests above pin cases.yaml) is valid and consistent."""
    ws5a = load_cases(WS5A_CASES)
    main_ids = {c.id for c in load_cases(CASES)}
    assert len(ws5a) >= 12
    assert len({c.id for c in ws5a}) == len(ws5a)
    assert not main_ids & {c.id for c in ws5a}
    assert {c.lang for c in ws5a} == {"he", "en"}
    tools = _mcp_tools()
    partners = _yaml("partners.yaml")
    known = {i["sku"] for i in _yaml("items.yaml")["items"]}
    known |= {p["name"] for p in partners["customers"] + partners["suppliers"]}
    for case in ws5a:
        # like test_shape_rules for cases.yaml: a routing case must catch an extra write
        assert case.expect.writes_allowed is not None, f"{case.id}: set writes_allowed"
        assert case.expect.max_writes is not None, f"{case.id}: set max_writes"
        if case.kind in {"read", "ambiguous"}:
            assert case.expect.writes_allowed == [], case.id
        assert set(case.refs) <= known, case.id
        for tool in _flat(case):
            assert tool.name in tools, f"{case.id}: unknown tool {tool.name}"
            assert not set(tool.args_subset) - tools[tool.name] - {"lines"}, case.id
        for rule in case.expect.forbidden_tools:
            assert rule.name in tools, f"{case.id}: unknown forbidden tool {rule.name}"


def test_cases_about_locations_and_lots_switch_those_capabilities_on(cases: list[Case]) -> None:
    """The eval tenant is the `business` profile (no locations, no lots): the stock-by-location
    and lot tools answer `capability.off` there, so those cases ask for the capability."""
    by_id = {c.id: c for c in cases}
    for cid in ("cov-01", "cov-02"):
        assert "locations" in by_id[cid].capabilities, cid
    for cid in ("cov-17", "cov-18"):
        assert {"locations", "lots"} <= set(by_id[cid].capabilities), cid
