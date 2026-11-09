"""Tenant, user, idempotency, audit_log, outbox; updated_at trigger; RLS; slug lookup.

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-07

Hand-written (autogenerate does not emit RLS, triggers or functions).

RLS predicate: `NULLIF(current_setting('app.tenant_id', true), '')::uuid`. Once a
connection has run `set_config('app.tenant_id', …, true)`, the setting reverts to ''
(not NULL) after that transaction ends; a plain `::uuid` cast would then raise instead of
matching nothing. NULLIF makes a pooled connection without a tenant see zero rows.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TENANT_SCOPED = ("user", "idempotency", "audit_log", "outbox")
_WITH_UPDATED_AT = ("tenant", "user")


def _timestamp(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _create_tables() -> None:
    op.create_table(
        "tenant",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("name_he", sa.Text(), nullable=False),
        sa.Column("name_en", sa.Text(), nullable=True),
        sa.Column("profile", sa.Text(), nullable=False),
        sa.Column(
            "capabilities_on",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        sa.Column(
            "capabilities_off",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        sa.Column("rules", postgresql.JSONB(), nullable=False),
        sa.Column("business_hours", postgresql.JSONB(), nullable=False),
        sa.Column("terminology", postgresql.JSONB(), nullable=False),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        sa.CheckConstraint(
            "profile IN ('basic', 'business', 'advanced')", name="ck_tenant_profile"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_tenant"),
        sa.UniqueConstraint("slug", name="uq_tenant_slug"),
    )
    op.create_table(
        "user",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_user_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("email", postgresql.CITEXT(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=True),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        sa.CheckConstraint("role IN ('owner', 'admin')", name="ck_user_role"),
        sa.PrimaryKeyConstraint("id", name="pk_user"),
        sa.UniqueConstraint("tenant_id", "email", name="uq_user_tenant_id_email"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_user_tenant_id_id"),
    )
    op.create_table(
        "idempotency",
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_idempotency_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("key", sa.Uuid(), nullable=False),
        sa.Column("request_hash", sa.LargeBinary(), nullable=False),
        sa.Column("response_status", sa.SmallInteger(), nullable=True),
        sa.Column("response_body", postgresql.JSONB(), nullable=True),
        _timestamp("created_at"),
        _timestamp("completed_at", nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_idempotency_user",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("tenant_id", "user_id", "key", name="pk_idempotency"),
    )
    op.create_table(
        "audit_log",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_audit_log_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("entity", sa.Text(), nullable=False),
        sa.Column("entity_id", sa.Uuid(), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("diff", postgresql.JSONB(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("request_id", sa.Text(), nullable=True),
        _timestamp("at"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_audit_log_user",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_audit_log"),
    )
    op.create_index(
        "ix_audit_log_tenant_id_entity_entity_id_at",
        "audit_log",
        ["tenant_id", "entity", "entity_id", sa.text("at DESC")],
    )
    op.create_table(
        "outbox",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_outbox_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("event_type", sa.Text(), nullable=False),
        sa.Column("schema_version", sa.SmallInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column("payload", postgresql.JSONB(), nullable=False),
        _timestamp("created_at"),
        _timestamp("published_at", nullable=True),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_outbox"),
    )
    op.create_index("ix_outbox_tenant_id", "outbox", ["tenant_id"])


def _create_updated_at_triggers() -> None:
    op.execute(
        """
        CREATE FUNCTION set_updated_at() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            NEW.updated_at := now();
            RETURN NEW;
        END
        $$
        """
    )
    for table in _WITH_UPDATED_AT:
        op.execute(
            f'CREATE TRIGGER trg_{table}_set_updated_at BEFORE UPDATE ON "{table}"'
            " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
        )


def _enable_rls() -> None:
    op.execute("ALTER TABLE tenant ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE tenant FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation ON tenant"
        f" USING (id = {_CURRENT_TENANT}) WITH CHECK (id = {_CURRENT_TENANT})"
    )
    for table in _TENANT_SCOPED:
        op.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')
        op.execute(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY')
        op.execute(
            f'CREATE POLICY tenant_isolation ON "{table}"'
            f" USING (tenant_id = {_CURRENT_TENANT})"
            f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
        )


def _create_slug_lookup() -> None:
    # SECURITY DEFINER runs as the owner (pplus_migrator), and FORCE RLS applies to the
    # owner unless it is a superuser. This SELECT-only policy for the owner role lets the
    # function resolve a slug before any tenant is bound; pplus_app is unaffected.
    op.execute(
        "CREATE POLICY tenant_slug_lookup ON tenant FOR SELECT TO pplus_migrator USING (true)"
    )
    op.execute(
        """
        CREATE FUNCTION tenant_id_by_slug(slug text) RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path = pg_catalog, public, pg_temp
        AS $$
            SELECT t.id FROM public.tenant AS t WHERE t.slug = tenant_id_by_slug.slug
        $$
        """
    )
    op.execute("REVOKE ALL ON FUNCTION tenant_id_by_slug(text) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION tenant_id_by_slug(text) TO pplus_app")


def upgrade() -> None:
    _create_tables()
    _create_updated_at_triggers()
    _enable_rls()
    _create_slug_lookup()


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS tenant_id_by_slug(text)")
    # Policies and triggers are dropped with their tables.
    op.drop_table("outbox")
    op.drop_index("ix_audit_log_tenant_id_entity_entity_id_at", table_name="audit_log")
    op.drop_table("audit_log")
    op.drop_table("idempotency")
    op.drop_table("user")
    op.drop_table("tenant")
    op.execute("DROP FUNCTION IF EXISTS set_updated_at()")
