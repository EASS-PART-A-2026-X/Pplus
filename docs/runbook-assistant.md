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

Turn timeout 90 s; at most 8 tool calls per turn; pending actions expire after 600 s; the delegation token lives 180 s; execution lease 100 s; circuit breaker opens after 5 consecutive failures for 60 s; 500 turns per user per day (`ASSISTANT_MAX_TURNS_PER_DAY`); the last 12 turns are sent as history (`ASSISTANT_HISTORY_TURNS`).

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
| `assistant.turn_in_progress` | A second message was sent while the previous turn is still running. | Wait for the turn to finish (90 s budget); then resend. A turn whose producer died is failed and sealed by the next message after a stale window of about 120 s (the 90 s budget plus 30 s). |
| `assistant.turn_limit` | The model needed more than `MAX_TOOL_CALLS` (12) tool calls for one answer, or the turn used up its 90 s budget. | Ask a narrower question. If it loops, check the model (a larger model) and the `ai_call` rows. |
| `assistant.daily_limit` | 429: the user used their daily turns. | Wait for the next UTC day or raise `ASSISTANT_MAX_TURNS_PER_DAY` and restart `api`. |
| `assistant.conversation_not_found` | 404 on a conversation id (wrong tenant, deleted, typo). | Start a new conversation; ids are tenant-scoped. |

## Health and logs

```bash
docker compose -f ../compose.yaml --env-file .env ps
docker compose -f ../compose.yaml --env-file .env logs -f ai-service mcp-server
```

ai-service: `GET /health` on 8100. mcp-server: `GET /health` on 8200. Neither is published to the host. Every model call is recorded in the backend's `ai_call` table (model, prompt version, tokens, latency, outcome).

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

## Accuracy guards (WS2)

- **Exact references.** Write tools and per-item reads take an exact SKU (or id) and an exact partner name from `search_items` / `search_partners`; a name or a fuzzy match is refused with the closest candidates, so the model must search first and ask when several match. Quantities are given with a unit (`quantity` 3, `unit` carton) and converted by the tool; the approval card shows both.
- **Write verifier** (`VERIFY_WRITES`, default on, `AI_MODE=real` only): before a card is shown a second call with reasoning on checks the proposal against the request and the looked-up data. A doubt becomes a denial the model turns into a question. It adds about 5-15 s to a turn that proposes a write. If the check itself fails, the card is shown anyway (the user still approves).
- **Stray-script guard.** The model sometimes drifts into Chinese, Arabic, Korean or Cyrillic inside an answer or a tool argument. A character from those scripts that is not in the user's message or a tool result is a glitch: the model is asked to write it again (up to 3 times, then the characters are dropped).
- **Caps.** `MAX_TOOL_CALLS` (12) per turn ends the turn with `assistant.turn_limit`; more than `MAX_WRITE_PROPOSALS` (5) write actions in one batch are denied and the model is told to propose fewer.
- Roll back the prompt with `PROMPT_VERSION=assistant.v1`. Keep the model warm with `OLLAMA_KEEP_ALIVE` (the `/v1` endpoint cannot set it per request).
