"""Validation tests for production backup/restore scripts, Alertmanager, prod alerts & runbooks."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]
BACKUPS_DIR = ROOT / "ops" / "backups"
ALERTMANAGER_CFG = ROOT / "ops" / "alertmanager" / "alertmanager.yml"
ALERTS_PROD = ROOT / "ops" / "prometheus" / "alerts-prod.yml"
OPS_DOCS_DIR = ROOT / "docs" / "ops"

REQUIRED_SCRIPTS = (
    "backup.sh",
    "restore.sh",
    "restore-drill.sh",
    "maintenance.sh",
)

REQUIRED_ALERTS = {
    "PplusBackupStale",
    "PplusLedgerDriftDetected",
    "PplusApiHigh5xxRate",
    "PplusApiHighLatencyP95",
    "PplusDbPoolSaturated",
    "PplusTargetDown",
}

REQUIRED_ROTATED_SECRETS = (
    "POSTGRES_PASSWORD",
    "pplus_app",
    "ASSISTANT_TOKEN_SECRET",
    "AI_SERVICE_SECRET",
    "PREVIEW_SECRET",
    "METRICS_TOKEN",
)


def _find_bash() -> str | None:
    """Locate a usable bash binary (preferring Git Bash over WSL bash on Windows)."""
    if os.name == "nt":
        for candidate in (
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files\Git\usr\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ):
            if Path(candidate).is_file():
                return candidate
    found = shutil.which("bash")
    if found and os.name == "nt" and found.lower().endswith(r"\system32\bash.exe"):
        return None
    return found


def _to_bash_path(path: Path) -> str:
    """Convert a Path to a POSIX-style path understood by Git Bash / POSIX bash."""
    raw = str(path.resolve())
    if os.name == "nt" and len(raw) >= 2 and raw[1] == ":":
        drive = raw[0].lower()
        rest = raw[2:].replace("\\", "/")
        return f"/{drive}{rest}"
    return raw


def _run_bash(
    script: Path,
    args: list[str] | None = None,
    *,
    env: dict[str, str] | None = None,
    prepend_path: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    bash = _find_bash()
    if bash is None:
        pytest.skip("bash not available in this environment")
    run_env = os.environ.copy()
    # Scrub backup/restore variables from the test host environment for determinism.
    for key in list(run_env):
        if key.startswith(("BACKUP_", "RESTORE_", "DRILL_", "MIGRATION_DATABASE_URL", "PG")):
            run_env.pop(key, None)
    run_env["APP_ENV"] = "development"
    if env:
        run_env.update(env)
    if prepend_path is not None:
        bash_bin = _to_bash_path(prepend_path)
        sep = ":" if os.name != "nt" else os.pathsep
        existing = run_env.get("PATH", "")
        if os.name == "nt":
            run_env["PATH"] = f"{prepend_path}{sep}{existing}"
        else:
            run_env["PATH"] = f"{bash_bin}{sep}{existing}"
    cmd = [bash, _to_bash_path(script), *(args or [])]
    return subprocess.run(cmd, capture_output=True, text=True, env=run_env, check=False, timeout=30)


def _collect_route_receivers(route: dict[str, Any]) -> set[str]:
    names: set[str] = set()
    if "receiver" in route:
        names.add(str(route["receiver"]))
    for child in route.get("routes", []):
        names.update(_collect_route_receivers(child))
    return names


def test_alertmanager_yaml_valid_and_consistent() -> None:
    raw = ALERTMANAGER_CFG.read_text(encoding="utf-8")
    doc = yaml.safe_load(raw)
    assert isinstance(doc, dict)
    assert "route" in doc
    assert "receivers" in doc
    assert "inhibit_rules" in doc

    route = doc["route"]
    assert isinstance(route, dict)
    assert "alertname" in route.get("group_by", [])
    assert route.get("routes"), "expected child severity/alert routes"

    receivers = doc["receivers"]
    assert isinstance(receivers, list) and receivers
    receiver_names = [r["name"] for r in receivers]
    assert len(receiver_names) == len(set(receiver_names)), "duplicate receiver names"

    referenced = _collect_route_receivers(route)
    missing = referenced - set(receiver_names)
    assert not missing, f"routes reference undefined receivers: {sorted(missing)}"

    assert isinstance(doc["inhibit_rules"], list) and len(doc["inhibit_rules"]) >= 1

    # Guard against accidental hardcoded secrets in committed config.
    for forbidden in ("xoxb-", "xoxp-", "ghp_", "AGE-SECRET-KEY-"):
        assert forbidden not in raw


def test_prod_alerts_yaml_valid_and_complete() -> None:
    doc = yaml.safe_load(ALERTS_PROD.read_text(encoding="utf-8"))
    assert isinstance(doc, dict)
    groups = doc.get("groups", [])
    assert isinstance(groups, list) and groups

    rules = [rule for group in groups for rule in group.get("rules", [])]
    names = [rule["alert"] for rule in rules]
    assert len(names) == len(set(names)), "duplicate alert names"
    assert set(names) >= REQUIRED_ALERTS, f"missing alerts: {sorted(REQUIRED_ALERTS - set(names))}"

    by_name = {rule["alert"]: rule for rule in rules}

    for rule in rules:
        alert = rule["alert"]
        assert isinstance(rule.get("expr"), str) and rule["expr"].strip(), f"{alert}: empty expr"
        severity = rule.get("labels", {}).get("severity")
        assert severity in {"warning", "critical"}, f"{alert}: invalid severity {severity!r}"
        annotations = rule.get("annotations", {})
        assert annotations.get("summary"), f"{alert}: missing summary"
        runbook = annotations.get("runbook", "")
        assert "#" in runbook, f"{alert}: runbook annotation must include #anchor"
        rel_path, anchor = runbook.split("#", 1)
        assert anchor == f"alert-{alert.lower()}", f"{alert}: anchor mismatch {anchor!r}"
        target_doc = ROOT / rel_path
        assert target_doc.is_file(), f"{alert}: runbook file missing ({rel_path})"
        doc_text = target_doc.read_text(encoding="utf-8")
        assert f"### Alert: {alert}" in doc_text, (
            f"{alert}: {rel_path} lacks '### Alert: {alert}' section"
        )

    drift_rule = by_name["PplusLedgerDriftDetected"]
    assert drift_rule["labels"]["severity"] == "critical"
    assert "pplus_ledger_drift_count" in drift_rule["expr"]

    backup_rule = by_name["PplusBackupStale"]
    assert backup_rule["labels"]["severity"] == "critical"
    assert "pplus_backup_last_success_timestamp_seconds" in backup_rule["expr"]
    assert "93600" in backup_rule["expr"]


def test_ops_runbooks_exist_and_cover_required_topics() -> None:
    backup_doc = (OPS_DOCS_DIR / "backup-restore.md").read_text(encoding="utf-8")
    secrets_doc = (OPS_DOCS_DIR / "secret-rotation.md").read_text(encoding="utf-8")
    ledger_doc = (OPS_DOCS_DIR / "ledger-drift.md").read_text(encoding="utf-8")

    for term in ("pg_dump", "age", "--confirm-db", "restore-drill.sh", "BACKUP_RETENTION_DAYS"):
        assert term in backup_doc, f"backup-restore.md missing {term!r}"

    for secret in REQUIRED_ROTATED_SECRETS:
        assert secret in secrets_doc, f"secret-rotation.md missing {secret!r}"

    for term in (
        "stock_move",
        "stock_balance",
        "stock_move_immutable",
        "/api/v1/admin/ledger/rebuild",
    ):
        assert term in ledger_doc, f"ledger-drift.md missing {term!r}"


def test_backup_scripts_have_lf_line_endings_and_strict_mode() -> None:
    for name in REQUIRED_SCRIPTS:
        assert (BACKUPS_DIR / name).is_file(), f"missing ops/backups/{name}"

    scripts = sorted(BACKUPS_DIR.glob("*.sh"))
    assert scripts
    for script in scripts:
        raw = script.read_bytes()
        assert b"\r\n" not in raw, f"{script.name} contains CRLF line endings"
        text = raw.decode("utf-8")
        first_line = text.splitlines()[0]
        assert first_line.startswith("#!"), f"{script.name} missing shebang"
        assert re.search(r"^set -eu(o pipefail)?$", text, re.MULTILINE), (
            f"{script.name} must enable strict shell mode (set -euo pipefail)"
        )

    crontab = BACKUPS_DIR / "crontab"
    assert crontab.is_file()
    assert b"\r\n" not in crontab.read_bytes(), "crontab contains CRLF line endings"


def test_backup_scripts_pass_bash_syntax_check() -> None:
    bash = _find_bash()
    if bash is None:
        pytest.skip("bash not available in this environment")
    for script in sorted(BACKUPS_DIR.glob("*.sh")):
        proc = subprocess.run(
            [bash, "-n", _to_bash_path(script)],
            capture_output=True,
            text=True,
            check=False,
            timeout=15,
        )
        assert proc.returncode == 0, f"bash -n failed on {script.name}: {proc.stderr}"


def test_backup_refuses_unencrypted_in_production(tmp_path: Path) -> None:
    proc = _run_bash(
        BACKUPS_DIR / "backup.sh",
        env={
            "APP_ENV": "production",
            "BACKUP_LOCAL_DIR": _to_bash_path(tmp_path),
            "MIGRATION_DATABASE_URL": "postgresql+asyncpg://pplus_migrator:pw@localhost:5432/pplus",
        },
    )
    assert proc.returncode != 0
    assert "APP_ENV=production" in proc.stderr
    assert "BACKUP_AGE_RECIPIENT" in proc.stderr


def test_backup_refuses_missing_destination() -> None:
    proc = _run_bash(
        BACKUPS_DIR / "backup.sh",
        env={
            "APP_ENV": "development",
            "MIGRATION_DATABASE_URL": "postgresql://pplus_migrator:pw@localhost:5432/pplus",
        },
    )
    assert proc.returncode != 0
    assert "destination" in proc.stderr.lower()


def test_restore_refuses_without_confirm_db() -> None:
    proc = _run_bash(
        BACKUPS_DIR / "restore.sh",
        env={
            "RESTORE_DATABASE_URL": "postgresql://pplus_migrator:pw@localhost:5432/pplus_staging",
        },
    )
    assert proc.returncode != 0
    assert "--confirm-db" in proc.stderr


def test_restore_refuses_mismatched_confirm_db() -> None:
    proc = _run_bash(
        BACKUPS_DIR / "restore.sh",
        args=["--confirm-db", "wrong_db"],
        env={
            "RESTORE_DATABASE_URL": (
                "postgresql+asyncpg://pplus_migrator:pw@localhost:5432/pplus_staging?sslmode=require"
            ),
        },
    )
    assert proc.returncode != 0
    assert "mismatch" in proc.stderr.lower()
    assert "pplus_staging" in proc.stderr


def test_restore_refuses_encrypted_backup_without_age_key(tmp_path: Path) -> None:
    fake_backup = tmp_path / "pplus-20261217T020000Z.dump.age"
    fake_backup.write_bytes(b"age-encryption.org/v1\nfake-ciphertext\n")

    proc = _run_bash(
        BACKUPS_DIR / "restore.sh",
        args=["--confirm-db", "pplus_staging", "--backup", _to_bash_path(fake_backup)],
        env={
            "RESTORE_DATABASE_URL": "postgresql://pplus_migrator:pw@localhost:5432/pplus_staging",
        },
    )
    assert proc.returncode != 0
    assert "BACKUP_AGE_KEY_FILE" in proc.stderr


def test_maintenance_refuses_unknown_subcommand() -> None:
    proc = _run_bash(BACKUPS_DIR / "maintenance.sh", args=["not-a-command"])
    assert proc.returncode != 0
    assert "unknown subcommand" in proc.stderr.lower()


def test_backup_local_drill_normalizes_url_writes_metrics_and_prunes(tmp_path: Path) -> None:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    captured_dbname = tmp_path / "dbname.txt"
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir()
    expired_backup = backup_dir / "pplus-20200101T000000Z.dump"
    expired_backup.write_bytes(b"old-dump")
    metrics_file = tmp_path / "metrics" / "pplus_backup.prom"

    # Minimal mock pg_dump that records --dbname and writes deterministic bytes to --file.
    mock_pg_dump = fake_bin / "pg_dump"
    mock_pg_dump.write_bytes(
        (
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            "out_file=''\n"
            "dbname=''\n"
            'for arg in "$@"; do\n'
            '  case "$arg" in\n'
            '    --file=*) out_file="${arg#--file=}" ;;\n'
            '    --dbname=*) dbname="${arg#--dbname=}" ;;\n'
            "  esac\n"
            "done\n"
            f'printf "%s" "$dbname" > "{_to_bash_path(captured_dbname)}"\n'
            'printf "PGDMP-MOCK-PAYLOAD" > "$out_file"\n'
        ).encode()
    )
    mock_pg_dump.chmod(0o755)

    proc = _run_bash(
        BACKUPS_DIR / "backup.sh",
        env={
            "APP_ENV": "production",
            "BACKUP_ALLOW_UNENCRYPTED": "true",
            "MIGRATION_DATABASE_URL": "postgresql+asyncpg://pplus_migrator:secret@db:5432/pplus",
            "BACKUP_LOCAL_DIR": _to_bash_path(backup_dir),
            "BACKUP_METRICS_FILE": _to_bash_path(metrics_file),
            "BACKUP_RETENTION_DAYS": "30",
        },
        prepend_path=fake_bin,
    )
    assert proc.returncode == 0, f"backup.sh failed: {proc.stderr}"
    assert captured_dbname.read_text(encoding="utf-8") == (
        "postgresql://pplus_migrator:secret@db:5432/pplus"
    )
    assert not expired_backup.exists(), "expired backup should have been pruned"

    dumps = list(backup_dir.glob("pplus-*.dump"))
    assert len(dumps) == 1
    assert dumps[0].read_bytes() == b"PGDMP-MOCK-PAYLOAD"

    metrics_text = metrics_file.read_text(encoding="utf-8")
    assert "pplus_backup_last_success_timestamp_seconds " in metrics_text
    assert f"pplus_backup_last_size_bytes {len(b'PGDMP-MOCK-PAYLOAD')}" in metrics_text
