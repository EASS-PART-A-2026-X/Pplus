"""`scripts/restart_check.py` (spec §9.2, §9.4) without Docker: HTTP and compose are faked.

The end-to-end run (`make restart-check` against the compose stack) is Phase 6's Done-when.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "restart_check", Path(__file__).resolve().parents[2] / "scripts" / "restart_check.py"
)
assert _SPEC is not None
assert _SPEC.loader is not None
restart_check = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(restart_check)

BASE = "http://api.test/api/v1"


def test_compare_reports_changed_fields() -> None:
    before = {"sku": "A", "name_he": "א", "version": 1}
    assert restart_check.compare(before, {"sku": "A", "name_he": "ב", "version": 1}) == ["name_he"]
    assert restart_check.compare(before, {"sku": "A", "name_he": "א", "version": 1}) == []
    assert restart_check.compare(before, {"sku": "A", "name_he": "א"}) == ["version"]


class FakeStack:
    """In-memory stand-in for the API and `docker compose`."""

    def __init__(self, *, lose_item: bool = False, mutate: bool = False) -> None:
        self.items: dict[str, dict[str, Any]] = {}
        self.calls: list[str] = []
        self.compose: list[list[str]] = []
        self.lose_item = lose_item
        self.mutate = mutate
        self.headers: dict[str, str] = {}

    def http(  # noqa: PLR0911  # one branch per faked endpoint
        self,
        method: str,
        url: str,
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, Any]:
        path = url.removeprefix(BASE).split("?", 1)[0]
        self.calls.append(f"{method} {path}")
        if path == "/readyz":
            return 200, {"status": "ready"}
        if path == "/categories":
            return 200, {"items": [{"id": "cat-1"}], "next_cursor": None}
        if path == "/uoms":
            return 200, {"items": [{"code": "unit"}], "next_cursor": None}
        if method == "POST" and path == "/items":
            assert body is not None
            self.headers = dict(headers or {})
            item = {**body, "id": "item-1", "version": 1}
            self.items["item-1"] = item
            return 201, item
        if method == "GET" and path.startswith("/items/"):
            found = self.items.get(path.removeprefix("/items/"))
            if found is None:
                return 404, {"code": "item.not_found"}
            return 200, {**found, "name_he": "שונה"} if self.mutate else found
        return 404, {}

    def run(self, args: list[str]) -> int:
        self.compose.append(args)
        if self.lose_item and "down" in args:
            self.items.clear()
        return 0


def _main(stack: FakeStack, monkeypatch: pytest.MonkeyPatch, *extra: str) -> int:
    monkeypatch.setattr(restart_check, "http_json", stack.http)
    monkeypatch.setattr(restart_check, "run_compose", stack.run)
    monkeypatch.setattr(restart_check.time, "sleep", lambda _s: None)
    code: int = restart_check.main(["--base-url", BASE, "--compose-file", "c.yaml", *extra])
    return code


def test_main_happy_path(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stack = FakeStack()
    assert _main(stack, monkeypatch) == 0
    assert "restart-check: OK item-1" in capsys.readouterr().out
    item = stack.items["item-1"]
    assert item["sku"].startswith("RESTART-")
    assert item["category_id"] == "cat-1"
    assert item["base_uom_code"] == item["display_uom_code"] == "unit"
    assert "Idempotency-Key" in stack.headers
    assert [a[-3:] if "up" in a else a[-1:] for a in stack.compose] == [
        ["down"],
        ["-d", "--wait", "api"],
    ]
    assert stack.compose[0][:3] == ["docker", "compose", "-f"]
    assert stack.calls.index("POST /items") < stack.calls.index("GET /items/item-1")


def test_main_reports_mismatch(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert _main(FakeStack(mutate=True), monkeypatch) == 1
    assert "name_he" in capsys.readouterr().err


def test_main_reports_lost_item(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert _main(FakeStack(lose_item=True), monkeypatch) == 1
    assert "404" in capsys.readouterr().err


def test_main_fails_when_compose_fails(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stack = FakeStack()
    monkeypatch.setattr(restart_check, "http_json", stack.http)
    monkeypatch.setattr(restart_check, "run_compose", lambda _args: 3)
    assert restart_check.main(["--base-url", BASE]) == 1
    assert "docker compose" in capsys.readouterr().err


def test_main_times_out_when_not_ready(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    ticks = iter(range(0, 1000, 10))
    monkeypatch.setattr(restart_check, "http_json", lambda *_a, **_k: (503, {}))
    monkeypatch.setattr(restart_check.time, "sleep", lambda _s: None)
    monkeypatch.setattr(restart_check.time, "monotonic", lambda: float(next(ticks)))
    assert restart_check.main(["--base-url", BASE, "--timeout", "30"]) == 1
    assert "readyz" in capsys.readouterr().err


def test_main_fails_without_seeded_catalog(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def http(method: str, url: str, *_a: Any, **_k: Any) -> tuple[int, Any]:
        if url.endswith("/readyz"):
            return 200, {}
        return 200, {"items": [], "next_cursor": None}

    monkeypatch.setattr(restart_check, "http_json", http)
    assert restart_check.main(["--base-url", BASE]) == 1
    assert "make seed" in capsys.readouterr().err
