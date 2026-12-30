# Ledger drift runbook

How Pplus detects ledger drift, how to investigate a non-zero drift alert, and how to recover safely without ever mutating `stock_move`.

## Core invariant

1. **The ledger (`stock_move`) is the source of truth; `stock_balance` is a materialized view.**
2. **`stock_move` is strictly append-only**, enforced twice over in `0006_documents_ledger.py`:
   - Database trigger `stock_move_immutable` raises `P0001` (`stock_move is append-only`) on any `UPDATE` or `DELETE`, **even for the table owner (`pplus_migrator`)**.
   - Runtime role `pplus_app` has `UPDATE`, `DELETE`, and `TRUNCATE` revoked on `stock_move`.
3. **NEVER manually edit, update, or delete rows in `stock_move`, and NEVER drop or disable `stock_move_immutable`.**
   - Business/inventory corrections are always posted through the API as reversing documents (`POST /api/v1/documents/{id}/reverse`) or adjustment documents (`POST /api/v1/adjustments`).

## How `ledger.rebuild_check` works

- **Implementation:** `backend/app/modules/ledger/rebuild.py` (`compute_drift`) and `LedgerService.rebuild`.
- **Single-statement snapshot (ruling R41):** recomputes on-hand balances by summing `+qty_base` (`location_to_id`) and `-qty_base` (`location_from_id`) across `stock_move` (mapping `NULL` `lot_id` to sentinel UUID `00000000-0000-0000-0000-000000000000`) and `FULL OUTER JOIN`ing against `stock_balance` in **one SQL statement**. Because both tables are read in the same `READ COMMITTED` snapshot, concurrent postings cannot cause false drift.
- **Endpoints:**
  - `POST /api/v1/admin/ledger/rebuild` (requires `Idempotency-Key: <uuid>`) — runs the check, persists a `balance_check` row (`run_at`, `drift` JSONB, `drift_count`, `triggered_by`), emits a `balance.drift` outbox event if `drift_count > 0`, and returns `BalanceCheckOut`.
  - `GET /api/v1/admin/ledger/checks` — returns the 20 newest `balance_check` rows.
- **Schedule:** runs nightly at `02:30 UTC` via `ops/backups/maintenance.sh ledger-check`, which updates `pplus_ledger_drift_count` and exits non-zero on any drift.
- **Read-only by design:** `rebuild` NEVER rewrites `stock_balance`. Any non-zero drift is a **critical bug report** or evidence of out-of-band database tampering.

## Incident response when drift is non-zero

### 1. Confirm reproducibility

Run an immediate manual rebuild check with a fresh UUID `Idempotency-Key`:

```bash
curl -fsS -X POST \
  -H "Idempotency-Key: $(uuidgen)" \
  http://127.0.0.1:8005/api/v1/admin/ledger/rebuild | jq .
```

If `drift_count > 0` persists, treat this as a **SEV-1 integrity incident**.

### 2. Preserve evidence before changing anything

Export the latest `balance_check` rows, `audit_log` entries around the incident window, and recent `api` logs. If drift is actively growing across repeated checks (indicating a live code bug on every posting), put the API into maintenance mode (`docker compose stop api` or return 503 at the reverse proxy) until root cause is identified.

### 3. Run forensics queries

Connect as `pplus_migrator` (`MIGRATION_DATABASE_URL`). Because `FORCE ROW LEVEL SECURITY` is enabled on all ledger tables, always bind `app.tenant_id` inside a transaction first.

#### 3a. List tenants and inspect latest `balance_check` rows

```sql
SELECT id, slug FROM public.tenant ORDER BY slug;
```

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<TENANT_UUID>', true);

SELECT id, run_at, triggered_by, drift_count, drift
FROM public.balance_check
ORDER BY run_at DESC
LIMIT 10;
COMMIT;
```

#### 3b. Expand drifting keys with human-readable SKU and location names

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<TENANT_UUID>', true);

WITH latest AS (
    SELECT drift
    FROM public.balance_check
    WHERE drift_count > 0
    ORDER BY run_at DESC
    LIMIT 1
),
rows AS (
    SELECT (d->>'item_id')::uuid        AS item_id,
           (d->>'location_id')::uuid    AS location_id,
           (d->>'lot_id')::uuid         AS lot_id,
           (d->>'ledger_on_hand')::numeric  AS ledger_on_hand,
           (d->>'balance_on_hand')::numeric AS balance_on_hand
    FROM latest, jsonb_array_elements(latest.drift) AS d
)
SELECT i.sku,
       i.name_he,
       l.name AS location_name,
       l.kind AS location_kind,
       r.lot_id,
       r.ledger_on_hand,
       r.balance_on_hand,
       (r.ledger_on_hand - r.balance_on_hand) AS delta
FROM rows r
LEFT JOIN public.item i     ON i.id = r.item_id
LEFT JOIN public.location l ON l.id = r.location_id
ORDER BY i.sku, l.name;
COMMIT;
```

#### 3c. Inspect all moves and documents for an affected item

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<TENANT_UUID>', true);

SELECT m.id AS move_id,
       m.created_at,
       m.occurred_at,
       d.kind,
       d.number,
       d.status,
       m.qty_base,
       m.uom_code,
       m.qty_display,
       lf.name AS from_loc,
       lt.name AS to_loc,
       m.lot_id,
       m.reverses_move_id
