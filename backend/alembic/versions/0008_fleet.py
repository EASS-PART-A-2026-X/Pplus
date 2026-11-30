"""Fleet (backlog F1-F5): vehicles, and the vehicle that carries each shipment line.

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-23

Hand-written. `vehicle` is a tenant table (RLS ENABLE + FORCE, timestamps, UUIDv7 ids) with
the legal payload in kg and the inside size of the cargo box in metres; the plate is unique
per tenant. `document_line.vehicle_id` names the truck a shipment line travels on (NULL on
every other kind, CHECK-free: the service rejects it there); the FK is RESTRICT, so a
vehicle that a line names is retired, never deleted. No backfill: existing lines have no
vehicle.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


def upgrade() -> None:
    op.create_table(
        "vehicle",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_vehicle_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("plate", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("payload_kg", sa.Numeric(10, 1), nullable=False),
        sa.Column("cargo_length_m", sa.Numeric(5, 2), nullable=False),
        sa.Column("cargo_width_m", sa.Numeric(5, 2), nullable=False),
        sa.Column("cargo_height_m", sa.Numeric(5, 2), nullable=False),
        sa.Column("driver_name", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("kind IN ('light', 'medium', 'heavy')", name="ck_vehicle_kind"),
        sa.CheckConstraint("plate ~ '^[0-9]{2,3}-[0-9]{2,3}-[0-9]{2,3}$'", name="ck_vehicle_plate"),
        sa.CheckConstraint("payload_kg > 0", name="ck_vehicle_payload"),
        sa.CheckConstraint(
            "cargo_length_m > 0 AND cargo_width_m > 0 AND cargo_height_m > 0",
            name="ck_vehicle_cargo",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_vehicle"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_vehicle_tenant_id_id"),
        sa.UniqueConstraint("tenant_id", "plate", name="uq_vehicle_tenant_id_plate"),
    )
    op.execute(
        "CREATE TRIGGER trg_vehicle_set_updated_at BEFORE UPDATE ON vehicle"
        " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
    )
    op.execute("ALTER TABLE vehicle ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE vehicle FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation ON vehicle"
        f" USING (tenant_id = {_CURRENT_TENANT})"
        f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
    )

    op.add_column("document_line", sa.Column("vehicle_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_document_line_vehicle",
        "document_line",
        "vehicle",
        ["tenant_id", "vehicle_id"],
        ["tenant_id", "id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_document_line_tenant_id_vehicle_id",
        "document_line",
        ["tenant_id", "vehicle_id"],
        postgresql_where=sa.text("vehicle_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_document_line_tenant_id_vehicle_id", table_name="document_line")
    op.drop_constraint("fk_document_line_vehicle", "document_line", type_="foreignkey")
    op.drop_column("document_line", "vehicle_id")
    # Policy and trigger are dropped with the table.
    op.drop_table("vehicle")
