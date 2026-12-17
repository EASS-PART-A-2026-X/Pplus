from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[3]
COMPOSE = ROOT / "compose.prod.yaml"
CADDYFILE = ROOT / "ops" / "caddy" / "Caddyfile"


def _services() -> dict[str, Any]:
    data = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    services = data["services"]
    assert isinstance(services, dict)
    return services


def test_api_runs_production_without_auto_migrations() -> None:
    env = _services()["api"]["environment"]
    assert env["APP_ENV"] == "production"
    assert env["LOG_FORMAT"] == "json"
    assert env["RUN_MIGRATIONS"] == "false"


def test_migrate_is_an_explicit_release_step() -> None:
    migrate = _services()["migrate"]
    assert migrate["profiles"] == ["release"]
    assert migrate["command"] == ["alembic", "upgrade", "head"]
    assert migrate["restart"] == "no"


def test_every_service_has_bounded_json_file_logging() -> None:
    for name, svc in _services().items():
        logging = svc.get("logging")
        assert logging is not None, name
        assert logging["driver"] == "json-file", name
        assert logging["options"] == {"max-size": "20m", "max-file": "5"}, name


def test_only_caddy_is_public() -> None:
    for name, svc in _services().items():
        ports = [str(p) for p in svc.get("ports", [])]
        if name == "caddy":
            assert ports == ["80:80", "443:443"]
        else:
            for port in ports:
                assert port.startswith("127.0.0.1:"), f"{name}: {port}"


def test_frontends_are_built_and_supervised() -> None:
    services = _services()
    for name in ("admin", "web"):
        assert "build" in services[name], name
        assert "healthcheck" in services[name], name
        assert services[name]["restart"] == "unless-stopped", name


def test_caddy_streams_sse_and_sets_security_headers() -> None:
    text = CADDYFILE.read_text(encoding="utf-8")
    assert "flush_interval -1" in text
    assert "max_size 10MB" in text
    assert "reverse_proxy api:8000" in text
    for header in (
        "Strict-Transport-Security",
        "X-Content-Type-Options",
        "Referrer-Policy",
        "X-Frame-Options",
        "Content-Security-Policy",
    ):
        assert header in text, header
    assert "{$ADMIN_DOMAIN}" in text
    assert "{$PUBLIC_DOMAIN}" in text


def test_monitoring_and_backups_are_wired() -> None:
    services = _services()
    prom_vols = services["prometheus"]["volumes"]
    assert "./ops/prometheus/prometheus.prod.yml:/etc/prometheus/prometheus.yml:ro" in prom_vols
    assert "./ops/prometheus/alerts-prod.yml:/etc/prometheus/alerts-prod.yml:ro" in prom_vols
    assert services["alertmanager"]["profiles"] == ["monitoring"]
    assert services["backups"]["profiles"] == ["backups"]
