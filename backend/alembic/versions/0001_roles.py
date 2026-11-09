"""Runtime role pplus_app and its default privileges.

Revision ID: 0001
Revises:
Create Date: 2026-11-07

Creates `pplus_app LOGIN` only if it does not exist (production ops create roles
themselves; see README). Its password is parsed from the app database URL
(`-x app_url=…` or DATABASE_URL) and never appears in SQL text: it is passed as a bind
parameter into a transaction-local setting and quoted inside the DO block with
`format('%L')`.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.engine import make_url

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Transaction-local custom setting that carries the role password into the DO block.
_APP_ROLE_GUC = "pplus.app_role_password"
_ROLE_NAME = re.compile(r"[a-z_][a-z0-9_]*")


def create_login_role_sql(role: str) -> str:
    """DO block creating `role` with the password held in the setting `_APP_ROLE_GUC`.

    The dynamic statement runs inside its own exception block that re-raises with
    SQLERRM only: an unhandled failure would otherwise carry `CONTEXT: SQL statement
    "CREATE ROLE … PASSWORD '…'"`, leaking the password to the client and the server log.
    """
    role = _checked_role(role)
    return f"""
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
                BEGIN
                    EXECUTE format(
                        'CREATE ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE '
                        'NOBYPASSRLS PASSWORD %L',
                        current_setting('{_APP_ROLE_GUC}')
                    );
                EXCEPTION WHEN OTHERS THEN
                    RAISE EXCEPTION 'could not create role {role}: %', SQLERRM
                        USING ERRCODE = SQLSTATE;
                END;
            END IF;
        END
        $$
        """  # noqa: S608  # role is validated above; the password is never interpolated


def _checked_role(role: str) -> str:
    if not _ROLE_NAME.fullmatch(role):
        msg = f"invalid role name {role!r}"
        raise ValueError(msg)
    return role


def grant_version_read_sql(role: str) -> str:
    """Let `role` read alembic_version (readiness check).

    Alembic creates that table before this revision's default privileges exist.
    """
    return f"GRANT SELECT ON public.alembic_version TO {_checked_role(role)}"


def revoke_version_read_sql(role: str) -> str:
    """Undo `grant_version_read_sql`; a no-op when the role or the table is gone."""
    role = _checked_role(role)
    return f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}')
               AND to_regclass('public.alembic_version') IS NOT NULL THEN
                REVOKE SELECT ON public.alembic_version FROM {role};
            END IF;
        END
        $$
        """  # noqa: S608  # role is validated by _checked_role; no external input


def _app_password() -> str:
    url = make_url(str(context.config.attributes["app_url"]))
    if url.username != "pplus_app":
        msg = f"app database URL must use role pplus_app, got {url.username!r}"
        raise RuntimeError(msg)
    if not url.password:
        msg = "app database URL has no password for pplus_app"
        raise RuntimeError(msg)
    return str(url.password)


def upgrade() -> None:
    if context.is_offline_mode():
        msg = "0001_roles must run online: it never renders the role password into SQL"
        raise RuntimeError(msg)
    op.execute(
        sa.text("SELECT set_config(:name, :password, true)").bindparams(
            name=_APP_ROLE_GUC, password=_app_password()
        )
    )
    op.execute(create_login_role_sql("pplus_app"))
    # Clear the transaction-local copy straight away.
    op.execute(sa.text("SELECT set_config(:name, '', true)").bindparams(name=_APP_ROLE_GUC))
    op.execute("GRANT USAGE ON SCHEMA public TO pplus_app")
    op.execute(grant_version_read_sql("pplus_app"))
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE pplus_migrator IN SCHEMA public"
        " GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pplus_app"
    )
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE pplus_migrator IN SCHEMA public"
        " GRANT USAGE ON SEQUENCES TO pplus_app"
    )


def downgrade() -> None:
    op.execute(revoke_version_read_sql("pplus_app"))
    # The role is cluster-wide: drop it only when nothing in any database still refers
    # to it (other databases on the same server may still use it).
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pplus_app') THEN
                ALTER DEFAULT PRIVILEGES FOR ROLE pplus_migrator IN SCHEMA public
                    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM pplus_app;
                ALTER DEFAULT PRIVILEGES FOR ROLE pplus_migrator IN SCHEMA public
                    REVOKE USAGE ON SEQUENCES FROM pplus_app;
                REVOKE USAGE ON SCHEMA public FROM pplus_app;
                IF NOT EXISTS (
                    SELECT 1
                    FROM pg_shdepend d
                    JOIN pg_roles r ON r.oid = d.refobjid
                    WHERE d.refclassid = 'pg_authid'::regclass AND r.rolname = 'pplus_app'
                ) THEN
                    DROP ROLE pplus_app;
                END IF;
            END IF;
        END
        $$
        """
    )
