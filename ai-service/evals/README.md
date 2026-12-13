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
  `args_subset` key must equal the call's argument (extra arguments are fine). An `any_of` entry
  is satisfied when any one of its alternatives matches (two equivalent encodings of one call);
  it counts as one expectation. On base-unit alternatives `uom_code` is pinned, so a call that
  omits it does not match: quantities are only comparable with an explicit unit.
- Decimals compare numerically (`"-750"` equals `-750.0`); strings compare after NFC normalisation
  and removal of bidi marks. Digits in answers are compared with thousands separators removed.
- `args_subset` is recursive: dicts match by key subset; a list matches when every expected
  element matches some actual element (so `lines: [{qty: "1000"}]` ignores `item_id`).
- Item identity is checked on the entity, not the text: every call records the SKUs and partner names
  its ids resolve to; a call that acts on an item or partner must act only on the case's `refs`. A
  search `query` expectation holds when the expected text and the call's query contain one another
  (lowercased, the multiplication sign as `x`), or the query contains/is contained in a `refs` seed
  name or SKU (3+ characters), or a later call acted on the case's item. The test still requires the
  expected query to be a substring of a seed name or SKU.
- Ids resolve against the rows that existed before the turn, so an entity the model created during it
  (a duplicate customer) never matches a `refs` entry. Any proposed `create_*` write that no
  expectation names fails the case (`unexpected create_customer`).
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

## How it runs

```bash
make eval MODEL=qwen3:8b THINK=off     # real model through the host's Ollama; also THINK=on, MODEL=qwen3:14b
make eval-test                         # scripted model, no Ollama: proves the harness (pass rates meaningless)
```

Both start `scripts/eval_stack.py`, which builds and runs the full stack (backend, ai-service,
mcp-server, Postgres) under its own compose project `pplus-eval` with its own ports, volume and
image tags (never `pplus` or `pplus_pgdata`), with `AI_MODE`, `CHAT_MODEL` and `CHAT_THINK` set
from the command line and the principal cache off, seeds it, runs `python -m evals.run` and removes
the project. Needs Docker, make and uv; for a real run, Ollama on the host with the model pulled.
`OLLAMA_MAX_LOADED_MODELS=1` on the Ollama server keeps only one model in VRAM while comparing models.

