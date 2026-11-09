# 0005 — Tests run on real PostgreSQL only

Status: Accepted, 2026-11-07

## Context

Much of the backend's correctness lives in the database: row-level security, row locks (`FOR UPDATE NOWAIT`), the `stock_move_immutable` trigger, grants, partial unique indexes and `pg_trgm` search. SQLite, mocks or in-memory fakes cannot reproduce these, so tests on them would pass while production behaviour differs.

## Decision

- All database tests run on PostgreSQL 16.
- By default the session starts a container with `testcontainers[postgres]`.
- If `TEST_DATABASE_URL` is set (CI service container or a local database), it is used instead and no container starts. The suite truncates tables after each test, so an external database is refused unless truncation is allowed by one of two rules: `TEST_DATABASE_ALLOW_TRUNCATE=1` is set, or the database name contains `test`.
- Migrations run once per session as the owner role `pplus_migrator`. The application under test connects as the non-owner `pplus_app` role, so grants, `FORCE` RLS and the missing `UPDATE`/`DELETE` on `stock_move` are exercised by every test.
- Per-test isolation uses `TRUNCATE ... CASCADE` and a per-test reseed fixture that is filled in by the seed loader, not a rolled-back outer transaction, because concurrency tests need real commits.

## Consequences

Positive:

- Tests fail when RLS, locking, triggers or grants are wrong.
- Concurrency and `stock.busy` behaviour is tested against the real lock manager.
- CI and local runs use the same engine and version.

Negative:

- Docker or an external database is required to run tests; startup is slower than an in-process fake.
- Truncating tables per test is slower than transaction rollback.
- `TEST_DATABASE_URL` is dangerous if pointed at a database with data. The name heuristic is the weak point: any database whose name contains `test` is truncated without the flag.
- Pure logic is kept in unit tests that need no database, so that part of the suite stays fast.
