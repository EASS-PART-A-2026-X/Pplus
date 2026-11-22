"""Tenant business profile and partner notes (backlog D2, D3; phase B1).

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-22

Hand-written. `tenant` gains `tax_id` (9 digits when present; the Israeli check digit is
validated by the API) and `address` (free text, printed on documents). The logo is not stored
here: it waits for the file store (out of EX1 scope).

`partner_note` keeps free-text notes on a customer or a supplier: exactly one of
`customer_id` / `supplier_id` is set (CHECK), each a tenant-scoped FK, so a note can never
point at another tenant's partner or at nothing. The author is a tenant-scoped FK to `user`.
Notes are soft-deleted (`deleted_at`) so the audit trail keeps what was said; they go with
their partner (`ON DELETE CASCADE`). RLS ENABLE + FORCE like every tenant table.

No backfill: existing tenants get NULL profile fields; there are no notes yet (the admin
imports the ones a browser kept locally, through the API).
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


def _alter_tenant() -> None:
    op.add_column("tenant", sa.Column("tax_id", sa.Text(), nullable=True))
    op.add_column("tenant", sa.Column("address", sa.Text(), nullable=True))
    op.create_check_constraint("ck_tenant_tax_id", "tenant", "tax_id ~ '^[0-9]{9}$'")
    op.create_check_constraint(
        "ck_tenant_address", "tenant", "char_length(address) BETWEEN 1 AND 300"
    )


def _create_partner_note() -> None:
    op.create_table(
        "partner_note",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey(
                "tenant.id", name="fk_partner_note_tenant_id_tenant", ondelete="RESTRICT"
            ),
            nullable=False,
        ),
        sa.Column("customer_id", sa.Uuid(), nullable=True),
        sa.Column("supplier_id", sa.Uuid(), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("author_user_id", sa.Uuid(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "(customer_id IS NULL) <> (supplier_id IS NULL)", name="ck_partner_note_one_partner"
        ),
        sa.CheckConstraint("char_length(body) BETWEEN 1 AND 2000", name="ck_partner_note_body"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "customer_id"],
            ["customer.tenant_id", "customer.id"],
            name="fk_partner_note_customer",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "supplier_id"],
            ["supplier.tenant_id", "supplier.id"],
            name="fk_partner_note_supplier",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "author_user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_partner_note_author",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_partner_note"),
    )
    op.create_index(
        "ix_partner_note_tenant_id_customer_id",
        "partner_note",
        ["tenant_id", "customer_id"],
        postgresql_where=sa.text("customer_id IS NOT NULL"),
    )
    op.create_index(
        "ix_partner_note_tenant_id_supplier_id",
        "partner_note",
        ["tenant_id", "supplier_id"],
        postgresql_where=sa.text("supplier_id IS NOT NULL"),
    )
    op.execute(
        "CREATE TRIGGER trg_partner_note_set_updated_at BEFORE UPDATE ON partner_note"
        " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
    )
    op.execute("ALTER TABLE partner_note ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE partner_note FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation ON partner_note"
        f" USING (tenant_id = {_CURRENT_TENANT})"
        f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
    )


def upgrade() -> None:
    _alter_tenant()
    _create_partner_note()


def downgrade() -> None:
    # Notes are dropped with their table (policy, trigger and indexes go with it); the
    # profile fields are dropped from `tenant`. Both are data loss by design of a downgrade.
    op.drop_table("partner_note")
    op.drop_constraint("ck_tenant_address", "tenant", type_="check")
    op.drop_constraint("ck_tenant_tax_id", "tenant", type_="check")
    op.drop_column("tenant", "address")
    op.drop_column("tenant", "tax_id")
