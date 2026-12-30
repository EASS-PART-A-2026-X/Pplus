"""A regex escape that lost its backslash is silent: in a plain string it is a control character."""

from __future__ import annotations

import ast
from pathlib import Path

from app.router_keywords import KEYWORDS

ROOT = Path(__file__).resolve().parents[1]
CONTROL = "".join(chr(c) for c in (0, 7, 8, 11, 12))


def _bad_constants(path: Path) -> list[str]:
    return [
        f"{path.name}:{node.lineno}"
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and any(c in node.value for c in CONTROL)
    ]


def test_no_string_constant_holds_a_control_character() -> None:
    bad = [
        hit
        for path in [*(ROOT / "app").rglob("*.py"), *(ROOT / "tests").rglob("*.py")]
        for hit in _bad_constants(path)
    ]
    assert not bad, f"control characters in string constants (use a raw string): {bad}"


def test_every_compiled_keyword_pattern_is_free_of_control_characters() -> None:
    for rule in KEYWORDS:
        assert not any(c in rule.pattern.pattern for c in CONTROL), rule.pattern.pattern[:60]
