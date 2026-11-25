"""Indexes for the filters the ledger views and the posting guards use.

Revision ID: 0010
Revises: 0009
Create Date: 2026-11-24

Hand-written. `stock_move` is filtered by location (from or to) and by user in the moves list,
and `stock_balance` by location in the balance views and the retire-a-location emptiness check;
none of those columns led an index, so each query scanned the tenant's rows. Customer and
supplier names are searched with `ILIKE '%q%'`; a trigram index (as `item_search_trgm`) serves it.
Indexes only: no
table, row or policy changes, fully reversible.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_stock_move_tenant_id_location_from_id_id",
        "stock_move",
        ["tenant_id", "location_from_id", sa.text("id DESC")],
    )
    op.create_index(
        "ix_stock_move_tenant_id_location_to_id_id",
        "stock_move",
        ["tenant_id", "location_to_id", sa.text("id DESC")],
    )
    op.create_index(
        "ix_stock_move_tenant_id_user_id_id",
        "stock_move",
        ["tenant_id", "user_id", sa.text("id DESC")],
    )
    op.create_index(
        "ix_stock_balance_tenant_id_location_id", "stock_balance", ["tenant_id", "location_id"]
    )
    op.execute("CREATE INDEX customer_name_trgm ON customer USING gin (name gin_trgm_ops)")
    op.execute("CREATE INDEX supplier_name_trgm ON supplier USING gin (name gin_trgm_ops)")


def downgrade() -> None:
    op.drop_index("supplier_name_trgm", table_name="supplier")
    op.drop_index("customer_name_trgm", table_name="customer")
    op.drop_index("ix_stock_balance_tenant_id_location_id", table_name="stock_balance")
    op.drop_index("ix_stock_move_tenant_id_user_id_id", table_name="stock_move")
    op.drop_index("ix_stock_move_tenant_id_location_to_id_id", table_name="stock_move")
    op.drop_index("ix_stock_move_tenant_id_location_from_id_id", table_name="stock_move")
