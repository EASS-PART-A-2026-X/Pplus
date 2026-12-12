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
    assert set(services) == {"db", "api", "seed", "ai-service", "mcp-server"}
    assert services["seed"]["profiles"] == ["tools"]
    assert "profiles" not in services["db"]
    assert "profiles" not in services["api"]
    assert services["api"]["depends_on"]["db"]["condition"] == "service_healthy"
    assert services["seed"]["command"] == ["python", "-m", "app.seed"]


def test_named_volume_and_project_name() -> None:
    data = _load()
    assert data["name"] == "pplus"
    assert data["volumes"]["pplus_pgdata"]["name"] == "pplus_pgdata"
    assert "pplus_pgdata:/var/lib/postgresql/data" in data["services"]["db"]["volumes"]


def test_no_port_bound_to_all_interfaces() -> None:
    for name, svc in _load()["services"].items():
        for port in svc.get("ports", []):
            assert str(port).startswith("127.0.0.1:"), f"{name}: {port}"
