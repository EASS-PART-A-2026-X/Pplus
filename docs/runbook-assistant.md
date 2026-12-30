# Assistant runbook

Operating the chat assistant: `api` (backend) -> `ai-service` -> `mcp-server` -> `api`, with Ollama on the host. `ai-service` and `mcp-server` are internal to the compose network. The backend does not depend on them: when either is down, CRUD, posting and `/readyz` keep working and only the assistant degrades.

## Start

```bash
cd backend
cp .env.example .env   # first time; set PREVIEW_SECRET, AI_SERVICE_SECRET, ASSISTANT_TOKEN_SECRET (openssl rand -hex 32)
make up                # waits for the health checks of api, ai-service and mcp-server
```

`make env-check` fails when any of the three secrets is missing or empty. `ASSISTANT_TOKEN_SECRET` goes to `api` only; `PREVIEW_SECRET` goes to ai-service and mcp-server; `AI_SERVICE_SECRET` goes to api and ai-service.

## Modes

| `AI_MODE` | Model | Use |
| --- | --- | --- |
| `test` (default) | Scripted deterministic model, no Ollama: a message with "כמה" runs `search_items` and answers; one with "הוסף" proposes `adjust_stock` (+1 on the first item found) | CI, stack smoke |
| `real` | Local Ollama (`CHAT_MODEL`, default `pplus-qwen3-14b`) | Real use |

## Switching to a real model

