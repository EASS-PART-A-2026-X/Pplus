from __future__ import annotations

import re
from pathlib import Path

MAKEFILE = Path(__file__).resolve().parents[2] / "Makefile"
_VAR = re.compile(r"^[A-Za-z_.]+[ \t]*[:?+]?=")
_TARGET = re.compile(r"^[A-Za-z0-9_.$()-]+[ \t]*:(?!=)")


def test_no_raw_control_characters() -> None:
    text = MAKEFILE.read_text(encoding="utf-8")
    bad = [c for c in text if (ord(c) < 32 and c not in "\t\n") or c == "\x7f"]
    assert not bad


def test_recipe_lines_are_tab_indented() -> None:
    in_recipe = False
    for no, line in enumerate(MAKEFILE.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        if line.startswith("\t"):
            assert in_recipe, f"line {no}: recipe line outside a target"
        else:
            is_var = bool(_VAR.match(line))
            assert is_var or _TARGET.match(line), f"line {no}: missing separator: {line!r}"
            in_recipe = not is_var
