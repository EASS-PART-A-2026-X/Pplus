from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "coverage_gate", Path(__file__).resolve().parents[2] / "scripts" / "coverage_gate.py"
)
assert _SPEC is not None
assert _SPEC.loader is not None
gate = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(gate)


def _write(tmp_path: Path, ledger: tuple[int, int], documents: tuple[int, int]) -> Path:
    def entry(covered: int, total: int) -> dict[str, object]:
        return {"summary": {"covered_lines": covered, "num_statements": total}}

    data = {
        "files": {
            "app/modules/ledger/service.py": entry(*ledger),
            r"app\modules\documents\service.py": entry(*documents),
            "app/modules/catalog/service.py": entry(0, 100),
        }
    }
    p = tmp_path / "coverage.json"
    p.write_text(json.dumps(data), encoding="utf-8")
    return p


def test_passes_at_threshold(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert gate.run(_write(tmp_path, (90, 100), (95, 100))) == 0
    out = capsys.readouterr().out
    assert "OK   app/modules/ledger: 90.0%" in out
    assert "OK   app/modules/documents: 95.0%" in out


def test_fails_below_threshold(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert gate.run(_write(tmp_path, (89, 100), (100, 100))) == 1
    assert "FAIL app/modules/ledger: 89.0% < 90%" in capsys.readouterr().out


def test_fails_when_package_missing(tmp_path: Path) -> None:
    p = tmp_path / "coverage.json"
    p.write_text(json.dumps({"files": {}}), encoding="utf-8")
    assert gate.run(p) == 1


def test_fails_when_file_missing(tmp_path: Path) -> None:
    assert gate.run(tmp_path / "nope.json") == 1
