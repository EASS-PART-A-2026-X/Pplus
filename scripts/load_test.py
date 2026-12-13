"""Load test of the EX3 assistant: N concurrent users through the backend's assistant API.

Each virtual user owns one conversation and keeps asking a read-only question ("כמה שקיות יש?")
for `--duration` seconds, one turn at a time, like a person at the panel. Reported per user
count: completed turns and throughput, latency p50/p95/p99 and time to first event of completed
turns, how many turns waited in the model queue (`queued` events), were refused (`assistant.busy`,
HTTP 429 daily cap) or failed, with an error-rate. Output is a table plus optional JSON.

Two ways to run, both with the SCRIPTED model (no GPU, no Ollama):

    # a private compose project (never `pplus`): builds, seeds, runs every user count, removes it
    python scripts/load_test.py --stack --users 1,5,20,50 --duration 30 --delay-ms 1000 --slots 1

    # an already running backend (a dev stack with AI_MODE=test, or with --real a real model)
    python scripts/load_test.py --base-url http://127.0.0.1:8005/api/v1 --users 5 --duration 30

`--delay-ms` is the artificial pause of every scripted model response (a scripted turn makes two
model calls, so one turn takes about twice that). `--slots`, `--queue-max` and `--queue-wait` set
MODEL_SLOTS_PER_ENDPOINT, QUEUE_MAX_LENGTH and QUEUE_MAX_WAIT_SECONDS of the stack.

`--real` (NOT run by the hardening work; needs the GPU and Ollama on the host, `ollama pull` of
CHAT_MODEL) makes `--stack` start the ai-service with AI_MODE=real instead of the scripted model
and ignores `--delay-ms`; use it to fill the real-model numbers of docs/assistant-capacity.md. It
must not run while an eval or another job uses the same GPU.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stack_smoke import SmokeError, Stack, uuid7, wait_ready  # sibling script

QUESTION = "כמה שקיות יש?"
SSE = {"Accept": "text/event-stream"}


@dataclass
class Turn:
    outcome: str  # done | an error code | http_<status> | transport
    seconds: float
    first_event: float | None
    queued: bool


@dataclass
class Result:
    users: int
    seconds: float
    turns: list[Turn] = field(default_factory=list)

    def summary(self) -> dict[str, Any]:
        done = [t for t in self.turns if t.outcome == "done"]
        total = len(self.turns)
        lat = sorted(t.seconds for t in done)
        first = sorted(t.first_event for t in done if t.first_event is not None)
        busy = sum(1 for t in self.turns if t.outcome == "assistant.busy")
        errors = sum(1 for t in self.turns if t.outcome not in ("done", "assistant.busy"))
        outcomes: dict[str, int] = {}
        for t in self.turns:
            outcomes[t.outcome] = outcomes.get(t.outcome, 0) + 1
        return {
            "users": self.users,
            "duration_s": round(self.seconds, 1),
            "turns": total,
            "completed": len(done),
            "throughput_per_min": round(len(done) / self.seconds * 60, 1) if self.seconds else 0,
            "latency_p50_s": pct(lat, 50),
            "latency_p95_s": pct(lat, 95),
            "latency_p99_s": pct(lat, 99),
            "first_event_p50_s": pct(first, 50),
            "first_event_p95_s": pct(first, 95),
            "queued_rate": rate(sum(1 for t in self.turns if t.queued), total),
            "busy_rate": rate(busy, total),
            "error_rate": rate(errors, total),
            "outcomes": outcomes,
        }


def pct(values: list[float], p: int) -> float | None:
    if not values:
        return None
    if len(values) == 1:
        return round(values[0], 2)
    cuts = statistics.quantiles(values, n=100, method="inclusive")
    return round(cuts[min(max(p, 1), 99) - 1], 2)


def rate(count: int, total: int) -> float:
    return round(count / total, 3) if total else 0.0


async def one_turn(client: httpx.AsyncClient, base: str, cid: str, turn_timeout: float) -> Turn:
    started = time.monotonic()
    first: float | None = None
    queued = False
    final = "transport"
    try:
        async with client.stream(
            "POST",
            f"{base}/assistant/conversations/{cid}/messages",
            json={"text": QUESTION},
            headers={"Idempotency-Key": uuid7(), **SSE},
            timeout=turn_timeout,
        ) as response:
            if response.status_code != 200:  # noqa: PLR2004
                return Turn(
                    f"http_{response.status_code}", time.monotonic() - started, None, queued=False
                )
            event = ""
            async for line in response.aiter_lines():
                if line.startswith("event:"):
                    event = line[6:].strip()
                    if first is None:
                        first = time.monotonic() - started
                    queued = queued or event == "queued"
                elif line.startswith("data:") and event in ("done", "error", "approval_required"):
                    data = json.loads(line[5:])
                    final = "done" if event == "done" else str(data.get("code", event))
                    break
    except (httpx.HTTPError, ValueError):
        final = "transport"
    return Turn(final, time.monotonic() - started, first, queued)


async def user_loop(
    client: httpx.AsyncClient, base: str, until: float, turns: list[Turn], turn_timeout: float
) -> None:
    try:
        r = await client.post(
            f"{base}/assistant/conversations", json={}, headers={"Idempotency-Key": uuid7()}
        )
        r.raise_for_status()
        cid = r.json()["id"]
    except (httpx.HTTPError, ValueError, KeyError):
        turns.append(Turn("setup_failed", 0.0, None, queued=False))
        return
    while time.monotonic() < until:
        turns.append(await one_turn(client, base, cid, turn_timeout))
        if turns[-1].outcome == "assistant.busy":
            await asyncio.sleep(1)  # a person reads the message and retries


async def run_users(base: str, users: int, duration: float, turn_timeout: float) -> Result:
    limits = httpx.Limits(max_connections=users + 5, max_keepalive_connections=users + 5)
    async with httpx.AsyncClient(
        limits=limits, trust_env=False, timeout=httpx.Timeout(turn_timeout)
    ) as client:
        started = time.monotonic()
        result = Result(users, 0)
        await asyncio.gather(
            *(
                user_loop(client, base, started + duration, result.turns, turn_timeout)
                for _ in range(users)
            )
        )
        result.seconds = time.monotonic() - started
        return result


def table(rows: list[dict[str, Any]]) -> str:
    cols = [
        ("users", "users"),
        ("completed", "done"),
        ("throughput_per_min", "turns/min"),
        ("latency_p50_s", "p50 s"),
        ("latency_p95_s", "p95 s"),
        ("latency_p99_s", "p99 s"),
        ("first_event_p95_s", "1st-ev p95"),
        ("queued_rate", "queued"),
        ("busy_rate", "busy"),
        ("error_rate", "errors"),
    ]
    lines = ["  ".join(f"{h:>10}" for _, h in cols)]
    lines += ["  ".join(f"{r[k]!s:>10}" for k, _ in cols) for r in rows]
    return "\n".join(lines)


def stack_overrides(args: argparse.Namespace) -> dict[str, str]:
    env = {
        "AI_MODE": "real" if args.real else "test",
        "MODEL_SLOTS_PER_ENDPOINT": str(args.slots),
        "QUEUE_MAX_LENGTH": str(args.queue_max),
        "QUEUE_MAX_WAIT_SECONDS": str(args.queue_wait),
        "ASSISTANT_MAX_TURNS_PER_DAY": "1000000",  # one dev user: the cap is not under test
        # Every keyed request holds a transaction while its idempotency claim takes a second
        # connection, so the default pool (5 + 10) deadlocks at about 8 concurrent writers
        # (QueuePool timeout, 500). Size it for the peak (see docs/assistant-capacity.md).
        "DB_POOL_SIZE": "60",
        "DB_MAX_OVERFLOW": "40",
    }
    if not args.real:
        env["SCRIPTED_DELAY_MS"] = str(args.delay_ms)
    return env


def run_stack(args: argparse.Namespace, users: list[int]) -> list[dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="pplus-load-") as tmp:
        stack = Stack(args.project, Path(tmp), image_tag="load", overrides=stack_overrides(args))
        try:
            stack.compose("up", "-d", "--build", "--wait", "api", "ai-service", "mcp-server")
            wait_ready(stack)
            stack.compose("--profile", "tools", "run", "--rm", "seed")
            return measure(stack.api, users, args)
        finally:
            stack.compose("down", "-v", "--remove-orphans", check_rc=False)
            stack.remove_images()


def measure(base: str, users: list[int], args: argparse.Namespace) -> list[dict[str, Any]]:
    rows = []
    for n in users:
        sys.stdout.write(f"running {n} user(s) for {args.duration:.0f}s ...\n")
        sys.stdout.flush()
        result = asyncio.run(run_users(base, n, args.duration, args.turn_timeout))
        rows.append(result.summary())
        sys.stdout.write(f"  -> {rows[-1]}\n")
    return rows


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--users", default="1,5,20,50", help="comma list of concurrent user counts")
    p.add_argument("--duration", type=float, default=30, help="seconds per user count")
    p.add_argument("--turn-timeout", type=float, default=120, help="client timeout per turn (s)")
    p.add_argument(
        "--base-url", help="an existing backend's API root, e.g. http://127.0.0.1:8005/api/v1"
    )
    p.add_argument("--stack", action="store_true", help="build and use a private compose project")
    p.add_argument("--project", default="pplus-load", help="compose project name for --stack")
    p.add_argument("--delay-ms", type=int, default=1000, help="scripted model delay per response")
    p.add_argument("--slots", type=int, default=1, help="MODEL_SLOTS_PER_ENDPOINT")
    p.add_argument("--queue-max", type=int, default=8, help="QUEUE_MAX_LENGTH")
    p.add_argument("--queue-wait", type=int, default=30, help="QUEUE_MAX_WAIT_SECONDS")
    p.add_argument(
        "--real", action="store_true", help="real model (needs GPU/Ollama; see docstring)"
    )
    p.add_argument("--json", type=Path, help="also write the rows as JSON")
    args = p.parse_args()
    users = [int(u) for u in args.users.split(",")]
    if args.stack == bool(args.base_url):
        p.error("give exactly one of --stack or --base-url")
    try:
        rows = run_stack(args, users) if args.stack else measure(args.base_url, users, args)
    except SmokeError as exc:
        sys.stderr.write(f"LOAD TEST FAILED: {exc}\n")
        return 1
    sys.stdout.write(table(rows) + "\n")
    if args.json:
        args.json.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
