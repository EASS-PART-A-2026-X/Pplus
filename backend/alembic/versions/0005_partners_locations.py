"""Partners and locations: customer, supplier, location; RLS; default-location backfill.

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-07

Hand-written. Every FK between tenant tables is composite (tenant_id, x_id) -> parent
(tenant_id, id) (ruling R27). `set_updated_at()` comes from 0003; RLS predicate as in 0003.

Backfill (D22): tenants that exist before this revision get the four default locations.
Under FORCE RLS even the owner sees no `tenant` rows without a bound tenant, so FORCE is
switched off on `tenant` and `location` for the duration of the insert and restored after,
all inside the migration transaction.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from app.platform.ids import uuid7
from app.platform.messages import DEFAULT_LOCATIONS

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TABLES = ("customer", "supplier", "location")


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


def _json_list(name: str) -> sa.Column[object]:
    return sa.Column(
        name, postgresql.JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False
    )


def _create_tables() -> None:
    op.create_table(
        "customer",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("customer"),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("tax_id", sa.Text(), nullable=True),
        sa.Column("payment_terms", sa.Text(), nullable=True),
        _json_list("addresses"),
        _json_list("contacts"),
        sa.Column("default_quote_validity_days", sa.Integer(), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        *_timestamps(),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "kind IN ('municipality', 'healthcare', 'landscaping', 'institution', 'other')",
            name="ck_customer_kind",
        ),
        sa.CheckConstraint("tax_id ~ '^[0-9]{9}$'", name="ck_customer_tax_id"),
        sa.CheckConstraint(
            "payment_terms IN ('immediate', 'net30', 'net45', 'net60', 'net90')",
            name="ck_customer_payment_terms",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customer"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_customer_tenant_id_id"),
    )
    op.create_table(
        "supplier",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("supplier"),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("lead_time_days", sa.Integer(), server_default=sa.text("0"), nullable=False),
        _json_list("contacts"),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        *_timestamps(),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint("lead_time_days >= 0", name="ck_supplier_lead_time_days"),
        sa.PrimaryKeyConstraint("id", name="pk_supplier"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_supplier_tenant_id_id"),
    )
    op.create_table(
        "location",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("location"),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("is_system", sa.Boolean(), server_default=sa.false(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            "kind IN ('internal', 'supplier', 'customer', 'loss', 'adjustment', 'transit')",
            name="ck_location_kind",
        ),
        sa.CheckConstraint("NOT is_default OR kind = 'internal'", name="ck_location_default_kind"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "parent_id"],
            ["location.tenant_id", "location.id"],
            name="fk_location_parent",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_location"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_location_tenant_id_id"),
    )
    op.execute("CREATE UNIQUE INDEX location_one_default ON location (tenant_id) WHERE is_default")
    op.execute(
        "CREATE UNIQUE INDEX location_system_kind ON location (tenant_id, kind) WHERE is_system"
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


def _backfill_default_locations() -> None:
    conn = op.get_bind()
    op.execute("ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE location NO FORCE ROW LEVEL SECURITY")
    tenant_ids = conn.execute(sa.text("SELECT id FROM tenant")).scalars().all()
    insert = sa.text(
        "INSERT INTO location (id, tenant_id, kind, name, is_default, is_system,"
        " created_at, updated_at)"
        " VALUES (:id, :tenant_id, :kind, :name, :is_default, :is_system, now(), now())"
    )
    for tenant_id in tenant_ids:
        for kind, name, is_default, is_system in DEFAULT_LOCATIONS:
            conn.execute(
                insert,
                {
                    "id": uuid7(),
                    "tenant_id": tenant_id,
                    "kind": kind,
                    "name": name,
                    "is_default": is_default,
                    "is_system": is_system,
                },
            )
    # Not in a finally: a failure aborts the migration transaction (DDL is transactional).
    op.execute("ALTER TABLE location FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE tenant FORCE ROW LEVEL SECURITY")


def upgrade() -> None:
    _create_tables()
    _create_triggers_and_rls()
    _backfill_default_locations()


def downgrade() -> None:
    # Triggers, policies and indexes are dropped with their tables.
    op.drop_table("location")
    op.drop_table("supplier")
    op.drop_table("customer")