FROM public.stock_move m
JOIN public.document d  ON d.id = m.document_id
JOIN public.location lf ON lf.id = m.location_from_id
JOIN public.location lt ON lt.id = m.location_to_id
WHERE m.item_id = '<ITEM_UUID>'
ORDER BY m.created_at DESC
LIMIT 50;
COMMIT;
```

#### 3d. Compare `stock_balance` timestamp & `item_stat`

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<TENANT_UUID>', true);

SELECT item_id, location_id, lot_id, on_hand, version, updated_at
FROM public.stock_balance
WHERE item_id = '<ITEM_UUID>';

SELECT item_id, on_hand, available, low_since, updated_at
FROM public.item_stat
WHERE item_id = '<ITEM_UUID>';
COMMIT;
```

#### 3e. Check for out-of-band DB modifications

- Compare `stock_balance.updated_at` against the latest `stock_move.created_at` for the same `(item_id, location_id)`. If `stock_balance.updated_at` is newer than any `stock_move` (or no matching `document` exists in `audit_log`), someone or an external script wrote to `stock_balance` directly.
- Check PostgreSQL server logs around `stock_balance.updated_at` for non-application connections (`usename = 'pplus_migrator'`).

### 4. Root-cause fix first

- If caused by an application or migration bug: fix the code, add a regression test (unit + integration), and deploy the fix **before** reconciling `stock_balance`.
- If caused by an out-of-band manual SQL edit: audit access, rotate `POSTGRES_PASSWORD` (see `docs/ops/secret-rotation.md`), and document the incident.

### 5. Controlled `stock_balance` reconciliation (only after root cause is fixed)

Remember: **`stock_move` is never edited.** Only the materialized `stock_balance` (and derived `item_stat`) is brought back into agreement with `stock_move`, inside a single reviewed transaction while writers are paused (or via a reviewed Alembic migration):

1. Take an on-demand backup first (`ops/backups/backup.sh`).
2. Pause writers (`docker compose stop api`).
3. Recompute and upsert `stock_balance` from `stock_move` for the affected tenant inside one transaction, then verify `compute_drift` returns 0 rows **before** `COMMIT`:
   ```sql
   BEGIN;
   SELECT set_config('app.tenant_id', '<TENANT_UUID>', true);

   WITH ledger AS (
       SELECT item_id, location_id, lot_id, SUM(delta) AS on_hand
       FROM (
           SELECT item_id, location_to_id AS location_id,
                  COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid) AS lot_id,
                  qty_base AS delta
           FROM public.stock_move
           UNION ALL
           SELECT item_id, location_from_id,
                  COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid),
                  -qty_base
           FROM public.stock_move
       ) m
       GROUP BY item_id, location_id, lot_id
   )
   INSERT INTO public.stock_balance (tenant_id, item_id, location_id, lot_id, on_hand, version, updated_at)
   SELECT current_setting('app.tenant_id')::uuid, l.item_id, l.location_id, l.lot_id, l.on_hand, 1, now()
   FROM ledger l
   ON CONFLICT (tenant_id, item_id, location_id, lot_id)
   DO UPDATE SET on_hand = EXCLUDED.on_hand,
                 version = public.stock_balance.version + 1,
                 updated_at = now()
   WHERE public.stock_balance.on_hand <> EXCLUDED.on_hand;

   -- Zero out any orphan stock_balance rows that have no moves in stock_move.
   UPDATE public.stock_balance b
   SET on_hand = 0, version = version + 1, updated_at = now()
   WHERE b.on_hand <> 0
     AND NOT EXISTS (
         SELECT 1 FROM public.stock_move m
         WHERE m.item_id = b.item_id
           AND (m.location_to_id = b.location_id OR m.location_from_id = b.location_id)
           AND COALESCE(m.lot_id, '00000000-0000-0000-0000-000000000000'::uuid) = b.lot_id
     );

   -- Refresh item_stat for internal locations from the reconciled balances.
   UPDATE public.item_stat s
   SET on_hand = COALESCE(agg.total_on_hand, 0),
       available = COALESCE(agg.total_on_hand, 0),
       updated_at = now()
   FROM (
       SELECT b.item_id, SUM(b.on_hand) AS total_on_hand
       FROM public.stock_balance b
       JOIN public.location l ON l.id = b.location_id
       WHERE l.kind = 'internal'
       GROUP BY b.item_id
   ) agg
   WHERE s.item_id = agg.item_id;

   COMMIT;
   ```
4. Restart `api`, run `POST /api/v1/admin/ledger/rebuild` with a new `Idempotency-Key`, and verify `"drift_count": 0`.

## Alerts

### Alert: PplusLedgerDriftDetected
`pplus_ledger_drift_count > 0` — one or more `(item_id, location_id, lot_id)` keys in `stock_balance` disagree with the sum of `stock_move`.

1. Follow "Incident response when drift is non-zero" above immediately.
2. Never edit or delete `stock_move` rows to silence the alert.
3. The alert clears once the root cause is fixed, `stock_balance` is reconciled, and `maintenance.sh ledger-check` records `pplus_ledger_drift_count 0`.
