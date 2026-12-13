"""The ops files (alerts, dashboard, compose profile) only use metrics the services expose."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import yaml

from app import metrics

ROOT = Path(__file__).resolve().parents[2]
ALERTS = ROOT / "ops" / "prometheus" / "alerts.yml"
DASHBOARD = ROOT / "ops" / "grafana" / "assistant-dashboard.json"
RUNBOOK = ROOT / "docs" / "runbook-assistant.md"
BACKEND_METRICS = ROOT / "backend" / "app" / "platform" / "metrics.py"
_NAME = re.compile(r"\bpplus_[a-z_]+\b")
_SUFFIXES = ("_bucket", "_count", "_sum")


def exposed() -> set[str]:
    """Every metric (base and sample) name of the two services."""
    names: set[str] = set()
    for family in metrics.REGISTRY.collect():
        names.add(family.name)
        suffixes = {"counter": ("_total",), "histogram": _SUFFIXES}.get(family.type, ())
        names.update(family.name + suffix for suffix in suffixes)
    for base in _NAME.findall(BACKEND_METRICS.read_text(encoding="utf-8")):
        names.add(base)
        names.update(base + suffix for suffix in _SUFFIXES)
    return names


def _rules() -> list[dict[str, Any]]:
    doc = yaml.safe_load(ALERTS.read_text(encoding="utf-8"))
    return [rule for group in doc["groups"] for rule in group["rules"]]


def test_every_alert_uses_only_exposed_metrics() -> None:
    known = exposed()
    for rule in _rules():
        unknown = set(_NAME.findall(rule["expr"])) - known
        assert not unknown, f"{rule['alert']} uses unknown metrics {sorted(unknown)}"


def test_every_dashboard_query_uses_only_exposed_metrics() -> None:
    known = exposed()
    dashboard = json.loads(DASHBOARD.read_text(encoding="utf-8"))
    queries = [t["expr"] for p in dashboard["panels"] for t in p.get("targets", [])]
    assert queries
    for expr in queries:
        unknown = set(_NAME.findall(expr)) - known
        assert not unknown, f"{expr} uses unknown metrics {sorted(unknown)}"


def test_every_alert_has_a_runbook_entry() -> None:
    runbook = RUNBOOK.read_text(encoding="utf-8")
    names = [rule["alert"] for rule in _rules()]
    assert len(names) == len(set(names))
    for rule in _rules():
        anchor = rule["annotations"]["runbook"].split("#", 1)[1]
        assert anchor == f"alert-{rule['alert'].lower()}"
        assert f"### Alert: {rule['alert']}" in runbook, f"runbook lacks an entry for {anchor}"


def test_the_required_alerts_exist() -> None:
    names = {rule["alert"] for rule in _rules()}
    assert {
        "AssistantErrorRateHigh",
        "AssistantLatencyP95High",
        "AssistantBreakerOpen",
        "AssistantQueueSaturated",
        "AssistantUnknownOutcomeActions",
        "AssistantModelDigestMismatch",
    } <= names


def test_monitoring_is_an_optional_compose_profile() -> None:
    compose = yaml.safe_load((ROOT / "compose.yaml").read_text(encoding="utf-8"))
    for name in ("prometheus", "grafana"):
        service = compose["services"][name]
        assert service["profiles"] == ["monitoring"]
        assert all(p.startswith("127.0.0.1:") for p in service["ports"])
    for name in ("ai-service", "mcp-server"):
        assert "env_file" not in compose["services"][name]
    assert compose["services"]["ai-service"]["environment"]["AI_SERVICE_SECRET"].startswith(
        "${AI_SERVICE_SECRET:?"
    )