1. Install Ollama on the host, pull the base model and create the derived chat model once: `ollama pull qwen3:14b` then `make -C ai-service ollama-model`. The derived model (`ai-service/ollama/Modelfile.qwen3-14b`) fixes the context at 8192 tokens: Ollama's OpenAI-compatible `/v1` endpoint ignores `num_ctx`, and the server default of 4096 truncates the tool definitions plus a multi-step turn. A 12 GB GPU holds it fully; if VRAM is short lower `num_ctx` rather than dropping tools.
2. Limit memory use: start Ollama with `OLLAMA_MAX_LOADED_MODELS=1` (the receipt scan uses a second model, `qwen2.5vl:7b`; with one slot the models swap instead of competing for RAM/VRAM) and set `OLLAMA_KEEP_ALIVE` (for example `30m`) so the model stays loaded between questions. Cold load takes 10-20 s and the first turn is slower; the UI shows "model loading".
3. Make Ollama reachable from the container: `OLLAMA_HOST=0.0.0.0:11434` on the host if it only listens on loopback. ai-service reaches it via `OLLAMA_URL` (default `http://host.docker.internal:11434`; compose maps `host.docker.internal` to the host gateway on Linux).
4. In `backend/.env` set `AI_MODE=real` (optionally `CHAT_MODEL`; `CHAT_THINK` defaults to `false`: reasoning off gives answers in 1-4 s; `true` is 5-10x slower and not clearly better since the tools resolve and verify their own arguments. Ollama's `/v1` ignores `think: false`; the service sends `reasoning_effort: none`), then `make up` again to recreate ai-service.
5. Check: `docker compose -f ../compose.yaml --env-file .env ps` shows ai-service `healthy`; ask the assistant something in the panel.

Only the local `ollama` provider is allowed; a remote provider needs personal-data masking first (FR-AI-09, deferred to the cloud phase).

## Limits

Turn timeout 80 s in the ai-service (90 s in the api); at most `MAX_TOOL_CALLS` (12) tool calls per model run (a turn that has a write denied runs the model a second time); pending actions expire after 600 s; the delegation token lives 180 s; execution lease 100 s; circuit breaker opens after 5 consecutive failures for 60 s; queue wait 30 s inside that budget (`QUEUE_MAX_WAIT_SECONDS`), 8 waiting turns (`QUEUE_MAX_LENGTH`); 500 turns per user per day (`ASSISTANT_MAX_TURNS_PER_DAY`); the last 12 turns are sent as history (`ASSISTANT_HISTORY_TURNS`).

## Symptoms and fixes

| Code (HTTP status in the problem body) | Symptom | Fix |
| --- | --- | --- |
| `assistant.unavailable` | "The assistant is unavailable right now". ai-service or mcp-server is down, unreachable, or the breaker is open (5 failures, 60 s). The breaker's refusal arrives as an SSE `error` event after the 200 response; a problem response (503) is only sent when `ASSISTANT_TOKEN_SECRET` is missing. | from `backend/`: `docker compose -f ../compose.yaml --env-file .env ps` and `... logs ai-service mcp-server` (or `make logs` for the api); restart the one that is unhealthy (`make up`). After 60 s the breaker half-opens and admits one probe call; it closes only if that probe succeeds, otherwise it stays open for another 60 s. Check `AI_SERVICE_URL=http://ai-service:8100` and that `AI_SERVICE_SECRET` is identical for api and ai-service. `/readyz` reports `ai_service: down`; the rest of the API still works. |
| `assistant.model_unavailable` | ai-service is up but the model call failed. | `AI_MODE=real`: is Ollama running, `ollama list` has `qwen3:14b`, `OLLAMA_HOST` listens beyond loopback, `OLLAMA_URL` is right, host firewall allows port 11434. Memory pressure: `OLLAMA_MAX_LOADED_MODELS=1`. Or switch to `AI_MODE=test`. |
| `assistant.token_invalid` | A tool call is rejected by the backend: the delegation token is expired (180 s), malformed or signed with another key. | Retry the message (a fresh token is minted per turn). If it persists, `ASSISTANT_TOKEN_SECRET` changed while turns were in flight, or the clocks differ; restart `api`. |
| `assistant.scope_denied` | The assistant tried an endpoint outside its allow-list (or a write without an approved action). | Expected for out-of-scope requests; nothing was changed. If a legitimate tool is blocked, the mcp-server and backend allow-list (`scope.py`) are out of step: redeploy both. |
| `assistant.action_expired` | The user approved a card older than 600 s. | Nothing was written. Ask the assistant to propose the action again. Tune with `ASSISTANT_ACTION_TTL_SECONDS`. |
| `assistant.action_not_pending` | The card was already approved, rejected or superseded (a new message cancels open cards). | Reload the conversation to see its outcome; re-approving with the same idempotency key never posts twice. |
| `assistant.batch_incomplete` | The decision omitted some of the cards proposed in one turn. | Decide all cards of the batch together (the UI does this). For API clients, send every pending action id. |
| `assistant.turn_in_progress` | A second message was sent while the previous turn is still running. | Wait for the turn to finish (90 s budget); then resend. A turn whose producer died is noticed within 9 s of its last heartbeat (`ASSISTANT_HEARTBEAT_STALE_SECONDS`) and is failed and sealed by the next message. An approved write whose outcome is unknown keeps its 100 s lease (messages wait; the card then shows "unknown"); after a failure the service reports as known (no write started), the card is `failed` at once and nothing waits. |
| `assistant.turn_limit` | The model needed more than `MAX_TOOL_CALLS` (12) tool calls for one answer, or the turn used up its 90 s budget. | Ask a narrower question. If it loops, check the model (a larger model) and the `ai_call` rows. |
| `assistant.daily_limit` | 429: the user used their daily turns. | Wait for the next UTC day or raise `ASSISTANT_MAX_TURNS_PER_DAY` and restart `api`. |
| `assistant.busy` | Every model slot is taken and the wait line is full, or the wait ran out. Nothing ran. A decision (approve/deny) is never turned away for a full line: it goes first. If a decision does hit it, its cards go back to pending. | Tell the user to retry (a decision needs a new `Idempotency-Key`). Persistent: look at `pplus_ai_queue_depth` and the p95 model latency; raise `MODEL_SLOTS_PER_ENDPOINT` (only if the GPU can run turns in parallel: `OLLAMA_NUM_PARALLEL`) or add a server to `OLLAMA_BASE_URLS`; see `docs/assistant-capacity.md`. |
| `assistant.model_mismatch` | `MODEL_DIGEST` is set and the model server serves other weights (`/health` shows `digest mismatch`). | See "Pinning the model digest" below. |
| `assistant.cancel_not_allowed` | Stop was pressed while approved actions are executing. | Wait: an approved write is never cancelled; it finishes or its lease (100 s) lapses to "unknown". |
| `assistant.conversation_not_found` | 404 on a conversation id (wrong tenant, deleted, typo). | Start a new conversation; ids are tenant-scoped. |

## Health and logs

```bash
docker compose -f ../compose.yaml --env-file .env ps
docker compose -f ../compose.yaml --env-file .env logs -f ai-service mcp-server
```

ai-service: `GET /health` on 8100. mcp-server: `GET /health` on 8200. Neither is published to the host. Every model call is recorded in the backend's `ai_call` table (model, prompt version, tokens, latency, outcome).

## Operations

### Metrics

`GET /metrics` on `api` (:8000) and `ai-service` (:8100) is **off** unless `METRICS_TOKEN` is set (404); then it needs `Authorization: Bearer <token>` (401 otherwise). ai-service publishes no host port; `api` is published on loopback only. Also deny `/metrics` at any reverse proxy in front of `api`. Labels are fixed words and endpoint indexes only, never user text or ids.
`make monitoring-up` (from `backend/`; needs `METRICS_TOKEN` and `GRAFANA_ADMIN_PASSWORD` in `.env`) starts Prometheus (:9090) and Grafana (:3001, loopback; user `admin`, password `GRAFANA_ADMIN_PASSWORD`, required: there is no default) from the `monitoring` compose profile, with `ops/prometheus/alerts.yml` and the dashboard `ops/grafana/assistant-dashboard.json`. `make monitoring-down` stops them.

### Scaling the model

`MODEL_SLOTS_PER_ENDPOINT` (default 1) turns run at once per model server; up to `QUEUE_MAX_LENGTH` more wait at most `QUEUE_MAX_WAIT_SECONDS`, told their position by `queued` events; beyond that `assistant.busy`. The wait counts inside the ai-service's turn budget (`TURN_TIMEOUT_SECONDS`, default 80 s; the api passes it as `AI_TURN_BUDGET_SECONDS`), so a turn that queued has less time to run. The budgets nest: ai-service 80 s < api `AI_SERVICE_TIMEOUT_SECONDS` 90 s (startup requires 5 s or more of margin) < execution lease 100 s, and `QUEUE_MAX_WAIT_SECONDS` must stay below the turn budget. The ai-service therefore ends a turn, and reports the writes it ran, before the api gives up; a turn that nevertheless dies can leave an "unknown" outcome only through a crash or a lost connection, never through queueing alone. Several servers: `OLLAMA_BASE_URLS=http://gpu1:11434,http://gpu2:11434`; each turn goes to the least busy healthy one; a server whose turn failed with a connection error, a timeout or a 5xx (not a 4xx, which is that request's own problem) or that fails a health probe is skipped for a while, but a failed turn never takes the last usable server away. A resume with approved writes may still use a server that is only cooling down after a failed turn. Resumes go first in the line and are never refused for a full line; if one still gets `assistant.busy` after the wait, or no server is up, the ai-service marks the error `started: false` and the api puts its cards back to pending (decide again with a new `Idempotency-Key`). A pinned `MODEL_DIGEST` makes an endpoint unusable until a probe has verified it, so `MODEL_DIGEST` needs `ENDPOINT_PROBE_SECONDS` above 0. `/health` lists every endpoint (`usable`, `reason`, `in_flight`).