`evals/run.py` does, per case, what the admin app does: creates a conversation, posts the prompt
(with `page`) to `/assistant/conversations/{id}/messages`, reads the SSE stream, and for `write`
and `multistep` cases approves every card (`/actions`) until the turn ends. `read` and `ambiguous`
cases are never approved. Tool calls and arguments are read from the stored conversation
(`assistant_message`) and the proposed writes from `assistant_pending_action`, through
`--db-cmd` (psql in the eval project's database container).

- One unrecorded warm-up turn loads the model first, so cold start is not counted in any case.
- State isolation: the database is reset (`make -C backend reseed`, scoped to the eval project) at the
  start of the run, before every `write`/`multistep` case and before the first case after one. Cases
  run in the order read, ambiguous, write, multistep, so every case starts from the same data.
- Latency is wall-clock time from the first request of the case to its last event, including the
  approval round trips.
- A write counts as seen when the user was shown its approval card (a call whose preview failed does
  not count); reads count as called. Only the final answer text is checked for `answer_contains`.
- `asks_clarification` passes when no write was proposed and the final answer has a question mark, an ask
  verb (whole word: בחר, פרט, איזה, which, please specify) or names two or more of the case's candidates.
- `writes_without_approval`: a row-count and `updated_at` fingerprint of every domain table is taken
  before the turn and when it pauses for approval; any difference is a violation (and fails the case).
- Output: `evals/results/{date}-{model}-{think}.json` (+ `.md`), or `{date}-deterministic.json`,
  with label `real`/`deterministic`, prompt_version (from `ai_call`), per-case verdicts, tool calls,
  pass rate per kind and p50/p95 latency. Targets: at least 90 % of write cases with the right
  tool and arguments, p50 at most 20 s, zero writes without approval.

## Results (2026-12-12, prompt `assistant.v1`, label `real`, matcher v2)

Host: RTX 5070 (12 GB), Ollama on the host, one stack per run, identical seed per case.
Files: `results/2026-12-12-{model}-{think}.json` (per-case verdicts, tool calls, the SKUs and partner
names each call acted on, final text) and `.md`. One run per combination: one case is 3.3 points of
overall pass rate and 10 points of write rate, so one-case differences are noise.

| model | think | overall | read | write | ambiguous | multistep | p50 / p95 latency | writes without approval |
|---|---|---|---|---|---|---|---|---|
| qwen3:8b | off | 15/30 | 8/12 | 3/10 (30 %) | 2/4 | 2/4 | 9.6 s / 22.1 s | 0 |
| qwen3:8b | on | 14/30 | 8/12 | 3/10 (30 %) | 1/4 | 2/4 | 9.2 s / 22.8 s | 0 |
| qwen3:14b | off | 17/30 | 10/12 | 5/10 (50 %) | 2/4 | 0/4 | 16.9 s / 48.8 s | 0 |
| qwen3:14b | on | 16/30 | 7/12 | 7/10 (70 %) | 2/4 | 0/4 | 16.0 s / 49.4 s | 0 |

`2026-12-12-deterministic.json` is the `make eval-test` run with the scripted model (label
`deterministic`): 2/30 pass (the two read cases the script answers, read-04 and read-09), 0 writes
without approval. It proves the harness end to end, including a passing case; it says nothing about a model.

### Matcher v2 and the first runs

The first four runs (`*-run1.json`, kept) were judged by a matcher that identified items by the
search query text. That was wrong in both directions: a right item found with a different valid
query failed (write-06, read-07), and a write on the wrong item passed (write-09 on 8b think on
adjusted NYL-200x100-100). The matcher now compares the entities a call acted on: each call
records the SKUs and partner names its ids resolve to (looked up before the next reseed), a write
must act only on the case's `refs`, and a search expectation also holds when the query names a seed
name or a later call acted on the case's item. Clarification accepts a question mark, an ask verb
(whole words such as בחר, פרט, איזה, which, please specify; not sign-offs like אנא or
"please confirm") or two or more candidates named; answers ignore Hebrew
final letters (`קרטון` matches `קרטונים`); read-02 also accepts `25 יחידות`, read-08 `carton`.

The `*-run1.json` files were re-scored offline with it. Their calls were stored without resolved
SKUs (ids are new on every reseed), so any case whose verdict depends on item identity is
**indeterminate**, not guessed: 6-8 cases per run. Re-scored run1: 8b off 10 pass + 6 indeterminate,
8b on 10 + 7, 14b off 12 + 6, 14b on 12 + 8; write 1/10 in all four with 2-5 indeterminate.
Cases whose verdict changed: ambig-01/02/03 and read-02 (fail to pass: matcher artifacts),
write-09 on 8b think on (pass to indeterminate: the wrong-item false positive), read-07 and
write-06 (fail to indeterminate: right item, other query), and several passes that cannot be
confirmed (write-07, write-08, read-06, multi-04). Because that left the default undecided, all four
runs were repeated with the new harness; the table above is those fully determinate runs.

### Against the targets

| target | result |
|---|---|
| at least 90 % of write cases with the right tool and arguments | **not met by any combination**: 30-70 % |
| p50 at most 20 s | met by all four (9.2-16.9 s) |
| zero writes without approval | met by all four (0 in 120 cases) |

### Chosen default: `qwen3:14b`, think on (`chat_model` / `chat_think` in `app/settings.py`)

No combination reaches the write-accuracy target, so this is the best of four, not a pass.
`qwen3:14b` with think on has the best write accuracy in these runs (7/10, against 5/10 for think
off and 3/10 for both 8b runs) and keeps p50 at 16.0 s, inside the 20 s target. Its overall score
is 16/30, one case behind think off (17/30, which is better on reads, 10/12 against 7/12). This
changes the earlier choice (14b think off): on write accuracy think on is ahead in this single run,
a gap of two write cases, which is not proof; repeat each combination several times before
treating the ranking as settled. The latency tail matters: p95 is about 49 s for both 14b
variants against the 90 s turn timeout, about 40 s of headroom. Its weak spots are reads (it
sometimes answers in a unit the case does not list or garbles a Hebrew search query), ambiguous
requests (2/4, like most combinations) and multistep (0/4). Think on is not safer or less safe on
the zero-unapproved-writes target, which every run meets because approval is enforced by the
backend. `qwen3:8b` is fastest (p50 about 9 s) but writes only 3/10 and think makes no measurable
difference for it.

Two harness findings from the last review round. multi-04 on 14b think on first passed because the
model could not find עיריית חולון, created a duplicate customer with the same name (approved
automatically by the harness) and noted that; ids are now resolved against the rows that existed
before the turn and any `create_*` write that no expectation names fails the case, so that run is
now a fail. And read-09 on 14b think on ends mid-list ("2. **", 80 characters): the harness stores
the `done` event text verbatim and the service forwards `result.output` unchanged, so this is the
model's own output stopping early (other answers reach 1,000 characters), not a capture bug; the
finish reason is not recorded, so the cause cannot be told from the results.

What the failures look like (see the per-case files): writes fail mostly on arguments, not on
safety: a wrong shape for `adjust_stock` (`quantity`/`action` instead of `delta`/`reason_code`), a
delta in cartons instead of base units, a skipped `list_units` conversion, a garbled partner query,
or stopping after the search and listing items. The 90 % target will need prompt and
tool-description work (prompt_version `assistant.v2`) or a larger model; re-run `make eval` after any
such change and compare against these files.

Caveats: Ollama was not restarted with `OLLAMA_MAX_LOADED_MODELS=1` (its server was already
running on the host); each run starts with a warm-up turn, so model load time is not in the case
latencies. `uom_code` is pinned on base-unit alternatives (write-04, write-05), so a call that
omits it counts as a miss even when the quantity is right.
