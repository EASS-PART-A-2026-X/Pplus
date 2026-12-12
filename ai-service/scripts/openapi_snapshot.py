"""OpenAPI snapshot: write or check `openapi.snapshot.json`.

`python scripts/openapi_snapshot.py` rewrites the snapshot from `create_app().openapi()`;
`--check` prints a unified diff and exits 1 when the committed file differs.
"""

from __future__ import annotations

import argparse
import difflib
import json
import sys
from pathlib import Path
from typing import Final

SERVICE_DIR: Final = Path(__file__).resolve().parents[1]
SNAPSHOT: Final = SERVICE_DIR / "openapi.snapshot.json"


def generate() -> str:
    """The canonical JSON text of the current OpenAPI document."""
    sys.path.insert(0, str(SERVICE_DIR))
    from pydantic import SecretStr  # noqa: PLC0415

    from app.main import create_app  # noqa: PLC0415
    from app.settings import Settings  # noqa: PLC0415

    settings = Settings(
        _env_file=None,
        preview_secret=SecretStr("x"),
        ai_service_secret=SecretStr("x"),
    )
    spec = create_app(settings).openapi()
    return json.dumps(spec, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="diff against the committed file")
    args = parser.parse_args(argv)
    text = generate()
    if not args.check:
        with SNAPSHOT.open("w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        sys.stdout.write(f"wrote {SNAPSHOT.name}\n")
        return 0
    current = SNAPSHOT.read_text(encoding="utf-8") if SNAPSHOT.exists() else ""
    if current == text:
        return 0
    diff = difflib.unified_diff(
        current.splitlines(keepends=True),
        text.splitlines(keepends=True),
        fromfile=f"{SNAPSHOT.name} (committed)",
        tofile=f"{SNAPSHOT.name} (generated)",
    )
    sys.stdout.writelines(diff)
    sys.stderr.write("OpenAPI snapshot is out of date: run `make openapi-snapshot` and commit it\n")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
