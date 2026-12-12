"""Full-stack smoke test of the EX3 assistant (Task 17): backend <-> ai-service <-> mcp-server.

Brings up the compose stack under its OWN project name (never `pplus`, so a developer's running
stack, ports and database volume are left alone), seeds it, and drives the assistant over HTTP
with the scripted `AI_MODE=test` model:

1. "הוסף 1" -> an approval card -> approve -> stock rises by exactly 1.
2. The same approval again with the same Idempotency-Key replays; a fresh key is refused; stock
   does not move a second time.
3. mcp-server stopped -> a message ends in an `error` event, `GET /items` is still 200.
4. `docker compose config` shows no DATABASE_URL / POSTGRES_PASSWORD / ASSISTANT_TOKEN_SECRET
   (names or values) for ai-service and mcp-server.

Exits non-zero on the first failure and always removes its own project: containers, the database
volume and the three images tagged `smoke` (removed by name with `docker rmi`; shared base images
such as postgres are never touched). Standard library only; needs Docker. Run from anywhere:

    python scripts/stack_smoke.py [--project pplus-smoke] [--keep]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
COMPOSE_FILE = ROOT / "compose.yaml"
ENV_EXAMPLE = ROOT / "backend" / ".env.example"
IMAGES = ("pplus-api", "pplus-ai-service", "pplus-mcp-server")
FORBIDDEN = ("DATABASE_URL", "POSTGRES_PASSWORD", "ASSISTANT_TOKEN_SECRET")
SECRET_VARS = ("ASSISTANT_TOKEN_SECRET", "AI_SERVICE_SECRET", "PREVIEW_SECRET")
HTTP_TIMEOUT = 150


class SmokeError(Exception):
    """A smoke step failed; the message says which."""


def say(message: str) -> None:
    sys.stdout.write(f"{message}\n")
    sys.stdout.flush()


def check(condition: object, message: str) -> None:
    if not condition:
        raise SmokeError(message)
    say(f"  ok: {message}")


def uuid7() -> str:
    """A UUIDv7 (the API's Idempotency-Key format); Python 3.12 has no uuid.uuid7."""
    millis = int(time.time() * 1000)
    value = (millis << 80) | (7 << 76) | (secrets.randbits(12) << 64)
    value |= (0b10 << 62) | secrets.randbits(62)
    return str(uuid.UUID(int=value))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class Stack:
    """One compose project: its env file, ports and docker commands."""

    def __init__(
        self,
        project: str,
        workdir: Path,
        *,
        image_tag: str = "smoke",
        overrides: dict[str, str] | None = None,
    ) -> None:
        if project == "pplus":
            msg = "refusing to use the developer's own compose project 'pplus'"
            raise SmokeError(msg)
        self.project = project
        self.image_tag = image_tag
        self.overrides = {"AI_MODE": "test", **(overrides or {})}
        self.api_port = free_port()
        self.env_file = workdir / "backend.env"
        self.secrets = {name: secrets.token_hex(16) for name in (*SECRET_VARS, "PG")}
        self.env = {
            **os.environ,
            "COMPOSE_PROJECT_NAME": project,
            "BACKEND_ENV_FILE": self.env_file.as_posix(),
            "DB_PORT": str(free_port()),
            "API_PORT": str(self.api_port),
            "PGDATA_VOLUME": f"{project}_pgdata",
            "IMAGE_TAG": image_tag,
            # Compose interpolation prefers the process environment over --env-file, so the
            # generated secrets go into the process env too: secrets exported in the developer's
            # shell must not win over the ones written to this stack's env file.
            **{name: self.secrets[name] for name in SECRET_VARS},
            "POSTGRES_PASSWORD": self.secrets["PG"],
            **self.overrides,
        }
        self._write_env_file()

    @property
    def api(self) -> str:
        return f"http://127.0.0.1:{self.api_port}/api/v1"

    def _write_env_file(self) -> None:
        lines = []
        for line in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines():
            name = line.split("=", 1)[0]
            if name in SECRET_VARS:
                line = f"{name}={self.secrets[name]}"  # noqa: PLW2901
            elif name == "POSTGRES_PASSWORD":
                line = f"{name}={self.secrets['PG']}"  # noqa: PLW2901
            elif name == "MIGRATION_DATABASE_URL":
                line = (  # noqa: PLW2901
                    f"{name}=postgresql+asyncpg://pplus_migrator:{self.secrets['PG']}@db:5432/pplus"
                )
            elif name in self.overrides:
                line = f"{name}={self.overrides[name]}"  # noqa: PLW2901
            lines.append(line)
        self.env_file.write_text("\n".join(lines) + "\n", encoding="utf-8")

    def remove_images(self) -> None:
        """Delete this stack's own tagged images by name (never shared base images)."""
        refs = [f"{name}:{self.image_tag}" for name in IMAGES]
        subprocess.run(  # noqa: S603  # fixed argv, no shell
            ["docker", "rmi", *refs],  # noqa: S607
            env=self.env,
            check=False,
            capture_output=True,
        )

    def argv(self, *args: str) -> list[str]:
        """A `docker compose` command line bound to this project and env file (posix paths)."""
        return [
            "docker",
            "compose",
            "-p",
            self.project,
            "-f",
            COMPOSE_FILE.as_posix(),
            "--env-file",
            self.env_file.as_posix(),
            *args,
        ]

    def compose(
        self, *args: str, capture: bool = False, check_rc: bool = True
    ) -> subprocess.CompletedProcess[str]:
        cmd = self.argv(*args)
        proc = subprocess.run(  # noqa: S603  # fixed argv, no shell
            cmd, env=self.env, check=False, text=True, encoding="utf-8", capture_output=capture
        )
        if check_rc and proc.returncode != 0:
            msg = f"`docker compose {' '.join(args)}` exited {proc.returncode}"
            raise SmokeError(msg + (f"\n{proc.stderr}" if capture else ""))
        return proc


def http(
    method: str,
    url: str,
    body: dict[str, Any] | None = None,
    *,
    headers: dict[str, str] | None = None,
    stream: bool = False,
) -> tuple[int, Any]:
    """One request; (status, parsed JSON) or, with `stream`, (status, [(event, data), ...])."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)  # noqa: S310  # local http URL
    request.add_header("Accept", "text/event-stream" if stream else "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    for name, value in (headers or {}).items():
        request.add_header(name, value)
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT) as response:  # noqa: S310
            raw, status = response.read(), int(response.status)
    except urllib.error.HTTPError as exc:
        raw, status = exc.read(), exc.code
    except (urllib.error.URLError, OSError):
        return 0, None
    text = raw.decode("utf-8")
    if stream and status == 200:  # noqa: PLR2004
        return status, parse_sse(text)
    try:
        return status, json.loads(text) if text else None
    except ValueError:
        return status, text


def parse_sse(text: str) -> list[tuple[str, dict[str, Any]]]:
    events = []
    for block in text.replace("\r\n", "\n").strip().split("\n\n"):
        name, data = "", []
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].removeprefix(" "))
        if name:
            events.append((name, json.loads("\n".join(data))))
    return events


def post_sse(url: str, body: dict[str, Any], key: str) -> list[tuple[str, dict[str, Any]]]:
    status, events = http("POST", url, body, headers={"Idempotency-Key": key}, stream=True)
    if status != 200:  # noqa: PLR2004
        msg = f"POST {url} -> {status}: {events}"
        raise SmokeError(msg)
    return list(events)


def wait_ready(stack: Stack, timeout: float = 120) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status, _ = http("GET", f"{stack.api}/readyz")
        if status == 200:  # noqa: PLR2004
            return
        time.sleep(2)
    msg = "api never became ready"
    raise SmokeError(msg)


def on_hand_by_item(stack: Stack) -> dict[str, Decimal]:
    status, page = http("GET", f"{stack.api}/items?limit=200")
    check(status == 200, "GET /items answers 200")  # noqa: PLR2004
    return {i["id"]: Decimal(i["stat"]["on_hand"]) for i in page["items"]}


# --- the scenarios -------------------------------------------------------------------------


def scenario_add_and_approve(stack: Stack) -> None:
    say("scenario: approve an assistant stock adjustment")
    before = on_hand_by_item(stack)
    check(len(before) > 0, "the seed created items")
    status, conv = http(
        "POST", f"{stack.api}/assistant/conversations", {}, headers={"Idempotency-Key": uuid7()}
    )
    check(status == 201, "conversation created")  # noqa: PLR2004
    base = f"{stack.api}/assistant/conversations/{conv['id']}"

    events = post_sse(f"{base}/messages", {"text": "הוסף 1"}, uuid7())
    names = [name for name, _ in events]
    check(names[-1] == "approval_required", f"the turn pauses for approval ({names})")
    actions = events[-1][1]["actions"]
    check(len(actions) == 1 and actions[0]["tool"] == "adjust_stock", "one adjust_stock card")
    check(on_hand_by_item(stack) == before, "nothing is posted before approval")

    decide = {
        "turn": actions[0]["turn"],
        "decisions": [{"tool_call_id": actions[0]["tool_call_id"], "approved": True}],
    }
    key = uuid7()
    events = post_sse(f"{base}/actions", decide, key)
    check(events[-1][0] == "done", f"approval ends in done ({[n for n, _ in events]})")
    after = on_hand_by_item(stack)
    changed = {i: after[i] - before[i] for i in before if after[i] != before[i]}
    check(
        len(changed) == 1 and next(iter(changed.values())) == Decimal(1),
        f"exactly one item gained exactly 1 ({changed})",
    )

    replay = post_sse(f"{base}/actions", decide, key)
    check([n for n, _ in replay] == ["done"], "same key replays the finished batch")
    check(on_hand_by_item(stack) == after, "the replay did not post again")
    status, problem = http(
        "POST",
        f"{base}/actions",
        decide,
        headers={"Idempotency-Key": uuid7()},
        stream=True,
    )
    check(status == 409, f"a new key on a decided card is refused ({status} {problem})")  # noqa: PLR2004
    check(on_hand_by_item(stack) == after, "stock did not move a second time")


def scenario_mcp_outage(stack: Stack) -> None:
    say("scenario: mcp-server down")
    stack.compose("stop", "mcp-server")
    status, conv = http(
        "POST", f"{stack.api}/assistant/conversations", {}, headers={"Idempotency-Key": uuid7()}
    )
    check(status == 201, "conversation created while mcp-server is down")  # noqa: PLR2004
    events = post_sse(
        f"{stack.api}/assistant/conversations/{conv['id']}/messages", {"text": "כמה יש?"}, uuid7()
    )
    check(events[-1][0] == "error", f"the message ends in an error event ({events[-1]})")
    status, _ = http("GET", f"{stack.api}/items?limit=5")
    check(status == 200, "GET /items is still 200")  # noqa: PLR2004
    status, _ = http("GET", f"{stack.api}/readyz")
    check(status == 200, "/readyz is still 200")  # noqa: PLR2004


def scenario_secrets_isolation(stack: Stack) -> None:
    say("scenario: ai-service and mcp-server never see the backend secrets")
    config = json.loads(stack.compose("config", "--format", "json", capture=True).stdout)
    forbidden_values = [stack.secrets["ASSISTANT_TOKEN_SECRET"], stack.secrets["PG"]]
    for name in ("ai-service", "mcp-server"):
        dumped = json.dumps(config["services"][name])
        leaked = [f for f in FORBIDDEN if re.search(rf"\b{f}\b", dumped)]
        leaked += [v for v in forbidden_values if v in dumped]
        check(not leaked, f"{name} config contains none of {', '.join(FORBIDDEN)} ({leaked})")
    check("env_file" not in config["services"]["ai-service"], "ai-service has no env_file")
    check("env_file" not in config["services"]["mcp-server"], "mcp-server has no env_file")


def run(stack: Stack) -> None:
    say(f"stack project {stack.project}: api on :{stack.api_port}")
    scenario_secrets_isolation(stack)
    stack.compose("up", "-d", "--build", "--wait", "api", "ai-service", "mcp-server")
    wait_ready(stack)
    stack.compose("--profile", "tools", "run", "--rm", "seed")
    scenario_add_and_approve(stack)
    scenario_mcp_outage(stack)


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--project", default="pplus-smoke", help="compose project name")
    parser.add_argument("--keep", action="store_true", help="leave the stack running afterwards")
    args = parser.parse_args()
    if args.project == "pplus":
        sys.stderr.write("refusing to use the developer's own compose project 'pplus'\n")
        return 2
    with tempfile.TemporaryDirectory(prefix="pplus-smoke-") as tmp:
        stack = Stack(args.project, Path(tmp))
        try:
            run(stack)
        except Exception as exc:  # any failure fails the smoke, then cleans up
            sys.stderr.write(f"\nSMOKE FAILED: {exc}\n")
            stack.compose("logs", "--tail", "60", check_rc=False)
            return 1
        finally:
            if not args.keep:
                stack.compose("down", "-v", "--remove-orphans", check_rc=False)
                stack.remove_images()
    say("\nSMOKE PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
