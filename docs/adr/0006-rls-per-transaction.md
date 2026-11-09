# 0006 — Row-level security per transaction

Status: Accepted, 2026-11-07

## Context

All tenant tables share one schema, and a query without a tenant filter must never return another tenant's rows. Application-level `WHERE tenant_id = ...` is easy to forget, so the database enforces isolation too. Connections are pooled, so tenant context cannot live on the connection.

## Decision

- Two roles: `pplus_migrator` owns the objects and runs migrations; `pplus_app` is the runtime role and is not the owner.
- Every tenant table has `ENABLE` and `FORCE ROW LEVEL SECURITY`, so the policy applies to table owners as well.
- The unit of work runs `SELECT set_config('app.tenant_id', :tid, true)` as the first statement of every transaction. The third argument makes it transaction-local. This includes a transaction that starts after an explicit `commit()` inside one unit of work: the setting is issued again each time.
- Policy predicate for `USING` and `WITH CHECK`: `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`. After a transaction ends, a pooled connection reverts the setting to `''`, not NULL, and `''::uuid` raises an error. `NULLIF` turns it into NULL, so the comparison matches no rows.
- Lookups before a tenant is known (resolving a slug) use the `SECURITY DEFINER` function `tenant_id_by_slug(text)` with a pinned `search_path`. It returns only the id.

## Consequences

Positive:

- A missing or unset tenant setting yields zero rows and rejected writes. This is the safe failure.
- A forgotten application filter cannot leak data across tenants.
- Transaction-local settings cannot leak between requests on a pooled connection.

Negative:

- Every transaction pays one extra statement.
- Code that opens a transaction without the unit of work sees no data; such bugs look like empty results and need tests to catch them.
- A second `commit()` in a unit of work is easy to get wrong if the setting is not re-issued; a test covers it.
- The `SECURITY DEFINER` function is a privileged entry point; its pinned `search_path` and narrow result must be kept in review.
- Migrations run as the owner role `pplus_migrator`, which is the only role that manages the policies.
