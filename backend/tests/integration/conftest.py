from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _isolate(clean_db: None) -> None:
    """Every integration test truncates (and later re-seeds) the database afterwards."""