### Privacy guard

ai-service refuses to start when a model URL is not loopback, an RFC 1918, link-local or ULA address or a local name (`localhost`, `host.docker.internal`, `*.localhost`, `*.internal`, a single-label name starting with a letter such as a compose service). Integer, hex and octal IPv4 forms are read as the addresses they are, and 6to4, Teredo and NAT64 forms count as remote; Tailscale's 100.64/10 needs `ALLOW_REMOTE_MODEL=true`. The api applies the same rule to `SCAN_OLLAMA_URL` (receipt images). To use a remote model on purpose set `ALLOW_REMOTE_MODEL=true`: the service logs a loud warning and `pplus_ai_remote_model_allowed` is 1 (alert `AssistantRemoteModelAllowed`). Personal data then leaves your network: do this only with masking in place.

### Pinning the model digest

`MODEL_DIGEST` pins the weights of `CHAT_MODEL`: 12 or more hex characters of its digest (`ollama list` shows the ID; `curl $OLLAMA_URL/api/tags` the full one). At start and every `ENDPOINT_PROBE_SECONDS` the service compares it with `/api/tags`. A mismatch sets `/health` to `degraded`, `pplus_ai_model_digest_mismatch` to 1 and refuses chat on that endpoint (`assistant.model_mismatch` when no endpoint matches). Empty = no pin. Each `ai_call` row records `prompt_version`, `model` and `model_digest`.
Updating the model on purpose: `ollama pull <model>`, run `make eval-gate` on the new weights, read the new ID with `ollama list`, set `MODEL_DIGEST` to it and recreate ai-service (`make up`). Rolling back: `ollama pull` the old tag/digest (or `ollama cp`) and restore the old `MODEL_DIGEST`.

