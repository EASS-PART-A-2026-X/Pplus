from __future__ import annotations

import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2]
MAKEFILE = BACKEND / "Makefile"
README = BACKEND / "README.md"


def _phony_targets() -> set[str]:
    text = MAKEFILE.read_text(encoding="utf-8")
    match = re.search(r"^\.PHONY:(.*)$", text, re.M)
    assert match, "Makefile has no .PHONY line"
    return set(match.group(1).split())


def _defined_targets() -> set[str]:
    text = MAKEFILE.read_text(encoding="utf-8")
    return set(re.findall(r"^([a-z][a-z0-9-]*):(?!=)", text, re.M))


def test_every_make_target_mentioned_in_readme_exists() -> None:
    readme = README.read_text(encoding="utf-8")
    mentioned = set(re.findall(r"\bmake ([a-z][a-z0-9-]*)", readme))
    assert mentioned, "README mentions no make targets"
    assert mentioned - _defined_targets() == set()


def test_backend_readme_mentions_every_phony_target() -> None:
    readme = README.read_text(encoding="utf-8")
    missing = {
        t for t in _phony_targets() if not re.search(rf"make {re.escape(t)}(?![a-z-])", readme)
    }
    assert missing == set()
