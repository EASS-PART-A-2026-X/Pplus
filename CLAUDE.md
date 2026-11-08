# Pplus — working agreement for Claude Code

Read `docs/specs/ex1-backend-spec.md` before touching `backend/`. The spec wins over `docs/design/03-backend.md` for EX1; log any deviation in `docs/specs/backlog.md`.

## Stack (do not substitute)
Python 3.12 · uv · FastAPI · Pydantic v2 · pydantic-settings · SQLAlchemy 2.0 async + asyncpg · Alembic · PostgreSQL 16 · structlog · pytest + testcontainers · ruff · mypy --strict.

## Commands
`make check` must be green before every commit (ruff, mypy, import-linter, pytest + coverage gates, openapi-check). Use `make` targets, not raw commands, and keep the Makefile and README in sync.

## Non-negotiables
- Decimal for every quantity and money value. `float` is forbidden in `app/`.
- Timezone-aware UTC datetimes only; use `app.platform.clock.utcnow()`.
- Routers → services → repos. Routers never import models or repos; modules never import another module's `models.py`.
- Stock changes only through `ledger.service.post_document` inside a Unit-of-Work. No `UPDATE stock_balance` or `INSERT stock_move` anywhere else.
- Every mutating endpoint takes `Idempotency-Key`; documents carry `version`.
- Errors are RFC 9457 problem+json with a stable `code` from Appendix C of the spec and Hebrew + English messages from `app/platform/messages.py`.
- Every tenant table has RLS (`ENABLE` + `FORCE`), `tenant_id`, timestamps, UUIDv7 ids.
- Migrations are hand-reviewed and reversible. Never edit a merged migration; add a new one.
- Tests: no network, no AI calls, no paid APIs. Unit tests for pure functions; integration tests through the ASGI app against real Postgres.

## Process
- One phase per session; start by printing the phase's Done-when list, end by verifying each item with a command.
- Ask one precise question (PARD) when the spec is ambiguous about the data model; otherwise decide, note it in `docs/specs/backlog.md`, continue.
- Conventional commits on `feat/ex1-phase-N-*` branches; squash-merge to `main`. Never commit secrets or `.env`.
- When you add an error code, an env var, a Makefile target or an endpoint: update Appendix C / `.env.example` / README in the same commit.