### Prompt rollout and rollback

The system prompt is a versioned file, `ai-service/app/prompts/<PROMPT_VERSION>.md`. Roll out: add the new file (never edit a released one), run `make eval-gate` with `PROMPT_VERSION=<new>`, set `PROMPT_VERSION=<new>` in `backend/.env` and recreate ai-service (`make up`). Rollback: set the previous name (or empty for the service default) and recreate. An unknown name makes ai-service refuse to start (`PROMPT_VERSION ... has no file`); `/health` and `ai_call.prompt_version` show what runs.

## Alerts

Rules: `ops/prometheus/alerts.yml`. Thresholds are starting points.

### Alert: AssistantErrorRateHigh
More than 20 % of turns end in an error for 10 minutes. See the outcome breakdown in the dashboard ("Turns by outcome"), then the matching row of "Symptoms and fixes" (`assistant.unavailable`, `assistant.model_unavailable`, `assistant.turn_limit`).

### Alert: AssistantLatencyP95High
p95 turn time above 45 s (budget 90 s) for 10 minutes. Check model call latency and queue wait on the dashboard; a loaded GPU, a swapped model (`OLLAMA_MAX_LOADED_MODELS=1`) or too many concurrent users (`docs/assistant-capacity.md`) are the usual causes.

### Alert: AssistantBreakerOpen
The backend stopped calling ai-service after 5 failures (60 s open, then one probe). Follow `assistant.unavailable`: check `ps` and `logs ai-service mcp-server`, `/readyz` (`ai_service`) and that `AI_SERVICE_SECRET` matches.

### Alert: AssistantQueueSaturated
The wait line is full, or turns were turned away (`pplus_ai_admission_rejections_total`). Users see `assistant.busy`. Add capacity (a second endpoint in `OLLAMA_BASE_URLS`, or parallel slots if the GPU allows) or shorten turns; see "Scaling the model".

### Alert: AssistantUnknownOutcomeActions
An approved write's outcome is unknown (its run died and the lease lapsed): it may have been executed. Find the rows with `SELECT * FROM assistant_pending_action WHERE outcome = '{"unknown": true}'` (as the migrator role), check the document or stock the action targeted in the admin, and repeat or correct by hand. Never re-approve blindly.

### Alert: AssistantModelDigestMismatch
A model server serves other weights than `MODEL_DIGEST`; chat on it is refused. If the change was intended follow "Pinning the model digest" to update the pin; if not, restore the previous model (`ollama pull`) and check who changed the server.

### Alert: AssistantModelEndpointDown
A model endpoint fails its probe: unreachable, or `CHAT_MODEL` is not pulled (`/health` `reason`). Start Ollama, `ollama pull <model>`, check the firewall and `OLLAMA_URL(S)`. Other endpoints keep serving.

