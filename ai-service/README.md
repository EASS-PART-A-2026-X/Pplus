# ai-service

Stateless FastAPI + Pydantic AI service behind the Pplus EX3 assistant. The backend streams
turns to it; tools come from the internal `mcp-server`. Run `make check` before committing.

## Commands

`make install` · `make dev` (port 8100) · `make check` · `make openapi-snapshot` · `make lock`

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `AI_MODE` | `test` | `real` or `test` |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Ollama base URL |
| `CHAT_MODEL` | `pplus-qwen3-14b` | model name (derived model, `make ollama-model`) |
| `CHAT_THINK` | `false` | enable model thinking (`false` sends `reasoning_effort: none`; Ollama's `/v1` ignores `think: false`) |
| `CHAT_TEMPERATURE` | `0.3` | sampling temperature |
| `CHAT_TOP_P` | `0.8` | nucleus sampling |
| `MAX_OUTPUT_TOKENS` | `2048` | cap of one model call |
| `MAX_WRITE_PROPOSALS` | `5` | write actions per approval batch |
| `TOOL_ROUTING` | `true` | send `core` plus only the tool groups the request needs, with compact schemas (see Tool router); `false` is keyword-only: `core` plus the groups the message names, no page, carry-over or default pair (it never sends all 56 tools, which do not fit the 8k window) |
| `TOOL_SCHEMA_MAX_TOKENS` | `3300` | hard cap (estimated tokens) on the tool schemas of one model call; past it the least certain groups are dropped first (never the group of a tool awaiting approval) |
| `VERIFY_TIMEOUT_SECONDS` | `20` | own deadline of the write check (also capped by the turn budget left); on timeout or error the card is shown unchecked and `pplus_ai_verify_failures_total` counts it |
| `VERIFY_MAX_TOKENS` | `1024` | reasoning budget of the write check |
| `PROGRESS_EVENT` | `true` | immediate `tool_start`/`tool_end` pair `thinking` before any queue or model wait (first event < 1 s) |
| `VERIFY_WRITES` | `true` | second reasoning call confirms a proposed write before its card (`AI_MODE=real` only) |
| `PROVIDER` | `ollama` | only `ollama` (masking is required before a non-local provider) |
| `MCP_URL` | `http://mcp-server:8200/mcp` | MCP endpoint |
| `MCP_PREVIEW_URL` | `http://mcp-server:8200/internal/preview` | preview endpoint |
| `PREVIEW_SECRET` | (required) | shared secret for previews |
| `AI_SERVICE_SECRET` | (required) | `X-Service-Secret` the backend sends |
| `TURN_TIMEOUT_SECONDS` | `80` | per-turn timeout, queue wait included; the backend requires its own 90 s to be 5+ s longer |
| `MAX_TOOL_CALLS` | `12` | tool calls per turn |
| `PROMPT_VERSION` | `assistant.v2` | prompt file used (empty = this default) |
| `OLLAMA_BASE_URLS` | (empty) | comma list of Ollama servers; overrides `OLLAMA_URL`; least-busy routing, a failed one is skipped |
| `MODEL_SLOTS_PER_ENDPOINT` | `1` | concurrent turns per server |
| `QUEUE_MAX_LENGTH` | `8` | turns allowed to wait for a slot (a resume with approved writes is never refused for a full queue and goes first, but can still get `assistant.busy` after the wait; its cards then return to pending) |
| `QUEUE_MAX_WAIT_SECONDS` | `30` | longest wait; beyond it `assistant.busy` |
| `ENDPOINT_PROBE_SECONDS` | `15` | health/digest probe interval (0 = startup only) |
| `ALLOW_REMOTE_MODEL` | `false` | allow a model URL outside loopback/private/compose-internal (else the service refuses to start) |
| `MODEL_DIGEST` | (empty) | pin of the model weights (>= 12 hex of `ollama list`); mismatch degrades `/health` and refuses chat |
| `SCRIPTED_DELAY_MS` | `0` | test mode: delay of every scripted model response |
| `METRICS_TOKEN` | (empty) | bearer token for `GET /metrics`; empty = 404 |

## Tool router

The model window is small, so a turn does not send every tool. `app/router.py` picks the tools:

- **Groups.** Every MCP tool declares `meta={"group": ...}` (the table is pinned by
  `mcp-server/tests/test_groups.py`): `core` (always sent, 7 read tools), `items`, `stock`,
  `item_units`, `reasons`, `receipts`, `shipments`, `transfers`, `doc_admin` (approve, post, cancel, reverse, edit
  a draft), `partners`, `partner_info` (notes, summary), `locations`, `fleet` (vehicles), `docks`, `catalog` (categories, units, rules),
  `reports`. Each group plus core fits the budget with headroom
  (`test_every_single_group_fits_next_to_core_with_headroom`). A tool with no group is `core` and is
  reported (`pplus_ai_tool_group_warnings_total`).
- **Selection per turn**, most certain first: groups loaded by `load_tools`, keywords in the user's
  message (Hebrew with the usual one-letter prefixes, and English stems) and tools already called
  this turn, the admin page, the previous turn's own groups (one turn), the default groups
  (`stock`, `receipts`, `shipments`), then groups of tools used in older turns. A turn resumed after an approval
  protects only the group of the approved call; the groups of the paused step rank as carried
  (above the default groups, below the message's own words) and the groups the original message
  names are added, so the next step of a multi-step request is not left without its tool.
- **Page context.** `POST /v1/chat` takes the optional `page` field (`{route, entity?, entity_id?}`;
  the admin panel sends it, the backend relays it unchanged; it is in the OpenAPI snapshot).
- **Across turns.** The run's selected groups are stamped on its last model response
  (`metadata.tool_groups`), which the backend stores with the turn like any other message field.
  A resume after an approval ranks that set with the previous turn's picks (above the default, below the message's own words; only the group of the approved call itself is never dropped) and adds what the message names; the next turn
  also gets the groups the previous turn picked for itself (its own keyword, page and `load_tools`
  groups: carried for one turn only, never re-carried), so a short answer to a clarifying question
  keeps its group. Groups of tools used in older turns rank below even the default pair.
- **`load_tools(group)`** is offered while some group is not loaded. The model calls it when the tool
  it needs is missing; the group stays for the rest of the turn and the call counts against
  `MAX_TOOL_CALLS`.
- **Compact schemas.** The model sees the server's schemas without JSON-schema `title`s and
  `default: null`. Every description stays whole (they carry the unit, id and write rules), and
  names, types, enums and `required` are unchanged; arguments are still validated against the
  server's full schema. Tool descriptions are kept whole too.
- **Budget.** The estimated tokens of the chosen schemas are logged each turn and observed in
  `pplus_ai_tool_schema_tokens`; above `TOOL_SCHEMA_MAX_TOKENS` groups are dropped from the least
  certain: groups used in older turns, then the default pair, then the previous turn's carried
  groups, then page groups, then keyword groups (and tools called in this turn); core and groups loaded by `load_tools` this turn are never
  dropped (`load_tools` says so honestly when a group cannot fit) and counted in
  `pplus_ai_tool_groups_dropped_total`. `pplus_ai_tool_group_loads_total{group,source}` shows why
  groups were loaded.

Routing cases for the real model are in `evals/cases_ws5a.yaml` (`--cases evals/cases_ws5a.yaml`).
`tests/fixtures/mcp_tools.json` is a dump of the mcp-server's `list_tools` (name, description,
inputSchema, annotations, meta). After the mcp-server's tools or groups change, re-dump it (from
`mcp-server/`: `PYTHONPATH=. uv run python -c "..."` over `fastmcp.Client(app.main.mcp).list_tools()`,
sorted by name) and regenerate the golden compact schemas with one command:
`UPDATE_GOLDEN=1 uv run pytest tests/test_router.py -k golden`. The routing invariants
(`test_every_tools_group_is_a_known_group`, `test_no_tool_silently_lands_in_core`, core <= 7 tools,
every group has keywords) hold for any tool list; the "declared group" test is skipped only while
the mcp-server declares no group at all. At runtime `pplus_ai_tool_group_warnings_total{kind}` counts
tools without `meta.group` (`undeclared`) and groups the router does not know (`unknown_group`).

## Message fixtures

`tests/fixtures/{superseded_return,user_prompt,seal_reply}.json` are the exact Pydantic AI
JSON for the three message builders in `app/schemas.py`. The backend's copy
(`backend/app/ai_client/schemas.py`) is compared against them.
