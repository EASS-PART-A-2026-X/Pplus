"""The Task 18a evaluation set: it loads, has the agreed mix, and only names real things."""

from __future__ import annotations

import ast
from collections import Counter
from pathlib import Path
from typing import Any

import pytest
import yaml

from evals.schema import AnyOfTools, Case, ExpectedTool, load_cases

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
    assert len(cases) >= 30
    assert len({c.id for c in cases}) == len(cases)


def test_mix_per_kind_and_language(cases: list[Case]) -> None:
    assert Counter(c.kind for c in cases) == {
        "read": 12,
        "write": 10,
        "ambiguous": 4,
        "multistep": 4,
    }
    assert Counter(c.lang for c in cases) == {"he": 26, "en": 4}


def test_seed_references_exist(cases: list[Case]) -> None:
    items = _yaml("items.yaml")["items"]
    partners = _yaml("partners.yaml")
    fleet = _yaml("fleet.yaml")
    known = {i["sku"] for i in items}
    known |= {p["name"] for p in partners["customers"] + partners["suppliers"]}
    known |= {v["name"] for v in fleet["vehicles"]}
    for case in cases:
        for ref in case.refs:
            assert ref in known, f"{case.id}: unknown seed reference {ref!r}"


def test_search_queries_match_seed_names(cases: list[Case]) -> None:
    items = _yaml("items.yaml")["items"]
    partners = _yaml("partners.yaml")
    haystacks = [
        *(f"{i['sku']} {i['name_he']} {i['name_en']}" for i in items),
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
    assert len(tools) == 30
    for case in cases:
        for tool in _flat(case):
            assert tool.name in tools, f"{case.id}: unknown tool {tool.name}"
            extra = set(tool.args_subset) - tools[tool.name]
            assert not extra, f"{case.id}: {tool.name} has no parameters {extra}"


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
    src = (MCP_APP / "tools_read.py").read_text(encoding="utf-8")
    return {
        n.name
        for n in ast.walk(ast.parse(src))
        if isinstance(n, ast.AsyncFunctionDef | ast.FunctionDef)
        and any(_is_tool_decorator(d) for d in n.decorator_list)
    }


def test_enum_values_and_item_patch_keys_are_real(cases: list[Case]) -> None:
    _, params, patch = _literals()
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
