"""Catalog: category, uom, item, item_uom, item_stat; search_text trigger; RLS.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-07

Hand-written (autogenerate does not emit RLS, triggers or functions). `item_stat` is a
ledger table (spec §5.5) created here so Phase 2 list endpoints can join it (plan D9).
`set_updated_at()` comes from 0003. RLS predicate as in 0003.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TABLES = ("category", "uom", "item", "item_uom", "item_stat")
_WITH_UPDATED_AT = ("category", "uom", "item", "item_uom", "item_stat")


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


def _qty(name: str, *, nullable: bool = False, default: bool = False) -> sa.Column[object]:
    return sa.Column(
        name,
        sa.Numeric(18, 6),
        server_default=sa.text("0") if default else None,
        nullable=nullable,
    )


def _create_tables() -> None:
    op.create_table(
        "category",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("category"),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("name_he", sa.Text(), nullable=False),
        sa.Column("name_en", sa.Text(), nullable=True),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("photo_file_id", sa.Uuid(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.PrimaryKeyConstraint("id", name="pk_category"),
        sa.UniqueConstraint("tenant_id", "slug", name="uq_category_tenant_id_slug"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_category_tenant_id_id"),
    )
    op.create_table(
        "uom",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("uom"),
        sa.Column("code", sa.Text(), nullable=False),
        sa.Column("name_he", sa.Text(), nullable=False),
        sa.Column("name_en", sa.Text(), nullable=True),
        sa.Column("precision", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("is_weight", sa.Boolean(), server_default=sa.false(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("code ~ '^[a-z_]{1,16}$'", name="ck_uom_code"),
        sa.CheckConstraint("precision BETWEEN 0 AND 6", name="ck_uom_precision"),
        sa.PrimaryKeyConstraint("id", name="pk_uom"),
        sa.UniqueConstraint("tenant_id", "code", name="uq_uom_tenant_id_code"),
    )
    op.create_table(
        "item",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("item"),
        sa.Column("sku", sa.Text(), nullable=False),
        sa.Column("name_he", sa.Text(), nullable=False),
        sa.Column("name_en", sa.Text(), nullable=True),
        sa.Column("category_id", sa.Uuid(), nullable=False),
        sa.Column("base_uom_code", sa.Text(), nullable=False),
        sa.Column("display_uom_code", sa.Text(), nullable=False),
        sa.Column("barcode", sa.Text(), nullable=True),
        sa.Column(
            "spec",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        _qty("reorder_point", default=True),
        _qty("safety_stock", default=True),
        sa.Column("lead_time_days", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("reorder_policy", sa.Text(), server_default=sa.text("'manual'"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("is_published", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "price_tiers",
            postgresql.JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "sector_tags",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        sa.Column("tracks_lots", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("search_text", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        *_timestamps(),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "reorder_policy IN ('manual', 'computed')", name="ck_item_reorder_policy"
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "base_uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_item_base_uom",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "display_uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_item_display_uom",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "category_id"],
            ["category.tenant_id", "category.id"],
            name="fk_item_category",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_item"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_item_tenant_id_id"),
    )
    op.create_table(
        "item_uom",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_fk("item_uom"),
        sa.Column("item_id", sa.Uuid(), nullable=False),
        sa.Column("uom_code", sa.Text(), nullable=False),
        sa.Column("parent_uom_code", sa.Text(), nullable=True),
        _qty("factor_to_parent", nullable=True),
        _qty("factor_to_base"),
        sa.Column("rounding", sa.Text(), server_default=sa.text("'nearest'"), nullable=False),
        sa.Column("sort", sa.Integer(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("rounding IN ('nearest', 'up', 'down')", name="ck_item_uom_rounding"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_item_uom_uom",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_item_uom_item",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_item_uom"),
        sa.UniqueConstraint("item_id", "uom_code", name="uq_item_uom_item_id_uom_code"),
    )
    op.create_table(
        "item_stat",
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_item_stat_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("item_id", sa.Uuid(), nullable=False),
        _qty("on_hand", default=True),
        _qty("reserved", default=True),
        _qty("available", default=True),
        sa.Column("low_since", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_move_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_item_stat_item",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", "item_id", name="pk_item_stat"),
    )


def _create_indexes() -> None:
    op.execute("CREATE UNIQUE INDEX item_sku_ci_uq ON item (tenant_id, lower(sku))")
    op.execute(
        "CREATE UNIQUE INDEX item_barcode_uq ON item (tenant_id, barcode) WHERE barcode IS NOT NULL"
    )
    op.execute("CREATE INDEX item_search_trgm ON item USING gin (search_text gin_trgm_ops)")
    op.execute(
        "CREATE UNIQUE INDEX item_uom_one_base ON item_uom (item_id) WHERE parent_uom_code IS NULL"
    )


def _create_triggers() -> None:
    for table in _WITH_UPDATED_AT:
        op.execute(
            f"CREATE TRIGGER trg_{table}_set_updated_at BEFORE UPDATE ON {table}"
            " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
        )
    op.execute(
        """
        CREATE FUNCTION item_search_text_fn() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            NEW.search_text := NEW.name_he || ' ' || coalesce(NEW.name_en, '') || ' ' || NEW.sku
                || ' ' || coalesce(NEW.barcode, '') || ' '
                || CASE WHEN jsonb_typeof(NEW.spec->'search_aliases_he') = 'array'
                        THEN array_to_string(ARRAY(
                            SELECT jsonb_array_elements_text(NEW.spec->'search_aliases_he')), ' ')
                        ELSE '' END;
            RETURN NEW;
        END
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER item_search_text BEFORE INSERT OR UPDATE ON item"
        " FOR EACH ROW EXECUTE FUNCTION item_search_text_fn()"
    )


def _enable_rls() -> None:
    for table in _TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table}"
            f" USING (tenant_id = {_CURRENT_TENANT})"
            f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
        )


def upgrade() -> None:
    _create_tables()
    _create_indexes()
    _create_triggers()
    _enable_rls()


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS item_search_text ON item")
    op.execute("DROP FUNCTION IF EXISTS item_search_text_fn()")
    for table in _WITH_UPDATED_AT:
        op.execute(f"DROP TRIGGER IF EXISTS trg_{table}_set_updated_at ON {table}")
    # Policies and indexes are dropped with their tables; reverse FK order.
    op.drop_table("item_stat")
    op.drop_table("item_uom")
    op.drop_table("item")
    op.drop_table("uom")
    op.drop_table("category")
