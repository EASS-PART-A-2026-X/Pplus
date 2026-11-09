from __future__ import annotations

import re
import tokenize
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[2] / "app"

# Path (relative to backend/) -> number of `float` NAME tokens. Must stay empty.
ALLOWLIST: dict[str, int] = {}

_HEBREW = re.compile("[֐-׿יִ-ﭏ]")
_MESSAGES = "app/platform/messages.py"


def test_no_float_in_app() -> None:
    found: dict[str, int] = {}
    for path in sorted(APP_DIR.rglob("*.py")):
        with path.open("rb") as f:
            n = sum(
                1
                for t in tokenize.tokenize(f.readline)
                if t.type == tokenize.NAME and t.string == "float"
            )
        if n:
            found[path.relative_to(APP_DIR.parent).as_posix()] = n
    assert found == ALLOWLIST


def test_no_hebrew_outside_messages() -> None:
    offenders = [
        rel
        for path in sorted(APP_DIR.rglob("*.py"))
        if (rel := path.relative_to(APP_DIR.parent).as_posix()) != _MESSAGES
        and _HEBREW.search(path.read_text(encoding="utf-8"))
    ]
    assert offenders == []
