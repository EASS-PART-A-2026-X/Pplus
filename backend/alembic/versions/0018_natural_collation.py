"""Natural-order collation for sorting the items list (backlog IF5).

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-04

Hand-written. `GET /items?sort=name|sku|category` must order rows the way the admin list
did in the browser (`Intl.Collator('he', {numeric: true, sensitivity: 'base'})`): digits by
value ("bag 9" before "bag 10"), case and points ignored. `natural_he` is the ICU
collation with those settings (`kn` = numeric, `ks-level1` = base strength). It stays
deterministic, so equal-at-level-1 strings still get a stable order; nothing is indexed with
it and no column uses it by default, so it changes no existing behaviour.

Not a tenant table: no RLS. Downgrade drops it (nothing depends on it).
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("CREATE COLLATION natural_he (provider = icu, locale = 'he-u-kn-true-ks-level1')")


def downgrade() -> None:
    op.execute("DROP COLLATION natural_he")
