"""The root README's configuration table stays in step with `.env.example`.

Spec §9.5 item 7 asks for a table of every variable in `.env.example` in the root README. The
two files are edited by hand, so this guards against drift: every variable in the template has a
row, and every active default in the template is the default the README shows.
"""

from __future__ import annotations

import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2]
ENV_EXAMPLE = BACKEND / ".env.example"
ROOT_README = BACKEND.parent / "README.md"

_ASSIGN = re.compile(r"^(#?)\s*([A-Z][A-Z0-9_]*)=(.*)$")
_INLINE_COMMENT = re.compile(r"\s+#.*$")
_ROW = re.compile(r"^\|\s*`([A-Z][A-Z0-9_]*)`\s*\|\s*(.*?)\s*\|")


def _template() -> dict[str, str | None]:
    """Variable -> default from `.env.example`; None for a commented-out (optional) line."""
    out: dict[str, str | None] = {}
    for line in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines():
        m = _ASSIGN.match(line.strip())
        if m:
            commented, name, value = m.groups()
            out[name] = None if commented else _INLINE_COMMENT.sub("", value).strip()
    return out


def _readme_table() -> dict[str, str]:
    """Variable -> Default cell (backticks removed) from the root README's Configuration section."""
    text = ROOT_README.read_text(encoding="utf-8")
    section = text.split("\n## Configuration\n", 1)[1].split("\n## ", 1)[0]
    out: dict[str, str] = {}
    for line in section.splitlines():
        m = _ROW.match(line)
        if m:
            name, default = m.groups()
            if len(default) >= 2 and default.startswith("`") and default.endswith("`"):
                default = default[1:-1]
            out[name] = default
    return out


def test_readme_lists_every_env_example_variable() -> None:
    missing = set(_template()) - set(_readme_table())
    assert not missing, f"add to the root README's Configuration table: {sorted(missing)}"


def test_readme_defaults_match_env_example() -> None:
    table = _readme_table()
    drift = {
        name: (value, table[name])
        for name, value in _template().items()
        if value is not None and name in table and table[name] != value
    }
    assert not drift, f".env.example value vs README default: {drift}"
