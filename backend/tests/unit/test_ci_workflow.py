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
    }


def test_every_uv_sync_is_frozen_and_cache_keys_on_lock() -> None:
    text = CI.read_text(encoding="utf-8")
    syncs = re.findall(r"uv sync.*", text)
    assert syncs
    assert all("--frozen" in s for s in syncs)
    exports = re.findall(r"uv export.*", text)
    assert exports
    assert all("--frozen" in e for e in exports)
    steps = [s for job in _load()["jobs"].values() for s in job["steps"]]
    globs = [
        s["with"]["cache-dependency-glob"]
        for s in steps
        if "cache-dependency-glob" in s.get("with", {})
    ]
    assert globs
    # Every job's cache keys on its own project's lock file (backend/, ai-service/, ...).
    assert all(re.search(r"^\S+/uv\.lock$", g, re.MULTILINE) for g in globs)
    assert sum("backend/uv.lock" in g for g in globs) >= 7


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