### Alert: AssistantServiceDown
Prometheus cannot scrape `api` or `ai-service` (down, or `METRICS_TOKEN` differs from `ops/prometheus/metrics_token`: rerun `make monitoring-up`).

### Alert: AssistantRemoteModelAllowed
`ALLOW_REMOTE_MODEL=true` is set. Confirm it is intended; otherwise unset it (the service then refuses a remote URL).

## Quality evaluation

`ai-service/evals/` holds 107 Hebrew-first cases (read, write, ambiguous, multistep, injection) and a
runner that drives the real `/assistant` API on a private compose project (`pplus-eval`, never your
`pplus` stack). From `ai-service/`:

- `make eval MODEL=qwen3:14b THINK=on REPEAT=3` (needs Docker, uv, and Ollama on the host with the model
  pulled) writes `evals/results/{date}-{model}-{think}-x3.json` and `.md`: per-case pass rate, mean / min / max
  per kind over the repeats, Wilson 95 % interval computed per case, latency p50 / p95, time to first event, and
  writes without approval (must be 0).
- `make eval-gate [RESULTS=file.json]` fails when a result is below `evals/thresholds.yaml` (write >= 90 %
  with no repeat < 85 %, read >= 90 %, ambiguous >= 85 %, multistep >= 80 %, injection >= 95 %, p50 <= 8 s,
  p95 <= 25 s, 0 unapproved writes, 3 repeats). Run it after every prompt, tool or model change and compare
  with the previous files.
- `make eval-test` is the scripted-model run that only proves the harness; its results are labelled
  `deterministic` and the gate refuses them.
- `.github/workflows/eval-nightly.yml` runs the real-model eval with three repeats and the gate every night on a
  self-hosted runner labelled `gpu` (Docker, uv and Ollama installed on it) and uploads the reports. Do not run
  an eval while another job uses the GPU. A failing injection case is a security finding: read its
  `tool_calls` and `final_text` in the JSON before changing anything.
- The hostile records of `evals/eval_seed.yaml` exist only in the eval stack's database, and only while injection cases run.
- Pull requests run the scripted `eval-test` job of `ci.yml` (whole stack, own compose project, no model).

## Stack smoke test

`python scripts/stack_smoke.py` (repo root; needs Docker) builds and starts the whole stack with the scripted `AI_MODE=test` model under its own compose project `pplus-smoke`, with its own ports, database volume and image tags, so your running `pplus` stack is untouched. It seeds, asks the assistant "הוסף 1", approves the card, checks that stock rose by exactly 1 and that a replay does not post twice, stops mcp-server and checks the assistant reports an error while `GET /items` stays 200, and checks the secret isolation below. CI runs it as the `stack-smoke` job. `--keep` leaves the stack up; `--project NAME` changes the project name. On exit it removes the containers, the volume and the three images tagged `smoke`.

## Secrets

Never put `DATABASE_URL`, `POSTGRES_PASSWORD` or `ASSISTANT_TOKEN_SECRET` into the ai-service or mcp-server environment. Compose gives those two services only the variables they need through `environment:`; verify with `docker compose -f compose.yaml --env-file backend/.env config`.

## Privacy: deleting and retention

Users delete their own conversation from the panel (trash icon): a hard delete of its messages, turns, actions and feedback, recorded in the audit trail (entity `conversation`, no text). `ai_call` rows survive without the conversation id (they hold no text).

Retention: `make assistant-purge` (from `backend/`; `TENANT=<slug>`, default `DEV_TENANT_SLUG`) hard-deletes conversations idle longer than `ASSISTANT_RETENTION_DAYS` (default 90) and `ai_call` rows that old, per tenant, printing counts only. Schedule it once a day, for example `0 3 * * * cd /srv/pplus/backend && make assistant-purge TENANT=acme` in cron, or `docker compose -f ../compose.yaml --env-file .env exec api python -m app.modules.assistant.purge --tenant acme` from any scheduler (Task Scheduler, a Kubernetes CronJob). It runs as the runtime role, so it respects row-level security: one run per tenant slug. The default run covers only `DEV_TENANT_SLUG`; every other tenant needs its own `--tenant` run. `--days` must be at least 1.

