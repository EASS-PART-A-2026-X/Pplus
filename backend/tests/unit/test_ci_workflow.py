from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import yaml

WORKFLOWS = Path(__file__).resolve().parents[3] / ".github" / "workflows"
CI = WORKFLOWS / "ci.yml"
LOCK = WORKFLOWS / "lock.yml"


def _load() -> dict[Any, Any]:
    data = yaml.safe_load(CI.read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    return data


def test_jobs_present() -> None:
    jobs = _load()["jobs"]
    assert set(jobs) == {
        "lock-check",
        "lint",
        "type",
        "test",
        "migrations",
        "docker",
        "audit",
        "openapi",
        "ai-service",
        "mcp-server",
        "stack-smoke",
        "eval-test",
    }


def test_every_uv_sync_is_frozen_and_cache_keys_on_lock() -> None:
    text = CI.read_text(encoding="utf-8")
    syncs = re.findall(r"uv sync.*", text)
    assert syncs
    assert all("--frozen" in s for s in syncs)
    exports = re.findall(r"uv export.*", text)
    assert exports
    assert all("--frozen" in e for e in exports)
    data = _load()
    default_wd = data["defaults"]["run"]["working-directory"]
    assert default_wd == "backend"
    checked = 0
    no_uv = {"lock-check", "stack-smoke"}  # stdlib-only jobs: nothing to cache
    for name, job in data["jobs"].items():
        wd = job.get("defaults", {}).get("run", {}).get("working-directory", default_wd)
        for step in job["steps"]:
            glob = step.get("with", {}).get("cache-dependency-glob")
            if glob is not None:
                # Each job keys its cache on the lock file of the project it syncs.
                assert f"{wd}/uv.lock" in glob.split(), name
                checked += 1
    assert checked == len(data["jobs"]) - len(no_uv)  # every other job sets up uv
    for name in no_uv:
        assert not any("setup-uv" in s.get("uses", "") for s in data["jobs"][name]["steps"])


def test_lock_workflow_is_manual_and_uses_public_pypi() -> None:
    assert LOCK.is_file()
    data = yaml.safe_load(LOCK.read_text(encoding="utf-8"))
    triggers = data[True] if True in data else data["on"]  # PyYAML parses `on` as True
    assert set(triggers) == {"workflow_dispatch"}
    text = LOCK.read_text(encoding="utf-8")
    assert "--default-index https://pypi.org/simple" in text
    assert data["env"]["UV_NO_CONFIG"] == "1"
    assert data["permissions"] == {"contents": "read"}
    steps = data["jobs"]["lock"]["steps"]
    assert any("check_lock.py" in s.get("run", "") for s in steps)


def test_lock_check_job_gates_every_other_job() -> None:
    jobs = _load()["jobs"]
    assert "lock-check" in jobs
    assert not any("uv sync" in s.get("run", "") for s in jobs["lock-check"]["steps"])
    assert any("check_lock.py" in s.get("run", "") for s in jobs["lock-check"]["steps"])
    for name, job in jobs.items():
        if name != "lock-check":
            assert "lock-check" in job["needs"], name


def test_concurrency_cancels_in_progress() -> None:
    assert _load()["concurrency"]["cancel-in-progress"] is True


def test_test_job_opts_in_to_truncate() -> None:
    steps = _load()["jobs"]["test"]["steps"]
    envs = [s.get("env", {}) for s in steps]
    assert any(e.get("TEST_DATABASE_ALLOW_TRUNCATE") == "1" for e in envs)


def test_stack_smoke_runs_the_script_from_the_repo_root() -> None:
    job = _load()["jobs"]["stack-smoke"]
    assert job["defaults"]["run"]["working-directory"] == "."
    assert any("scripts/stack_smoke.py" in s.get("run", "") for s in job["steps"])


def test_eval_test_job_runs_the_scripted_eval_from_ai_service() -> None:
    job = _load()["jobs"]["eval-test"]
    assert job["defaults"]["run"]["working-directory"] == "ai-service"
    assert any(s.get("run") == "make eval-test" for s in job["steps"])


def test_migrations_job_round_trips_the_latest_migration() -> None:
    steps = _load()["jobs"]["migrations"]["steps"]
    runs = [s.get("run", "") for s in steps]
    assert any(
        "alembic upgrade head" in r
        and "alembic downgrade -1" in r
        and r.rstrip().endswith("upgrade head")
        for r in runs
    )


def test_security_workflow_audits_dependencies_and_scans_configs() -> None:
    path = WORKFLOWS / "security.yml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    triggers = data[True] if True in data else data["on"]
    assert {"pull_request", "schedule"} <= set(triggers)
    assert data["permissions"] == {"contents": "read"}
    text = path.read_text(encoding="utf-8")
    assert "pip-audit" in text
    assert "npm audit --omit=dev --audit-level=high" in text
    assert "aquasecurity/trivy-action" in text
    matrix = data["jobs"]["pip-audit"]["strategy"]["matrix"]["project"]
    assert set(matrix) == {"backend", "ai-service", "mcp-server"}


def test_dependabot_covers_every_ecosystem() -> None:
    path = WORKFLOWS.parent / "dependabot.yml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    seen = {
        (u["package-ecosystem"], d)
        for u in data["updates"]
        for d in u.get("directories", [u.get("directory")])
    }
    for want in [
        ("uv", "/backend"),
        ("uv", "/ai-service"),
        ("uv", "/mcp-server"),
        ("npm", "/apps/admin"),
        ("npm", "/apps/web"),
        ("github-actions", "/"),
    ]:
        assert want in seen
