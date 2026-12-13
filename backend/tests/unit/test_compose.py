from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

COMPOSE = Path(__file__).resolve().parents[3] / "compose.yaml"


def _load() -> dict[str, Any]:
    data = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    return data


def test_services_and_profile() -> None:
    data = _load()
    services = data["services"]
    assert set(services) == {
        "db",
        "api",
        "seed",
        "ai-service",
        "mcp-server",
        "prometheus",
        "grafana",
    }
    assert services["prometheus"]["profiles"] == ["monitoring"]
    assert services["seed"]["profiles"] == ["tools"]
    assert "profiles" not in services["db"]
    assert "profiles" not in services["api"]
    assert services["api"]["depends_on"]["db"]["condition"] == "service_healthy"
    assert services["seed"]["command"] == ["python", "-m", "app.seed"]


def test_named_volume_and_project_name() -> None:
    data = _load()
    assert data["name"] == "pplus"
    # The default names are the developer's; the stack smoke overrides them (PGDATA_VOLUME).
    assert data["volumes"]["pplus_pgdata"]["name"] == "${PGDATA_VOLUME:-pplus_pgdata}"
    assert "pplus_pgdata:/var/lib/postgresql/data" in data["services"]["db"]["volumes"]


def test_no_port_bound_to_all_interfaces() -> None:
    for name, svc in _load()["services"].items():
        for port in svc.get("ports", []):
            assert str(port).startswith("127.0.0.1:"), f"{name}: {port}"


def test_every_host_visible_name_can_be_moved_for_a_second_stack() -> None:
    services = _load()["services"]
    assert services["db"]["ports"] == ["127.0.0.1:${DB_PORT:-5432}:5432"]
    assert services["api"]["ports"][0].startswith("127.0.0.1:${API_PORT:-8005}:")
    for name in ("api", "ai-service", "mcp-server", "seed"):
        assert services[name]["image"].endswith(":${IMAGE_TAG:-local}"), name
    for name in ("db", "api", "seed"):
        assert services[name]["env_file"] == ["${BACKEND_ENV_FILE:-./backend/.env}"], name
    for name in ("ai-service", "mcp-server"):
        assert "env_file" not in services[name], name
