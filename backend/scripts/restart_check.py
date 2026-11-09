"""Restart / persistence check (spec §9.2 `make restart-check`, §9.4).

Needs the compose stack up and seeded (`make up && make seed`). Creates an item through
the API, restarts the stack with `docker compose down` / `up`, reads the item back and
exits non-zero when it is missing or differs. `down` never removes the pplus_pgdata
volume. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from typing import Any, Final

COMPARED_FIELDS: Final = ("sku", "name_he", "version")
_POLL_SECONDS: Final = 2.0
_HTTP_TIMEOUT_SECONDS: Final = 10.0


class CheckError(Exception):
    """A step failed; the message says which."""


def compare(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """Names of the compared fields whose values differ (missing counts as different)."""
    return [f for f in COMPARED_FIELDS if before.get(f) != after.get(f)]


def http_json(
    method: str,
    url: str,
    body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, Any]:
    """One JSON request; returns (status, parsed body or None). Connection errors → (0, None)."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)  # noqa: S310  # http(s) URL from --base-url
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    for name, value in (headers or {}).items():
        request.add_header(name, value)
    try:
        with urllib.request.urlopen(request, timeout=_HTTP_TIMEOUT_SECONDS) as response:  # noqa: S310  # same URL
            raw = response.read()
            status = int(response.status)
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    except (urllib.error.URLError, OSError):
        return 0, None
    try:
        return status, json.loads(raw) if raw else None
    except ValueError:
        return status, None


def run_compose(args: list[str]) -> int:
    """Run a `docker compose` command, streaming its output; returns the exit code."""
    return subprocess.run(args, check=False).returncode  # noqa: S603  # fixed argv, no shell


def _say(message: str) -> None:
    sys.stdout.write(f"{message}\n")
    sys.stdout.flush()


def _wait_ready(base_url: str, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while True:
        status, _ = http_json("GET", f"{base_url}/readyz")
        if status == 200:  # noqa: PLR2004  # HTTP OK
            return
        if time.monotonic() >= deadline:
            msg = f"{base_url}/readyz not 200 after {timeout:.0f} s (last status {status})"
            raise CheckError(msg)
        time.sleep(_POLL_SECONDS)


def _first(base_url: str, path: str, field: str) -> str:
    status, body = http_json("GET", f"{base_url}{path}?limit=1")
    items = body.get("items") if isinstance(body, dict) else None
    if status != 200 or not items:  # noqa: PLR2004  # HTTP OK
        msg = f"GET {path} returned {status} with no rows: run `make seed` first"
        raise CheckError(msg)
    return str(items[0][field])


def _create_item(base_url: str) -> dict[str, Any]:
    category_id = _first(base_url, "/categories", "id")
    uom = _first(base_url, "/uoms", "code")
    sku = f"RESTART-{secrets.token_hex(4)}"
    body = {
        "sku": sku,
        "name_he": f"בדיקת הפעלה מחדש {sku}",
        "category_id": category_id,
        "base_uom_code": uom,
        "display_uom_code": uom,
        "reorder_point": "0",
    }
    # A random (v4) key: the stdlib has no uuid7 before Python 3.14, and the key is opaque.
    idem_key = str(uuid.UUID(bytes=secrets.token_bytes(16), version=4))
    status, item = http_json(
        "POST", f"{base_url}/items", body, headers={"Idempotency-Key": idem_key}
    )
    if status != 201 or not isinstance(item, dict):  # noqa: PLR2004  # HTTP Created
        msg = f"POST /items returned {status}: {item}"
        raise CheckError(msg)
    return item


def _compose(compose_file: str, env_file: str | None, *args: str) -> None:
    argv = ["docker", "compose", "-f", compose_file]
    if env_file:
        argv += ["--env-file", env_file]
    argv += list(args)
    _say(f"restart-check: {' '.join(argv)}")
    code = run_compose(argv)
    if code != 0:
        msg = f"docker compose {' '.join(args)} exited {code}"
        raise CheckError(msg)


def _check(args: argparse.Namespace) -> str:
    base = args.base_url.rstrip("/")
    _wait_ready(base, args.timeout)
    before = _create_item(base)
    item_id = str(before["id"])
    _say(f"restart-check: created item {item_id} ({before['sku']}); restarting the stack")
    _compose(args.compose_file, args.env_file, "down")
    _compose(args.compose_file, args.env_file, "up", "-d", "--wait", "api")
    _wait_ready(base, args.timeout)
    status, after = http_json("GET", f"{base}/items/{item_id}")
    if status != 200 or not isinstance(after, dict):  # noqa: PLR2004  # HTTP OK
        msg = f"GET /items/{item_id} after restart returned {status}"
        raise CheckError(msg)
    differing = compare(before, after)
    if differing:
        detail = ", ".join(f"{f}: {before.get(f)!r} != {after.get(f)!r}" for f in differing)
        msg = f"item {item_id} changed across the restart: {detail}"
        raise CheckError(msg)
    return item_id


def _parse(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://localhost:8000/api/v1")
    parser.add_argument("--compose-file", default="../compose.yaml")
    parser.add_argument(
        "--env-file", default=".env", help="passed to docker compose; '' to omit (default .env)"
    )
    parser.add_argument("--timeout", type=float, default=90.0, help="readiness wait, seconds")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse(argv)
    try:
        item_id = _check(args)
    except CheckError as e:
        sys.stderr.write(f"restart-check: FAILED: {e}\n")
        return 1
    _say(f"restart-check: OK {item_id}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
