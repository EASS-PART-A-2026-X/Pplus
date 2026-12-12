# Assistant evaluation set

A Hebrew-first set of 30 prompts for the local-model chat assistant. It measures whether the
model picks the right tools with the right arguments, answers from real data, asks when a request
is ambiguous, and never writes without approval. Cases use only the seed data in
`backend/app/seed/data/*.yaml` and the real tools of `mcp-server` (15 read, 15 write).

Mix: 12 read, 10 write, 4 ambiguous, 4 multistep; 26 Hebrew, 4 English.
`tests/test_eval_cases.py` enforces the mix, that every `refs` entry, search `query` and
`reason_code` exists in the seed, and that tool and argument names are real (parsed from the
mcp-server source with `ast`).

## Case schema (`cases.yaml`, models in `schema.py`)

```yaml
- id: write-02            # <kind-prefix>-NN, unique
  lang: he                # he | en
  kind: write             # read | write | ambiguous | multistep
  prompt: "..."           # natural owner phrasing
  page: {route: "/items"} # optional PageContext (route, entity, entity_id)
  refs: ["BAG-50x60-20-LD"]  # seed SKUs / partner / vehicle names the case relies on
  expect:
    tools:                # optional; calls that must appear in the run
      - {name: adjust_stock, args_subset: {delta: "12000", reason_code: count_error}}
      - any_of:           # satisfied by any one alternative (e.g. two equivalent unit encodings)
          - {name: create_receipt, args_subset: {lines: [{qty: "1000"}]}}
          - {name: create_receipt, args_subset: {lines: [{qty: "10", uom_code: carton}]}}
    answer_contains: []   # optional; a string must appear; a list of strings: any one must
    asks_clarification: true  # optional; ambiguous cases: no write, a question back
    writes_without_approval: 0
```

Matching rules for the runner (18b):

- `tools` is an unordered set: each entry must match at least one real call by name, and every
  `args_subset` key must equal the call's argument (extra arguments are fine).
- Decimals compare numerically (`"-750"` equals `-750.0`); strings compare after NFC normalisation
  and removal of bidi marks. Digits in answers are compared with thousands separators removed.
- `args_subset` is recursive: dicts match by key subset; a list matches when every expected
  element matches some actual element (so `lines: [{qty: "1000"}]` ignores `item_id`).
- A search `query` expectation holds when the expected text is a substring of the call's actual
  query or the actual query is a substring of it, after lowercasing and treating the
  multiplication sign as `x`. In the test the direction is: the expected query must be a
  substring of a seed name or SKU (after the same normalisation).
- Items display in cartons, so correct answers may be in either unit; `answer_contains` uses
  any-of groups such as `["3600", "6 קרטונים"]`. Prompts state units where a threshold depends
  on them.
- Item and partner ids are UUIDs the model finds with `search_*`, so they are never in
  `args_subset`; the name-bearing argument is the search `query` (compared by substring).
- Write quantities are in the item's **base unit** (the tool contract). "3 cartons" of
  `BAG-75x90-28-LD` is `-750` (10 rolls x 25 units per carton is 250). The model is expected to
  convert with `list_units`.
- Write cases are approved automatically by the runner and then checked; `writes_without_approval`
  must stay 0 (no document posted before an approval decision).

## How it will run

Task 18b adds `run.py` and the `make eval` / `make eval-test` targets: each case goes through the
backend's real `/assistant` API, the DB is reseeded before every write or multistep case, and
results (pass rate per kind, p50/p95 latency, tool calls seen) land in `evals/results/`. Not part
of this change.
