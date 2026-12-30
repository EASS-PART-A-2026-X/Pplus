"""Run the EX3 assistant evaluation (ai-service/evals) against a private compose stack.

Brings up the stack under its OWN project name (default `pplus-eval`, never `pplus`: the
developer's own stack, ports and `pplus_pgdata` volume are never touched), seeds it, runs
`python -m evals.run` from `ai-service/` against it and always removes the project again
(containers, volume and the three images tagged `eval`).

    python scripts/eval_stack.py --mode real --model qwen3:8b --think off
    python scripts/eval_stack.py --mode real --repeat 3   # three passes, CI per kind
    python scripts/eval_stack.py --mode test          # scripted model, no Ollama

`--mode test` is the deterministic run that proves the harness works (CI); `--mode real` talks to
the Ollama on the host (OLLAMA_URL, default http://host.docker.internal:11434 as seen from the
containers). Standard library only; needs Docker, make and uv. Normally started by
`make eval` / `make eval-test` in `ai-service/`.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

from stack_smoke import ROOT, SmokeError, Stack, http, say, wait_ready

AI_SERVICE = ROOT / "ai-service"


def eval_command(stack: Stack, args: argparse.Namespace) -> list[str]:
    db_cmd = stack.argv("exec", "-T", "db", "psql", "-U", "pplus_migrator", "-d", "pplus", "-Atq")
    reset_cmd = ["make", "-C", (ROOT / "backend").as_posix(), "reseed"]
    cmd = [
        "uv",
        "run",
        "python",
        "-m",
        "evals.run",
        "--stack",
        f"http://127.0.0.1:{stack.api_port}",
        "--mode",
        "deterministic" if args.mode == "test" else "real",
        "--model",
        "scripted-test" if args.mode == "test" else args.model,
        "--think",
        "off" if args.mode == "test" else args.think,
        "--db-cmd",
        subprocess.list2cmdline(db_cmd) if sys.platform == "win32" else " ".join(db_cmd),
        "--reset-cmd",
        " ".join(reset_cmd),
    ]
    if args.cases:
        cmd += ["--cases", args.cases]
    if args.only:
        cmd += ["--only", *args.only]
    if args.repeat > 1:
        cmd += ["--repeat", str(args.repeat)]
    return cmd


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--mode", choices=["real", "test"], default="real")
    parser.add_argument("--model", default="qwen3:8b")
    parser.add_argument("--think", choices=["on", "off"], default="off")
    parser.add_argument("--project", default="pplus-eval", help="compose project name")
    parser.add_argument(
        "--cases", help="cases file (default evals/cases.yaml), e.g. evals/cases_ws5a.yaml"
    )
    parser.add_argument("--only", nargs="*", help="run only these case ids")
    parser.add_argument("--repeat", type=int, default=1, help="run every case N times")
    parser.add_argument("--keep", action="store_true", help="leave the stack running afterwards")
    args = parser.parse_args()
    if args.project == "pplus":
        sys.stderr.write("refusing to use the developer's own compose project 'pplus'\n")
        return 2
    overrides = {
        "AI_MODE": args.mode,
        "CHAT_MODEL": args.model,
        "CHAT_THINK": "true" if args.think == "on" else "false",
        # The reseed replaces the tenant and user rows (new ids): never reuse a cached principal.
        "PRINCIPAL_CACHE_TTL_SECONDS": "0",
    }
    code = 1
    with tempfile.TemporaryDirectory(prefix="pplus-eval-") as tmp:
        stack = Stack(args.project, Path(tmp), image_tag="eval", overrides=overrides)
        try:
            say(f"eval stack {stack.project}: api on :{stack.api_port}, mode {args.mode}")
            stack.compose("up", "-d", "--build", "--wait", "api", "ai-service", "mcp-server")
            wait_ready(stack)
            stack.compose("--profile", "tools", "run", "--rm", "seed")
            status, _ = http("GET", f"{stack.api}/items?limit=1")
            if status != 200:  # noqa: PLR2004
                sys.stderr.write(f"seeded stack answers {status}\n")
                return 1
            code = subprocess.run(  # noqa: S603  # fixed argv, no shell
                eval_command(stack, args), cwd=AI_SERVICE, env=stack.env, check=False
            ).returncode
        except (SmokeError, OSError) as exc:
            sys.stderr.write(f"\nEVAL SETUP FAILED: {exc}\n")
            stack.compose("logs", "--tail", "40", check_rc=False)
        finally:
            if not args.keep:
                stack.compose("down", "-v", "--remove-orphans", check_rc=False)
                stack.remove_images()
    return code


if __name__ == "__main__":
    sys.exit(main())