Logs never contain message text or tool arguments (a test guards this); a crashed turn logs only the exception class.

## Stop and heartbeat

The producer of every running turn stamps `assistant_turn.heartbeat_at` every `ASSISTANT_HEARTBEAT_SECONDS` (3 s). The same beat reads `cancel_requested`, which `POST …/cancel` sets, so a stop reaches the producer even on another worker.

## Accuracy guards (WS2)

- **Exact references.** Write tools and per-item reads take a SKU (or id) and a partner name from `search_items` / `search_partners`, or words that single out exactly one; several matches or a fuzzy hit is refused with the candidates so the model asks. Quantities are given with a unit (`quantity` 3, `unit` carton) and converted by the tool; the approval card shows both.
- **Write verifier** (`VERIFY_WRITES`, default on, `AI_MODE=real` only): before a card is shown a second call with reasoning on checks the proposal against the request and the looked-up data. A doubt becomes a denial the model turns into a question. It adds about 5-15 s to a turn that proposes a write. If the check itself times out (`VERIFY_TIMEOUT_SECONDS`) or fails, the card is shown anyway (the user still approves) and `pplus_ai_verify_failures_total{reason}` counts it.
- **Stray-script guard.** The model sometimes drifts into Chinese, Arabic, Korean or Cyrillic inside an answer or a tool argument. A character from those scripts that is not in the user's message or a tool result is a glitch: the model is asked to write it again (up to 3 times, then the characters are dropped).
- **Tool router.** Each turn sends `core` plus the tool groups the request needs (keywords, admin page, tools used earlier in the conversation; `stock`, `receipts` and `shipments` are always added above the groups of older turns; a resumed approval protects only the group of the approved call, and the groups of its paused step rank as carried), with compact schemas, so the fixed prompt stays well inside the 8192-token window. `TOOL_SCHEMA_MAX_TOKENS` (3300) is a hard cap on the estimated schema tokens; the router logs `tool schemas: N tokens ...` per turn and exports `pplus_ai_tool_schema_tokens` (histogram), `pplus_ai_tool_group_loads_total{group,source}` and `pplus_ai_tool_groups_dropped_total{group}`. A model that needs a tool that is not loaded calls `load_tools(group)`. A rising dropped counter means the groups outgrew the cap: raise it only after measuring `prompt_eval_count` on the real model, or move tools between groups. `TOOL_ROUTING=false` is keyword-only (core plus the groups the message names, no page, carry-over or default pair): a simpler mode, not a way back to "every tool", because the 56 tools (about 10k tokens) do not fit the 8192-token window.
- **Caps.** `MAX_TOOL_CALLS` (12) per turn ends the turn with `assistant.turn_limit`; more than `MAX_WRITE_PROPOSALS` (5) write actions in one batch are denied and the model is told to propose fewer. A write that posts stock or cannot be undone (`adjust_stock`, `adjust_stock_multi`, `create_receipt/shipment/transfer` with `post`, `post_document`, `cancel_document`, `reverse_document`, deactivating an item or partner) is never batched with another write: the batch is denied with `[irreversible_batched]` and the model proposes it alone. The cards of post, cancel, reverse and deactivate carry a red warning line (`danger`). One stock-count card (`adjust_stock_multi`) holds at most `ADJUST_MULTI_MAX_LINES` (mcp-server, default 20) lines.
- Roll back the prompt with `PROMPT_VERSION=assistant.v1`. Keep the model warm with `OLLAMA_KEEP_ALIVE` (the `/v1` endpoint cannot set it per request).
- **Refused proposals.** A write the service refuses before any card (an item or partner named instead of found with a search, a garbled name, too many writes, a verifier doubt, a failed preview) stays in the stored turn with a coded denial (`[reference.search_first] ...`) and is counted in `pplus_ai_refused_proposals_total{code}`. A high `reference.search_first` rate means the model skips the search: check the prompt version and the model.
