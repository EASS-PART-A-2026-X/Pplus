"""Fail unless backend/uv.lock exists and every registry source is public PyPI.

Stdlib only, so it can run before any dependency install. Prints counts only, never URLs.
"""

from __future__ import annotations

import sys
import tomllib
from pathlib import Path

PYPI = "https://pypi.org/simple"
DEFAULT_LOCK = Path(__file__).resolve().parents[1] / "uv.lock"


def check(lock: Path) -> str | None:
    """Return an error message, or None when the lock is acceptable."""
    if not lock.is_file():
        return "generate uv.lock off-network: see README"
    data = tomllib.loads(lock.read_text(encoding="utf-8"))
    registries = [
        pkg["source"]["registry"]
        for pkg in data.get("package", [])
        if "registry" in pkg.get("source", {})
    ]
    if not registries:
        return "uv.lock has no registry sources: regenerate off-network, see README"
    bad = sum(1 for r in registries if r != PYPI)
    if bad:
        return (
            f"{bad} package source(s) in uv.lock are not public PyPI: "
            "regenerate off-network, see README"
        )
    return None


def main(argv: list[str]) -> int:
    lock = Path(argv[1]) if len(argv) > 1 else DEFAULT_LOCK
    error = check(lock)
    if error:
        sys.stderr.write(f"{error}\n")
        return 1
    sys.stdout.write("uv.lock registry sources OK\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
