from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]


def test_import_contracts_kept() -> None:
    exe = shutil.which("lint-imports", path=str(Path(sys.executable).parent)) or "lint-imports"
    r = subprocess.run(
        [exe],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=BACKEND_DIR,
        check=False,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )
    assert r.returncode == 0, r.stdout
    assert "Contracts: 4 kept, 0 broken." in r.stdout


def test_ledger_contract_forbids_every_business_module() -> None:
    """D10/R39: the ledger reaches documents, catalog, partners and tenant only through
    its `PostingPort`; infra modules (outbox, audit, identity.schemas) stay allowed."""
    config = tomllib.loads((BACKEND_DIR / "pyproject.toml").read_text(encoding="utf-8"))
    [contract] = [
        c
        for c in config["tool"]["importlinter"]["contracts"]
        if c["name"] == "ledger imports no other module"
    ]
    assert contract["source_modules"] == ["app.modules.ledger"]
    assert set(contract["forbidden_modules"]) == {
        "app.modules.documents",
        "app.modules.catalog",
        "app.modules.partners",
        "app.modules.tenant",
    }
