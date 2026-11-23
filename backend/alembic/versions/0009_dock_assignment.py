"""Dock assignments (backlog L1): the ramp each shipment truck loads at.

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-24

Hand-written. `dock_assignment` is a tenant table (RLS ENABLE + FORCE, timestamps, UUIDv7 ids):
one row per (shipment document, vehicle) naming the warehouse (`location_id`) and the dock id
of that warehouse's plan (`dock_id`, NULL = waiting in the staging lane). A dock holds one
truck per warehouse (partial unique index). Rows go with their document or vehicle (CASCADE);
the location is RESTRICT. No backfill: existing drafts have no rows.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


def upgrade() -> None:
    op.create_table(
        "dock_assignment",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey(
                "tenant.id", name="fk_dock_assignment_tenant_id_tenant", ondelete="RESTRICT"
            ),
            nullable=False,
        ),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("dock_id", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_dock_assignment"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "document_id"],
            ["document.tenant_id", "document.id"],
            name="fk_dock_assignment_document",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "vehicle_id"],
            ["vehicle.tenant_id", "vehicle.id"],
            name="fk_dock_assignment_vehicle",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_dock_assignment_location",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "tenant_id", "document_id", "vehicle_id", name="uq_dock_assignment_truck"
        ),
    )
    op.create_index(
        "uq_dock_assignment_dock",
        "dock_assignment",
        ["tenant_id", "location_id", "dock_id"],
        unique=True,
        postgresql_where=sa.text("dock_id IS NOT NULL"),
    )
    op.create_index("ix_dock_assignment_location", "dock_assignment", ["tenant_id", "location_id"])
    op.execute(
        "CREATE TRIGGER trg_dock_assignment_set_updated_at BEFORE UPDATE ON dock_assignment"
        " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
    )
    op.execute("ALTER TABLE dock_assignment ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE dock_assignment FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation ON dock_assignment"
        f" USING (tenant_id = {_CURRENT_TENANT})"
        f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
    )


def downgrade() -> None:
    # Policy, trigger and indexes are dropped with the table.
    op.drop_table("dock_assignment")
