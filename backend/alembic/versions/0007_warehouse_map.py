"""Warehouse map (backlog W1-W4, W7-W9): slot locations, floor plans, slot assignments,
transfer documents.

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-10

Hand-written. `location` gains a lifecycle (`is_active`/`retired_at`; locations are retired,
never deleted, because moves reference them) and a slot address (`rack_id`, `level`, `bay`:
all set on a slot, all NULL otherwise). A slot is an `internal` child of a warehouse (an
`internal` root location); the slot address is unique per warehouse. Default and system
locations can never be retired (CHECK).

`warehouse_layout` keeps one floor plan per warehouse (validated JSONB: size, zones, racks,
docks, fixtures, slot capacity) with an optimistic `version`; `slot_assignment` keeps the
putaway plan / reservations (slot -> item), one item per slot, dropped with its item.

`document_partner_kind_ck` now also ties `transfer` to `partner_kind = 'none'` (the enum value
`transfer` exists since 0006). No backfill: existing locations are active and are not slots.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TABLES = ("warehouse_layout", "slot_assignment")

_PARTNER_KIND_OLD = (
    "(kind = 'receipt' AND partner_kind = 'supplier')"
    " OR (kind = 'shipment' AND partner_kind = 'customer')"
    " OR (kind = 'adjustment' AND partner_kind = 'none')"
    " OR kind NOT IN ('receipt', 'shipment', 'adjustment')"
)
_PARTNER_KIND_NEW = (
    "(kind = 'receipt' AND partner_kind = 'supplier')"
    " OR (kind = 'shipment' AND partner_kind = 'customer')"
    " OR (kind IN ('adjustment', 'transfer') AND partner_kind = 'none')"
    " OR kind NOT IN ('receipt', 'shipment', 'adjustment', 'transfer')"
)


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    ]


def _tenant_fk(table: str) -> sa.Column[object]:
    return sa.Column(
        "tenant_id",
        sa.Uuid(),
        sa.ForeignKey("tenant.id", name=f"fk_{table}_tenant_id_tenant", ondelete="RESTRICT"),
        nullable=False,
    )


def _alter_location() -> None:
    op.add_column("location", sa.Column("code", sa.Text(), nullable=True))
    op.add_column(
        "location",
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column("location", sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("location", sa.Column("rack_id", sa.Text(), nullable=True))
    op.add_column("location", sa.Column("level", sa.SmallInteger(), nullable=True))
    op.add_column("location", sa.Column("bay", sa.SmallInteger(), nullable=True))
    op.create_check_constraint(
        "ck_location_retired", "location", "is_active = (retired_at IS NULL)"
    )
    op.create_check_constraint(
        "ck_location_protected_active", "location", "is_active OR NOT (is_default OR is_system)"
    )
    op.create_check_constraint(
        "ck_location_slot",
        "location",
        "(rack_id IS NULL AND level IS NULL AND bay IS NULL)"
        " OR (rack_id IS NOT NULL AND level >= 1 AND bay >= 1"
        " AND kind = 'internal' AND parent_id IS NOT NULL)",
    )
    op.execute(
        "CREATE UNIQUE INDEX location_slot_uq"
        " ON location (tenant_id, parent_id, rack_id, level, bay)"
        " WHERE rack_id IS NOT NULL"
    )
    op.create_index("ix_location_tenant_id_parent_id", "location", ["tenant_id", "parent_id"])


def _create_tables() -> None:
    op.create_table(
        "warehouse_layout",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("warehouse_layout"),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("plan", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name="ck_warehouse_layout_version"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_warehouse_layout_location",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_warehouse_layout"),
        sa.UniqueConstraint(
            "tenant_id", "location_id", name="uq_warehouse_layout_tenant_id_location_id"
        ),
    )
    op.create_table(
        "slot_assignment",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("slot_assignment"),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("item_id", sa.Uuid(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_slot_assignment_location",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_slot_assignment_item",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_slot_assignment"),
        sa.UniqueConstraint(
            "tenant_id", "location_id", name="uq_slot_assignment_tenant_id_location_id"
        ),
    )
    op.create_index(
        "ix_slot_assignment_tenant_id_item_id", "slot_assignment", ["tenant_id", "item_id"]
    )


def _create_triggers_and_rls() -> None:
    for table in _TABLES:
        op.execute(
            f"CREATE TRIGGER trg_{table}_set_updated_at BEFORE UPDATE ON {table}"
            " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
        )
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table}"
            f" USING (tenant_id = {_CURRENT_TENANT})"
            f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
        )


def _replace_partner_kind_check(expression: str) -> None:
    op.drop_constraint("document_partner_kind_ck", "document", type_="check")
    op.create_check_constraint("document_partner_kind_ck", "document", expression)


def upgrade() -> None:
    _alter_location()
    _create_tables()
    _create_triggers_and_rls()
    _replace_partner_kind_check(_PARTNER_KIND_NEW)


def downgrade() -> None:
    # The old CHECK is looser (any partner_kind for kinds outside the first three), so it
    # accepts every existing row. Slot/retired locations keep their rows but lose their
    # address and lifecycle columns: the ledger stays consistent, the map data is dropped.
    _replace_partner_kind_check(_PARTNER_KIND_OLD)
    # Policies, triggers and indexes are dropped with their tables.
    op.drop_table("slot_assignment")
    op.drop_table("warehouse_layout")
    op.drop_index("ix_location_tenant_id_parent_id", table_name="location")
    op.execute("DROP INDEX location_slot_uq")
    op.drop_constraint("ck_location_slot", "location", type_="check")
    op.drop_constraint("ck_location_protected_active", "location", type_="check")
    op.drop_constraint("ck_location_retired", "location", type_="check")
    for column in ("bay", "level", "rack_id", "retired_at", "is_active", "code"):
        op.drop_column("location", column)
