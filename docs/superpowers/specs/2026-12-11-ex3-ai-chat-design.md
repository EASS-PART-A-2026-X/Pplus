# EX3 — AI chat assistant ("עוזר") — design

Date: 2026-12-11 · Status: approved 2026-12-11; amended 2026-12-12 after plan review · Deadline: EX3, Mon 11 Jan 2027

Decisions are marked *(user)* when the owner made them and *(Claude's call)* when they were proposed and not overruled.

## 1. Intent

The owner talks to Pplus instead of tapping through screens: in the admin app, on desktop and on the phone, at any moment, for simple things ("כמה שקיות 50×60 יש?") and multi-step ones ("מה מתחת למינימום? תכין קבלה מהספק הרגיל לכל אחד"). The assistant can do anything the app supports — answer questions, add and edit products, change stock, create and post documents — running on a **local model** (Ollama on the owner's PC, RTX 5070 12 GB / 32 GB RAM).

It is the EX3 AI feature and **replaces** the planned `DeliveryNoteExtractor` ai-service agent (FR-AI-02/03/04/05, IF-AI-01's `POST /v1/extract/delivery-note`, QA-AI-04) *(user)*. The photo-receipt scan that already exists (`POST /api/v1/receipts/scan`, backend → Ollama vision model) stays as it is.

## 2. Goals, non-goals, anti-goals

**Goals**
- One chat panel reachable from every screen of `apps/admin`, desktop and phone.
- Read anything the API exposes; perform any supported change after the user approves it.
- Hebrew first, English when the user writes English.
- Meets the course's EX3 AI bar: a separate AI application service using Pydantic AI, an evaluation dataset with recorded results, failure tests, no network/paid calls in tests.
- The rest of the app keeps working when the AI service, MCP server or Ollama is down.

**Non-goals (v1)**
- Photos/voice in the chat (the scan screen covers photos).
- Deleting records through the chat. Low value, high blast radius *(Claude's call)*.
- Tenant settings, capabilities, rules, `/admin/*`, warehouse layout editing.
- Purchase orders, forecasting — the backend has neither; the chat works with what exists (items, stock, receipts, shipments, adjustments, transfers, partners).
- The public site (`apps/web`).
- Cloud models; using the MCP server from Claude Desktop or any client outside Compose *(Claude's call: it would need tokens issued outside a chat turn and would skip the approval card)*.

**Anti-goals (failure even if it "works")**
- Any change to data without the user tapping אשר on a card that describes it.
- The chat bypassing the API, or holding more authority than the user — or than the chat's allowed scope (§5.1).
- A double-created or double-posted document because a request was retried or a button was tapped twice.
- A chat that invents numbers. Every quantity it states comes from a tool result in the same turn.

## 3. Constraints

- Stack per `CLAUDE.md`; the two new services use the same Python toolchain (uv, ruff, mypy --strict, pytest) and Decimal for quantities.
- Every mutation goes through existing endpoints → services → `ledger.service.post_document` inside a UoW; `Idempotency-Key` (UUID, `api/deps.py::_parse_key`) on every mutating call; RFC 9457 errors with Appendix C codes.
- `AUTH_MODE` is still `dev`. The design works in dev mode now and in session mode later.
- 12 GB VRAM shared with the scan's vision model (`qwen2.5vl:7b`). Ollama runs on the host; containers reach it at `host.docker.internal:11434`.

## 4. Approaches considered

| # | Approach | Trade-off | Decision |
| --- | --- | --- | --- |
| A | **FastMCP server wrapping the backend REST API; Pydantic AI agent in `ai-service` uses it as a toolset** | One more service; relaxes "AI service never calls back"; standard and reusable later | **Picked** *(user)* |
| B | Tools written directly inside `ai-service`, calling the backend | One service fewer; nothing reusable | Dropped |
| C | Backend executes every tool; ai-service only returns tool-call requests | Keeps the original rule; much more backend plumbing | Dropped |

Within A *(user)*: hand-written task-shaped tools (not `FastMCP.from_openapi`), the user's identity forwarded (never an admin key), approval required for every change.

## 5. Architecture

```
apps/admin ──HTTP/SSE──▶ backend /api/v1/assistant/*   (conversations, pending actions, delegation token)
                            │  HTTP + SSE (shared secret)
                            ▼
                        ai-service /v1/chat, /v1/chat/resume   (stateless; Pydantic AI Agent + Ollama)
                            │  MCP streamable HTTP (token + execution-context headers)
                            ▼
                        mcp-server (FastMCP)   — agent tools  +  internal preview endpoint
                            │  HTTP as the user (delegation token)
                            ▼
                        backend REST API (unchanged rules)
```

Compose gains `ai-service` and `mcp-server`, both internal-only. mcp-server runs stateless (no MCP sessions shared across requests), and ai-service builds its MCP toolset per run, so no user's token or context can reach another user's tool call. Backend readiness reports but does not fail on them.

### 5.1 Identity: the scoped delegation token

- The backend mints a token per ai-service call: HMAC-signed (`ASSISTANT_TOKEN_SECRET`), carrying `user_id`, `tenant_id`, `role`, `conversation_id`, `exp` = now + **3 min** (a turn caps at 90 s; every resume mints a fresh one).
- ai-service passes it to mcp-server, which sends it to the backend as `Authorization: Bearer <token>`.
- `get_principal()` is restructured to check for a delegation token **first**, before the dev/session branch (today session mode returns 501 before any check). A valid token yields a `Principal` with `via="assistant"` and `conversation_id`.
- **Scope**: a dependency rejects requests with `via="assistant"` (403 `assistant.scope_denied`) to `/assistant/*` (no recursion), `/admin/*`, `/tenant/*` mutations, and every `DELETE`. An allow-list of (method, route) is the implementation *(Claude's call)*.
- Audit rows written through the chat record `via=assistant` and the conversation id in two new nullable `audit_log` columns. The `diff` stays pure, because the admin's History tab renders every `diff` key as a changed field.
- An empty token secret can neither mint nor verify tokens.

### 5.2 Conversation state

- Backend tables (RLS ENABLE+FORCE, UUIDv7, timestamps): `assistant_conversation` (id, tenant_id, user_id, title), `assistant_message` (conversation_id, seq, content JSONB = Pydantic AI `ModelMessage` via `ModelMessagesTypeAdapter`), `assistant_pending_action` (§5.3).
- Each turn the backend sends ai-service the stored history, the new user message and **page context** (current route + id of the item/document on screen).
- **Trimming happens only on user-turn boundaries** — never between a `ToolCallPart` and its `ToolReturnPart` — or the model API rejects the history.
- **A new message while cards are open**: in the same transaction that marks the open actions `superseded`, the backend **stores** a synthetic tool return ("superseded by a new message") for each, then sends the new message. The input is never locked *(Claude's call)*.
- **History invariant**: stored history is always valid model input. Every tool call is answered before the next user prompt, and no two user prompts are consecutive (a turn that fails before any reply stores a short "couldn't answer" assistant message). Messages from a decision batch are stored under the **same logical turn** as the tool calls they resolve, so trimming by turn never splits a call from its return.
- **One request at a time per conversation**: the conversation row is locked when a turn or decision batch starts; a second concurrent request (another tab) gets 409 `assistant.turn_in_progress`. A `running` turn older than timeout + 30 s is treated as crashed: marked failed and sealed.
- The daily cap counts **user messages only**; approving cards never counts.

### 5.3 The approval loop

1. The model calls a write tool → the agent run stops with `DeferredToolRequests` (every non-read-only MCP tool is wrapped to require approval).
2. ai-service calls mcp-server's **internal preview endpoint** for each request. If any preview in the batch fails, the whole batch is denied and the model explains (at most one such retry per turn). Previews are **not** registered as agent tools: the model sees only the ~20 agent tools *(Claude's call)*. A preview returns a deterministic Hebrew + English description (item names, current and resulting balance, document numbers) and the **bound versions** of every versioned entity the action touches (documents, and items for `update_item`). It never contains model-written text. If a preview fails, the action is not offered.
3. ai-service returns messages + requests + previews; the backend stores one `assistant_pending_action` row each (conversation_id, tool_call_id, tool, args, preview, bound_versions, expires_at = created + 10 min, status `pending`).
4. The admin shows a card per action, each with אשר / בטל, plus "אשר הכול" / "בטל הכול" when there are several. **Decisions are sent as one batch per turn**: with one card, the tap sends it; with several, the user sets a choice per card (changeable) and sends them with "שלח החלטות". `POST /actions` with a partial batch → 422 `assistant.batch_incomplete`, because `DeferredToolResults` needs a decision for every pending call *(Claude's call)*.
5. `POST /assistant/conversations/{id}/actions` → the backend, in one short transaction with `SELECT … FOR UPDATE`, moves every row of the batch — **approved and denied alike**, storing each row's decision — to `executing` with a **lease** `executing_until = now + 100 s`; rows become `completed` / `failed` / `denied` only when the resume finishes, so a retry after a timeout always finds the whole batch. Allowed from `pending`, or from `executing` whose lease has passed (a timed-out or crashed resume), while `now < expires_at`. A row still under lease, or `completed`/`failed`/`denied` → 409 `assistant.action_not_pending`; past `expires_at` → 409 `assistant.action_expired`. A real double tap still gets 409; a retry after a timeout replays *(Claude's call: the lease also covers a backend crash, which a `timed_out` transition would not)*.
6. The backend calls `/v1/chat/resume` with the history, the decisions, and for each approved action its **execution context**: `tool_call_id`, `conversation_id`, `bound_versions`.
7. ai-service resumes with `DeferredToolResults`. For each approved tool it sends the execution context to mcp-server as MCP request headers (`X-Assistant-Conversation-Id`, `X-Assistant-Tool-Call-Id`, `X-Assistant-Bound-Versions`) — so the model never supplies a version and never sees these values. **The headers are set per tool call**, through Pydantic AI's `process_tool_call` hook and a `contextvars` value read by the MCP client's per-request header hook — never by mutating shared client state, because "אשר הכול" can run several tools concurrently against one MCP client.
8. mcp-server derives each backend call's key as `uuid5(ASSISTANT_NS, f"{conversation_id}:{tool_call_id}:{step}")` and sends bound versions where the endpoint takes one. A changed entity returns the backend's `409 version.conflict`; the model tells the user.
9. The backend marks rows `completed` / `failed` with the outcome.

**Retries**: the backend retries `/v1/chat/resume` **only on connect errors**, never on read timeouts — writes may already be in flight. A resume that times out leaves rows `executing` until the lease passes; the user can then re-approve, and the replay is safe because every backend write uses the same `uuid5` idempotency keys.

### 5.4 Tools (mcp-server)

Task-shaped, Hebrew descriptions, Pydantic-typed args, Decimal quantities as strings, compact JSON results. Exact signatures are the builder's to refine.

**Read (run immediately)**
`search_items(query)`, `get_item(item_id)`, `get_stock(item_id)`, `explain_stock(item_id)`, `list_low_stock()`, `list_moves(item_id?, since?)`, `search_documents(type?, status?, partner?, since?)`, `get_document(document_id)`, `search_partners(kind, query)` / `get_partner(kind, id)` (→ `/customers`, `/suppliers`), `list_locations()`, `list_units()` (→ `/uoms`, `/items/{id}/units`), `list_adjustment_reasons()`, `today_summary()`.

**Write (approval required)**
`create_item`, `update_item(item_id, fields)` (version-bound), `publish_item` / `unpublish_item`, `adjust_stock(item_id, delta, reason_code, note?)`, `create_receipt(supplier_id, lines, post)`, `create_shipment(customer_id, lines, post)`, `create_transfer(from, to, lines, post)`, `approve_document(id)`, `post_document(id)`, `cancel_document(id)` (version-bound), `reverse_document(id)` (no version — the endpoint takes none), `create_customer(…)`, `create_supplier(…)`, `add_partner_note(…)`. Read tools also include `list_categories()` (needed for `create_item`). Tool arguments map onto the real API shapes (`q`, `occurred_from`, `ItemIn`'s required fields, per-line transfer locations, `contacts`, `NoteIn.body`); mcp-server's tests validate every request against the backend's OpenAPI snapshot.

**Rules**
- `adjust_stock` has no location: adjustments always land on the default internal location (`documents/planner.py`). The data model is not changed *(Claude's call)*.
- `/adjustments`, `/receipts`, `/shipments`, `/transfers` create drafts; `post: true` adds `POST /documents/{id}/post`.
- **Tenants with `require_approval_before_post`**: the card's אשר counts as the document approval. The card reads "אישור ורישום" and the tool calls `/approve` then `/post` *(user)*.
- **Partial failure of a composite tool** (draft created, post fails — e.g. 422 `stock.negative`): the draft is **left in place** and the tool returns its number and the error, so the assistant can say "נוצרה טיוטה מס׳ X אך לא נרשמה: …" *(Claude's call, matches the app's draft model)*.

### 5.5 ai-service

- FastAPI: `POST /v1/chat` and `POST /v1/chat/resume`, both answering as **SSE** with progress events — `tool_start {tool, label_he}`, `tool_end {tool, ok}`, `approval_required {actions}`, `done {messages, usage}`, `error {code}`. No token streaming in v1 (superseded by hardening WS0: `text_delta` and `queued {position}` events, see docs/specs/backlog.md "Hardening WS0"; the wait for a model slot counts inside the ai-service turn budget, see "Hardening WS4") *(Claude's call)*. `GET /health`. Shared-secret header (`AI_SERVICE_SECRET`). The `done` event carries `agent`, `prompt_version`, `model`, `usage`, `latency_ms` (IF-AI-03).
- One `pydantic_ai.Agent`, system prompt as a versioned file: Hebrew-first, answer in the user's language, never state a number not returned by a tool this turn, ask when a match is ambiguous, prefer one write per request unless asked for several.
- Limits: ≤ 8 tool calls per turn, 90 s turn timeout.
- Model: `OLLAMA_CHAT_MODEL`, default `qwen3:8b`; `qwen3:14b` evaluated as the alternative. **Thinking mode** (`OLLAMA_CHAT_THINK`, default off) is an eval dimension — Qwen3's reasoning traces can blow the 90 s budget across several tool calls.
- Refuses to start with a non-local provider configured (see §7, masking). `AI_MODE=test` swaps to `FunctionModel`/`TestModel`.
- Prompt-injection stance: tool results are data; the approval gate plus the token scope are the real controls.

### 5.6 Backend changes

- New module `assistant` (router → service → repo): `POST/GET /assistant/conversations`, `GET /assistant/conversations/{id}`, `POST /assistant/conversations/{id}/messages` (SSE), `POST /assistant/conversations/{id}/actions` (SSE). `POST /assistant/conversations` uses the normal `IdempotencyDep`.
- **The two SSE routes don't use `UowDep` or `IdempotencyDep`.** `UowDep` commits before the stream runs, a 90 s stream must not hold a Postgres transaction, and `IdempotencyDep` requires `idem.respond(...)` with a JSON model, otherwise it raises `idempotency_not_responded` and the key stays in flight. They still require `Idempotency-Key` (the CLAUDE.md rule), with custom handling:
  - `/messages`: the key is stored as `assistant_message.client_key` with a unique constraint per conversation. A repeated key with the turn finished replays the stored final event as a single SSE event; with the turn still running → 409 `assistant.turn_in_progress`.
  - `/actions`: the pending-action state machine (§5.3) is the guard; the key is recorded on the batch for audit, and a repeated key returns the stored outcome.
  - Each route uses short explicit `UnitOfWork` blocks: pre-stream write (user message / lease) → stream with no DB session held → post-stream write on `done` / `approval_required` / `error`.
  - Logged in `backlog.md` as a documented deviation from the standard idempotency dependency.
- The backend relays ai-service's progress events to the admin. Consuming ai-service and persisting the outcome run in a **background producer** decoupled from the browser connection, feeding an in-memory stream that the SSE response reads; a closed tab doesn't lose the turn's result.
- SSE responses bypass gzip (the existing `GZipMiddleware` would buffer small events).
- The user's prompt is held on the turn row and written to history once, together with the model's messages (or with a short "couldn't answer" reply on failure).
- `/readyz` gains `checks: {ai_service: ok|down}` with a 1.5 s probe; it never fails readiness.
- `ai-service` and `mcp-server` get only the env vars they need; neither sees the database credentials or the token secret.
- The action and message responses carry **`invalidates`** tags (`["items", "documents", "stock", …]`) from mcp-server's tool metadata, so the admin invalidates queries without a hardcoded tool → query-key map.
- `ai_client`: typed httpx client, 90 s timeout, connect-error-only retry for resume (one retry for chat), circuit breaker (5 failures → open 60 s). Contract test diffs schemas against ai-service's OpenAPI.
- Delegation token + scope dependency (§5.1).
- `ai_call` row per turn **including failures** — timeouts, 5xx, circuit-open — with outcome and whatever metadata exists (FR-AI-07).
- New error codes (Appendix C + `messages.py`, he/en): `assistant.unavailable` (503), `assistant.model_unavailable` (503), `assistant.action_expired` (409), `assistant.action_not_pending` (409), `assistant.batch_incomplete` (422), `assistant.turn_in_progress` (409), `assistant.scope_denied` (403), `assistant.turn_limit` (422), `assistant.daily_limit` (429), `assistant.conversation_not_found` (404).
- New env vars in `.env.example` + README: `ASSISTANT_TOKEN_SECRET`, `AI_SERVICE_URL`, `AI_SERVICE_SECRET`, `ASSISTANT_MAX_TURNS_PER_DAY`.
- Register `app.modules.assistant.models` in `app.modules.registry` and in the import-linter independence contract in `pyproject.toml` (phase 1).
- `backlog.md`: FR-AI-02/03/04/05, IF-AI-01 (extract), QA-AI-04 replaced by this; FR-AI-08 replaced by a turn cap; FR-AI-09 deferred to cloud models; `03-backend.md`'s "AI service never calls the backend" relaxed to "only through mcp-server, as the user, within the assistant scope".

### 5.7 Admin UI

- **Desktop**: drawer anchored to `inset-inline-end`, opened from a header button and Alt+J (Ctrl+J is the browser's Downloads), stays open while navigating.
- **Phone**: full-screen sheet from a floating button above the tab bar (must not cover the last row's actions).
- Live step list from the progress events ("מחפש פריט…", "בודק מלאי…"), then the answer; action cards (§5.3); conversation list (recent 20); new conversation.
- States: loading, empty (3 example prompts using real capabilities), AI unavailable banner, model loading (first call after idle can take ~10–20 s), action expired / superseded, error.
- After an executed action, invalidate the queries named in `invalidates`.
- RTL; numbers through the existing `numbers`/`bidi` components.

## 6. Failure behaviour

| Down / failing | Result |
| --- | --- |
| Ollama | `assistant.model_unavailable`; banner; everything else works |
| ai-service | circuit breaker → `assistant.unavailable`; everything else works |
| mcp-server | the run ends cleanly; the chat says tools are unavailable; nothing written |
| A tool's backend call fails | the problem+json `code` and Hebrew message go back to the model, which explains it |
| Resume read-timeout or backend crash mid-resume | rows stay `executing` until the 100 s lease passes; re-approving then replays idempotently |

Failure tests stop each of the three services and assert CRUD/posting still work and the chat degrades as above.

**Ollama operations** (README/runbook): the vision model and a 14B chat model cannot both stay resident in 12 GB. Document `OLLAMA_MAX_LOADED_MODELS=1` (swap rather than CPU-offload), and the eval measures latency right after a scan to size the default model.

## 7. Privacy, logging, testing, evaluation

- **Masking (FR-AI-09)**: not applied while the model is local, because the data never leaves the machine. ai-service refuses non-local providers, so masking must be built before any cloud model can be used *(user)*.
- **Budget (FR-AI-08, priority S)**: replaced by a per-user daily turn cap (`ASSISTANT_MAX_TURNS_PER_DAY`, default 500) *(Claude's call)*.
- **mcp-server**: tools and previews tested against the real backend ASGI app + Postgres, token included; idempotent replay; version conflict; partial composite failure.
- **ai-service**: `FunctionModel` scripts the tool sequences; tests cover approval stop/resume, preview tools hidden from the agent, execution-context headers (including two concurrent approved tools each getting their own tool-call id and versions), turn limit, timeout, SSE events.
- **backend**: assistant integration tests with a stub ai-service; token (expired, wrong tenant, tampered) and scope (`/admin`, `DELETE`, `/assistant` refused); concurrent approval (one wins, one 409); re-approval after lease expiry replays without double-posting; partial batch → 422; SSE route key replay and turn-in-progress; no DB session held during the stream; superseded actions on a new message; trimming never splits a tool call/return pair; failed `ai_call` rows.
- **admin**: Vitest for the panel, step list and cards; one Playwright flow against stubbed SSE.
- **Eval** (`ai-service/evals/`, ≥ 30 cases, mostly Hebrew): runs against the whole real stack (`make up` + seed + mcp-server + Ollama) via `make eval` *(Claude's call)*. Cases: reads (facts in the answer), writes (correct tool + args), ambiguous matches (clarifying question), multi-step. Dimensions: model (8b / 14b) × thinking (off / on). The results file records date, model, think mode, prompt version, per-case pass/fail and latency, labelled real vs deterministic (QA-AI-01/02). Targets: ≥ 90 % correct tool + args on write cases; p50 turn ≤ 20 s; 0 writes without approval (structural, also asserted in tests).

## 8. Delivery

Branch `feat/ex3-ai-assistant`, phases (each with Done-when, `make check` green):
1. `assistant` module skeleton, tables, registry + import-linter, delegation token + scope, error codes, env vars.
2. mcp-server read tools, tested against the backend.
3. Write tools, internal previews, execution-context headers, idempotency, partial-failure handling.
4. ai-service agent, SSE events, approval stop/resume; backend `ai_client`, pending-action state machine, superseded handling, `ai_call` logging.
5. Admin chat panel (desktop + phone).
6. Compose, CI, failure tests, eval run with results, README/runbook (Ollama settings).

## 9. Left to the builder

Exact tool signatures and result shapes; audit storage of `via=assistant`; history-trimming budget; the shortcut key; the panel's visual design within the design system; the scope allow-list's exact route list.
