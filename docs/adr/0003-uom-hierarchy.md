# 0003 — Unit-of-measure hierarchy

Status: Accepted, 2026-11-07

## Context

Items are counted in several units (for example roll, carton, pallet) and stock is held in one base unit. Users enter and read quantities in any unit of an item's chain. Conversion factors can be edited later, and old documents and moves must still show what was true when they were posted.

## Decision

- Each item has a unit tree anchored at its base unit (the root, no parent). Every other unit has one parent and a factor relative to that parent.
- `factor_to_base` is stored per unit and recomputed for the whole tree whenever the tree is edited (`resolve_factors`, a pure function).
- Document lines and stock moves keep snapshots: `uom_code`, `uom_factor_snapshot` and `qty_display` (the quantity as entered). Moves also keep `qty_base`. The snapshot is taken at posting time, so changing a factor later never alters history.
- Arithmetic uses exact `Decimal`. `qty_base = qty × factor_to_base`, quantised to 6 places with `ROUND_HALF_EVEN`, matching `NUMERIC(18,6)`.
- Display rounding uses the unit's precision and the item's mode: nearest is `ROUND_HALF_EVEN`, up is `CEILING`, down is `FLOOR`.
- Factors that are zero or negative, whose cumulative value rounds to zero, or whose result overflows `NUMERIC(18,6)`, are rejected as `uom.factor_invalid`. Missing base, cycles, orphan parents and duplicate codes are also tree errors.
- Pairwise conversion tables (a row per unit pair) are rejected.

## Consequences

Positive:

- Any quantity converts to base with one multiplication; stock and reports always use one unit.
- Historical documents and moves are stable after factor edits.
- Tree validation is a pure function and is fully unit-testable.
- Six-place half-even rounding is deterministic and matches the column type.

Negative:

- Editing a tree rewrites stored factors for all units of that item; this must happen in one transaction.
- Snapshots duplicate data on every line and move.
- Conversion between non-base units goes through base and can round at the sixth place.
- Units not related by a parent chain need a separate item or tree; cross-tree conversion is not supported.
- A pairwise table would allow arbitrary ratios, but it needs a row per pair, can become inconsistent (A to B to C differing from A to C), and is harder to validate. That is why it was rejected.
