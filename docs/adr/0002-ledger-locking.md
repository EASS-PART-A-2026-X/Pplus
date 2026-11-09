# 0002 — Ledger locking

Status: Accepted, 2026-11-07

## Context

Posting a document changes `stock_balance` rows, allocates a document number and refreshes `item_stat`, all in one transaction. Two failure modes appear under concurrency:

- A conditional `UPDATE stock_balance SET on_hand = on_hand + :d WHERE ...` matches no row the first time an item reaches a location. The update silently does nothing, or a fallback insert races with another poster.
- Two documents touching the same balance rows in opposite order (A then B, B then A) deadlock, and the database aborts one of them with an unpredictable error.

The ledger must also stay independent: it cannot import the documents, catalog or inventory modules without creating import cycles.

## Decision

Posting follows upsert-then-lock (spec 7.3):

1. Lock the document row with `SELECT ... FOR UPDATE`.
2. Aggregate the planned moves into deltas per balance key `(tenant, item, location, lot)` and sort the keys.
3. `SET LOCAL lock_timeout = '2s'`, then `INSERT ... ON CONFLICT DO NOTHING` so every balance row exists. The insert waits on a row another in-flight posting has inserted or updated but not committed; the timeout bounds that wait.
4. `SELECT ... FOR UPDATE NOWAIT` on those rows, in sorted key order.
5. Apply the deltas, allocate the number from `document_counter` (`FOR UPDATE`), insert moves, then refresh `item_stat`.

Lock order is always: document, balances, counter, item_stat. Sorted acquisition removes opposite-order deadlocks. `NOWAIT` turns contention on a locked row into SQLSTATE `55P03` at once; any other wait from the balance step on (the upsert above, the counter, `item_stat`) ends after the 2 s `lock_timeout` with the same SQLSTATE. Either way the transaction rolls back and the request returns `409 stock.busy`; the client retries.

The ledger depends on a `PostingPort` protocol that it defines. The documents module implements it (locking, guards, planning, stamping lines). The ledger imports no other module; an import-linter contract will enforce this.

## Consequences

Positive:

- No deadlocks between postings that follow the sorted order.
- First receipt into a location works because the row exists before it is locked.
- A request never waits on a balance row longer than the lock timeout: a posting waits at most 2 s on a balance row held by another in-flight posting, then returns `409 stock.busy`. The failure is explicit and retryable.
- The ledger can be tested with a fake `PostingPort`.

Negative:

- Under heavy contention on one item and location, callers see `409 stock.busy` and must retry (the spec says to retry once).
- Lock order is a convention: new code that locks the counter or `item_stat` before balances can reintroduce deadlocks. Reviewers must check it.
- One extra indirection (`PostingPort`) compared with calling the documents service directly.
