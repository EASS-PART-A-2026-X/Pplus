"""Per-package coverage gate: reads coverage.json (pytest --cov-report=json)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

THRESHOLD = 90.0
PACKAGES = ("app/modules/ledger", "app/modules/documents")


def package_percent(files: dict[str, dict[str, dict[str, int]]], package: str) -> float | None:
    covered = statements = 0
    for name, data in files.items():
        if name.replace("\\", "/").startswith(package + "/"):
            covered += int(data["summary"]["covered_lines"])
            statements += int(data["summary"]["num_statements"])
    if statements == 0:
        return None
    return 100.0 * covered / statements


def run(path: Path, packages: tuple[str, ...] = PACKAGES, threshold: float = THRESHOLD) -> int:
    if not path.exists():
        sys.stderr.write(f"coverage gate: {path} not found (run the tests first)\n")
        return 1
    files = json.loads(path.read_text(encoding="utf-8"))["files"]
    failed = False
    for package in packages:
        pct = package_percent(files, package)
        if pct is None:
            sys.stdout.write(f"FAIL {package}: no coverage data\n")
            failed = True
        elif pct < threshold:
            sys.stdout.write(f"FAIL {package}: {pct:.1f}% < {threshold:.0f}%\n")
            failed = True
        else:
            sys.stdout.write(f"OK   {package}: {pct:.1f}% >= {threshold:.0f}%\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run(Path(sys.argv[1] if len(sys.argv) > 1 else "coverage.json")))
