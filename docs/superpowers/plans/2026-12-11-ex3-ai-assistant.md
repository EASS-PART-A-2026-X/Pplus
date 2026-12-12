# EX3 AI Assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A chat panel in `apps/admin` (desktop + phone) backed by a local model that answers questions about Pplus data and performs any supported change after the user approves a card.

**Architecture:** `backend` owns conversations, pending actions and a scoped delegation token; it streams turns to a stateless `ai-service` (Pydantic AI agent on Ollama), whose tools come from an internal `mcp-server` (FastMCP) that calls the backend REST API as the user. Write tools require approval; previews and execution context travel out of band so the model never sees versions or idempotency keys.

**Tech Stack:** Python 3.12 · uv · FastAPI · Pydantic v2 · SQLAlchemy 2 async · Alembic · structlog · pytest · ruff · mypy --strict · `pydantic-ai-slim[openai,mcp]` · `fastmcp` 2.x · `httpx` · `sse-starlette` · React 19 + TanStack Query + openapi-fetch · Vitest · Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-ex3-ai-chat-design.md` (section refs below are `§n`). Also binding: `CLAUDE.md`, `docs/specs/ex1-backend-spec.md`.

## Global Constraints

- `make check` green before every commit, in `backend/`, `ai-service/`, `mcp-server/` (each has its own `make check`: ruff, ruff format, mypy --strict, pytest + coverage ≥ 85 %).
- Decimal for every quantity; quantities cross JSON as strings. No `float` in `app/` or the new services' source.
- UTC-aware datetimes via `app.platform.clock.utcnow()` in backend.
- Routers → services → repos; the `assistant` module never imports another module's `models.py`.
- New tenant tables: `tenant_id`, UUIDv7 `id`, `created_at`/`updated_at`, RLS `ENABLE` + `FORCE` with the `_CURRENT_TENANT` policy used by `alembic/versions/0011_*`. Migration hand-written and reversible.
- Every new error code: `app/platform/messages.py` (he, en) + spec Appendix C + a test in `tests/integration/test_appendix_c.py`, same commit.
- Every new env var: `.env.example` + README configuration table, same commit (the README/env test in `tests/` enforces it for backend).
- Tests: no network, no Ollama, no paid APIs. ai-service uses `FunctionModel`/`TestModel`; mcp-server uses `httpx.MockTransport`; backend uses a stub ai-service.
- Values: token TTL **180 s**; pending action TTL **600 s**; execution lease **100 s**; turn timeout **90 s**; ≤ **8** tool calls per turn; circuit breaker **5 failures → open 60 s**; `ASSISTANT_MAX_TURNS_PER_DAY` default **500**; history kept: last **12** turns (`ASSISTANT_HISTORY_TURNS`).
- New lock files are resolved off the private network: `UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple` (see `backend/Makefile` `lock`).
- Conventional commits on `feat/ex3-ai-assistant`.

## Review Focus

1. **Hebrew item names with quotes/geresh and RTL marks** (`שקית 50×60 ״כבדה״`) in tool args and previews — must round-trip unchanged and match `search_items`. Test in Task 6.
2. **Model calls a write tool with a non-existent id or a Decimal string like `"1,000"`/`"-0"`** — the preview fails, no card is offered, and the model gets a tool error to explain. Test in Task 8.
3. **User closes the panel / loses network mid-stream** — the backend must still persist the turn's outcome (post-stream block runs on client disconnect) so reopening shows the result, not a hung turn. Test in Task 13.
4. **Open cards older than the action TTL (600 s), then the user approves** — `assistant.action_expired`, not a 500 and not a write. (The 180 s token never expires a card: `start_decisions` mints a fresh token.) Test in Task 14.
5. **Ollama cold start (model loading, 10–20 s) on the first turn** — must not trip the circuit breaker or the 90 s timeout as a failure; the UI shows "model loading". Test in Task 12 (slow stub, one call, breaker stays closed).

**History invariant (pinned by tests in Tasks 13–14):** the stored history of a conversation is always valid model input — every `ToolCallPart` has a matching `ToolReturnPart` before the next user prompt, and the message list never holds two consecutive user prompts. Every failure path (timeout, Ollama down, breaker open, crash) must leave it valid.

---

## File structure

```
backend/
  app/modules/assistant/
    token.py        delegation token mint/verify (pure)
    scope.py        allow-list + require_assistant_scope dependency
    models.py       Conversation, Message, PendingAction, AiCall
    schemas.py      API in/out models, SSE event models
    repo.py         data access
    history.py      trim_to_turns (pure)
    actions.py      pending-action state machine (pure transitions + repo calls)
    service.py      AssistantService: start turn, finish turn, decide batch
  app/ai_client/
    schemas.py      mirror of ai-service OpenAPI models
    client.py       AiServiceClient: SSE streaming, retries, circuit breaker
    breaker.py      CircuitBreaker (pure, clock-injected)
  app/api/v1/assistant.py   router (4 JSON routes + 2 SSE routes)
  alembic/versions/0012_assistant.py
ai-service/
  pyproject.toml, Makefile, Dockerfile, .env.example, README.md, openapi.snapshot.json
  app/settings.py, app/main.py, app/schemas.py, app/auth.py
  app/agent.py           build_agent(settings, mcp) -> Agent
  app/context.py         ExecutionContext contextvar + httpx request hook
  app/runner.py          run_turn / resume_turn -> AsyncIterator[Event]
  app/prompts/assistant.v1.md
  evals/cases.yaml, evals/run.py, evals/results/
  tests/
mcp-server/
  pyproject.toml, Makefile, Dockerfile, .env.example, README.md
  app/settings.py, app/main.py
  app/backend.py         BackendClient (bearer + exec context + uuid5 keys)
  app/tools_read.py, app/tools_write.py, app/preview.py, app/format.py
  tests/
apps/admin/src/features/assistant/
  stream.ts              POST + SSE parser
  hooks.ts               useConversation, useSendMessage, useDecideActions
  panel.tsx, messages.tsx, action-card.tsx, launcher.tsx
  *.test.tsx
```

---

## Phase 1 — Backend foundation

### Task 1: Delegation token

**Files:**
- Create: `backend/app/modules/assistant/__init__.py`, `backend/app/modules/assistant/token.py`
- Modify: `backend/app/platform/settings.py` (add `assistant_token_secret: SecretStr = SecretStr("")`, `assistant_token_ttl_seconds: int = 180`), `backend/.env.example`, `backend/README.md`
- Test: `backend/tests/unit/test_assistant_token.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) class DelegationClaims: user_id: UUID; tenant_id: UUID; role: Role; conversation_id: UUID; exp: int`
  - `mint_token(claims: DelegationClaims, secret: bytes) -> str` — format `pda1.<base64url(json)>.<base64url(hmac_sha256)>`
  - `verify_token(token: str, secret: bytes, now: int) -> DelegationClaims | None` — `None` on an **empty secret** (checked first), bad prefix, bad signature (compare with `hmac.compare_digest`), malformed JSON, or `now >= exp`. `mint_token` raises `ValueError` on an empty secret, so an unconfigured environment can neither issue nor accept tokens.
  - `TOKEN_PREFIX: Final = "pda1."`

- [ ] **Step 1: Write the failing tests**

```python
def test_round_trip(): c = _claims(exp=1000); assert verify_token(mint_token(c, S), S, now=999) == c
def test_expired(): assert verify_token(mint_token(_claims(exp=1000), S), S, now=1000) is None
def test_tampered_payload(): t = mint_token(_claims(), S); assert verify_token(_swap_payload(t, role="owner"), S, now=0) is None
def test_wrong_secret(): assert verify_token(mint_token(_claims(), S), b"other", now=0) is None
def test_garbage(): assert verify_token("Bearer x", S, now=0) is None and verify_token("pda1.x.y", S, now=0) is None
def test_empty_secret_never_verifies(): t = _mint_raw(_claims(), b""); assert verify_token(t, b"", now=0) is None
def test_empty_secret_cannot_mint(): with pytest.raises(ValueError): mint_token(_claims(), b"")
```

- [ ] **Step 2: Run** `cd backend && uv run pytest tests/unit/test_assistant_token.py -v` — Expected: FAIL (module missing)
- [ ] **Step 3: Implement `token.py`** (stdlib `hmac`, `hashlib`, `base64`, `json`; no new dependency). Settings: startup refuses `APP_ENV=production` with an empty secret (extend the existing `model_validator`). In `backend/tests/conftest.py::app_settings`, add a fixed non-empty test value `"assistant_token_secret": "test-assistant-secret-0123456789"` to the defaults, so integration tests can mint tokens. Existing tests keep constructing `Settings` without it, because the default is empty.
- [ ] **Step 4: Run** the tests — Expected: PASS. Run `make check` — green.
- [ ] **Step 5: Commit** `feat(assistant): HMAC delegation token`

### Task 2: Principal from token + assistant scope

**Files:**
- Modify: `backend/app/modules/identity/schemas.py` (`Principal` gains `via: Literal["user", "assistant"] = "user"`, `conversation_id: UUID | None = None`)
- Modify: `backend/app/api/deps.py:get_principal` — check `Authorization: Bearer pda1.…` **first**, before the `auth_mode` branch
- Create: `backend/app/modules/assistant/scope.py`
- Modify: `backend/app/platform/errors.py` (add `Forbidden(AppError)` → 403, `Unauthorized(AppError)` → 401)
- Modify: `backend/app/api/v1/router.py` (apply `require_assistant_scope` as a router-level dependency on `api_router`)
- Modify: `backend/tests/unit/test_problem_catalogue.py` (add the two new codes to `APPENDIX_C`, bump the count)
- Test: `backend/tests/integration/test_assistant_principal.py`
- (Recording `via=assistant` on audit rows moves to Task 3: it needs columns, because `AuditLog.diff` must stay pure. The admin's History tab and partner timeline render every `diff` key as a changed field.)

**Interfaces:**
- Consumes: Task 1 `verify_token`, `DelegationClaims`
- Produces:
  - `ASSISTANT_ALLOWED: Final[frozenset[tuple[str, str]]]` — (method, route path template) pairs: every `GET` under `/api/v1` except `/admin/*`, `/assistant/*`, `/audit`; plus `POST /items`, `PATCH /items/{item_id}`, `POST /items/{item_id}/publish`, `POST /items/{item_id}/unpublish`, `POST /adjustments`, `POST /receipts`, `POST /shipments`, `POST /transfers`, `POST /documents/{document_id}/approve|post|cancel|reverse`, `POST /customers`, `POST /suppliers`, `POST /customers/{customer_id}/notes`, `POST /suppliers/{supplier_id}/notes`.
  - `async def require_assistant_scope(request: Request, principal: PrincipalDep) -> None` — raises `Forbidden("assistant.scope_denied")` when `principal.via == "assistant"` and `(request.method, request.scope["route"].path)` is not allowed.
  - Invalid/expired token → `Unauthorized("assistant.token_invalid")`. Token user missing or inactive → same.
  - `Principal.role` comes from the **live DB user**, not `claims.role` (a demoted user's open token loses the role at once).

- [ ] **Step 1: Write the failing tests**

```python
async def test_token_acts_as_user(client, seed_user):          # GET /me with token -> 200, same user_id
async def test_token_works_in_session_mode(client_session_mode, seed_user)   # 200, not 501
async def test_expired_token_401(client, seed_user)            # assert_problem(r, 401, "assistant.token_invalid")
async def test_token_cannot_reach_admin(client, seed_user)     # POST /admin/ledger/rebuild -> 403 assistant.scope_denied
async def test_token_cannot_delete(client, seed_user, item)    # DELETE /items/{id} -> 403
async def test_token_cannot_recurse(client, seed_user)         # GET /assistant/conversations -> 403
async def test_token_can_adjust(client, seed_user, item)       # POST /adjustments (+Idempotency-Key) -> 201
async def test_no_token_unchanged(client)                      # existing dev-mode path still 200
async def test_role_from_db_not_claims(client, seed_user)      # token claims role=owner, DB says admin -> Principal.role == "admin"
def test_allow_list_matches_real_routes(app)                   # every ASSISTANT_ALLOWED (method, path) exists in app.routes (with /api/v1 prefix)
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_assistant_principal.py -v` — Expected: FAIL
- [ ] **Step 3: Implement.** The token path skips the principal memo cache. A token for tenant A never resolves a user of tenant B (look the user up inside `UnitOfWork(sessions, claims.tenant_id)`). Add codes `assistant.token_invalid`, `assistant.scope_denied` to `messages.py`, Appendix C and `test_appendix_c.py`.
- [ ] **Step 4: Run** the tests + `make check` — green (the existing `test_principal.py` must still pass unchanged).
- [ ] **Step 5: Commit** `feat(assistant): scoped delegation principal`

### Task 3: Assistant tables

**Files:**
- Create: `backend/app/modules/assistant/models.py`, `backend/alembic/versions/0012_assistant.py`
- Modify: `backend/app/modules/registry.py`, `backend/pyproject.toml` (add `app.modules.assistant.models` to the independence contract)
- Modify: `backend/app/modules/audit/models.py` + `service.py` — new nullable columns `via TEXT CHECK (via IN ('user','assistant'))` and `conversation_id UUID` on `audit_log` (added in migration 0012), filled from `actor.principal`; `diff` is untouched. `AuditOut` gains both fields (snapshot + `npm run api:types`).
- Test: `backend/tests/integration/test_assistant_schema.py`

**Interfaces:**
- Produces (SQLAlchemy, `Base, IdMixin, TimestampMixin`, all with `tenant_id` FK):
  - `Conversation` `assistant_conversation`: `user_id` (tenant-scoped FK to `user`), `title: str | None`, `turn_count: int = 0`.
  - `Message` `assistant_message`: `conversation_id` FK cascade, `turn: int`, `seq: int`, `content: dict` (JSONB, opaque Pydantic AI message); unique `(conversation_id, seq)`. (No `client_key`: idempotency lives on `assistant_turn`.)
  - `Turn` `assistant_turn` — one row per **request** (a message or a decision batch): `conversation_id`, `turn: int` (the logical turn it belongs to), `kind` CHECK in `('message','decision')`, `user_text: str | None` (the message turn's prompt, held here until the turn finishes), `client_key: UUID`, `status` CHECK in `('running','awaiting_approval','done','failed')`, `final_event: dict | None` (JSONB, replayed on key reuse), `started_at`, `finished_at`; unique `(conversation_id, client_key)`. A `decision` row reuses the `turn` number of the message turn whose tool calls it resolves.
  - `PendingAction` `assistant_pending_action`: `conversation_id`, `turn: int`, `tool_call_id: str`, `tool: str`, `args: dict`, `preview: dict`, `bound_versions: dict`, `invalidates: list[str]`, `status` CHECK in `('pending','executing','completed','failed','denied','superseded')`, `decision` CHECK in `('approve','deny')` nullable, `expires_at`, `executing_until: datetime | None`, `outcome: dict | None`, `decision_key: UUID | None`; unique `(conversation_id, tool_call_id)`.
  - `Conversation` row is the per-conversation lock (`SELECT … FOR UPDATE` in Tasks 13–14).
  - `AiCall` `ai_call`: `conversation_id | None`, `agent`, `prompt_version | None`, `model | None`, `input_tokens | None`, `output_tokens | None`, `latency_ms`, `outcome` CHECK in `('ok','timeout','error','circuit_open','model_unavailable')`, `error_code | None`.

- [ ] **Step 1: Write the failing tests** — `test_audit_row_records_assistant`: a PATCH of an item made with a token writes `audit_log.via='assistant'` and the `conversation_id`, while `diff` holds only changed fields; a PATCH without a token writes `via='user'`. RLS: a row inserted under tenant A is invisible under tenant B for each of the five tables; `downgrade` then `upgrade` round-trips (extend the pattern in `test_migrations.py`); the unique `(conversation_id, client_key)` rejects a duplicate.
- [ ] **Step 2: Run** — Expected: FAIL (tables missing)
- [ ] **Step 3: Write the migration by hand** (revision `0012`, down `0011`), grants to `pplus_app` like 0011, RLS ENABLE + FORCE + policy on all five. Add models and registry import.
- [ ] **Step 4: Run** the tests + `make check` (import-linter included) — green.
- [ ] **Step 5: Commit** `feat(assistant): conversation, turn, pending-action and ai_call tables`

### Task 4: Remaining error codes and settings

**Files:**
- Modify: `backend/app/platform/messages.py`, `docs/specs/ex1-backend-spec.md` (Appendix C), `backend/tests/integration/test_appendix_c.py`, `backend/tests/unit/test_problem_catalogue.py`, `backend/tests/helpers.py`, `backend/app/platform/settings.py`, `backend/.env.example`, `backend/README.md`, `backend/app/platform/errors.py` (add `TooManyRequests` → 429)
- **Two kinds of codes.** HTTP problem codes are raised before a stream starts or on JSON routes. **Stream event codes** are only ever sent as an SSE `error` event mid-stream, never as problem+json; there are two: `assistant.turn_limit` and `assistant.model_unavailable`.
  - Appendix C gets a sub-table "Stream event codes (EX3)".
  - `test_problem_catalogue.py` gets `STREAM_CODES` and checks `set(MESSAGES) == codes | ERROR_ITEM_CODES | STREAM_CODES`.
  - Its AST check accepts either `assert_problem(...)` (HTTP codes) or a new `assert_stream_error(events, code)` helper in `tests/helpers.py` (stream codes) as the call that covers a code in `test_appendix_c.py`.
  - `assistant.unavailable` stays an HTTP code: it is a 503 when the breaker is open before streaming, and may also appear as a stream event.

**Interfaces:**
- Produces codes: `assistant.unavailable` 503, `assistant.model_unavailable` 503, `assistant.action_expired` 409, `assistant.action_not_pending` 409, `assistant.batch_incomplete` 422, `assistant.turn_in_progress` 409, `assistant.turn_limit` 422, `assistant.daily_limit` 429, `assistant.conversation_not_found` 404.
- Produces settings: `ai_service_url: str = "http://ai-service:8100"`, `ai_service_secret: SecretStr = SecretStr("")` (default empty like `assistant_token_secret`; the production validator refuses either one empty, and `make env-check` does too), `ai_service_timeout_seconds: int = 90`, `assistant_max_turns_per_day: int = 500`, `assistant_history_turns: int = 12`, `assistant_action_ttl_seconds: int = 600`, `assistant_lease_seconds: int = 100`.

- [ ] **Step 1:** Update `APPENDIX_C` (HTTP codes) and `STREAM_CODES` in `test_problem_catalogue.py`, replacing the hard-coded `== 51` with the new total. Add one Appendix C test per code. Each one either raises the error through a route built in later tasks (mark them `xfail(strict=True, reason="Task 13/14")` until then) or raises it from a minimal test-only router, which is the pattern `test_appendix_c.py` already uses.
- [ ] **Step 2: Run** — FAIL. **Step 3:** add messages/settings/env/README. **Step 4:** `make check` green.
- [ ] **Step 5: Commit** `feat(assistant): error codes and settings`

---

## Phase 2–3 — mcp-server

### Task 5: mcp-server scaffold and BackendClient

**Files:**
- Create: `mcp-server/pyproject.toml` (deps: `fastmcp>=2.12,<3`, `httpx`, `pydantic>=2`, `pydantic-settings`, `structlog`; dev: `pytest`, `pytest-asyncio`, `ruff`, `mypy`, `pytest-cov`), `mcp-server/uv.lock`, `mcp-server/Makefile` (`install lint type test check dev`), `mcp-server/Dockerfile`, `mcp-server/.env.example`, `mcp-server/README.md`
- Create: `mcp-server/app/settings.py`, `mcp-server/app/backend.py`, `mcp-server/app/main.py`
- Test: `mcp-server/tests/test_backend_client.py`

**Interfaces:**
- Produces:
  - `Settings`: `backend_url: str = "http://api:8000"`, `preview_secret: SecretStr` (shared with ai-service), `port: int = 8200`.
  - FastMCP runs **stateless**: `mcp.http_app(path="/mcp", stateless_http=True)` — no MCP session state is shared between requests or tenants; every request carries its own headers.
  - `@dataclass(frozen=True) class ExecContext: conversation_id: UUID; tool_call_id: str; bound_versions: dict[str, int]`
  - `ASSISTANT_NS: Final = UUID("6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b")`
  - `def idem_key(ctx: ExecContext, step: int) -> UUID` → `uuid5(ASSISTANT_NS, f"{ctx.conversation_id}:{ctx.tool_call_id}:{step}")`
  - `class BackendClient: __init__(self, http: httpx.AsyncClient, token: str, ctx: ExecContext | None)`; `async get(path, params=None) -> Any`; `async post(path, body, *, step: int) -> Any`; `async patch(path, body, *, step: int) -> Any`. Mutating calls raise `RuntimeError` when `ctx is None` (a write without execution context must not happen). Non-2xx → `BackendError(status: int, code: str, message_he: str, message_en: str)`.
  - `def client_from_request() -> BackendClient` — reads `Authorization`, `X-Assistant-Conversation-Id`, `X-Assistant-Tool-Call-Id`, `X-Assistant-Bound-Versions` (JSON) via `fastmcp.server.dependencies.get_http_headers()`.
  - `mcp = FastMCP("pplus")`; `app = mcp.http_app(path="/mcp", stateless_http=True)`.

- **API conformance harness** (`mcp-server/tests/conftest.py`): `backend_mock(responses)` returns an `httpx.MockTransport`. On every request it loads `../backend/openapi.snapshot.json` and asserts that the method + path matches a declared operation, every query parameter is declared on it, and the JSON body validates against its `requestBody` schema (`jsonschema`, a dev dependency). Every tool test in Tasks 6–8 uses it, so a wrong path, parameter name or body field fails a unit test instead of the stack smoke test.
- [ ] **Step 1: Write failing tests:** the harness rejects `GET /api/v1/stock/balances` and a body with an unknown field; bearer forwarded; `idem_key` deterministic and different per step; `post` sends `Idempotency-Key` = `str(idem_key(ctx, step))`; write without ctx raises; problem+json → `BackendError` with code and both messages.
- [ ] **Step 2: Run** `cd mcp-server && uv run pytest -v` — FAIL. **Step 3:** implement. **Step 4:** `make check` green.
- [ ] **Step 5: Commit** `feat(mcp-server): scaffold and backend client`

### Task 6: Read tools

**Files:**
- Create: `mcp-server/app/tools_read.py`, `mcp-server/app/format.py`
- Test: `mcp-server/tests/test_tools_read.py` (in-memory `fastmcp.Client(mcp)` + `httpx.MockTransport` serving canned backend JSON in `tests/fixtures/*.json`)

**Interfaces:**
- Produces tools, each `@mcp.tool(annotations={"readOnlyHint": True}, meta={"label_he": "…"})`, with a Hebrew docstring as the description:
  `list_categories()` → `GET /api/v1/categories`; `search_items(query: str, limit: int = 10)` → `GET /api/v1/items?q=…`; `get_item(item_id: UUID)` → `GET /items/{id}`; `get_stock(item_id: UUID)` → `GET /items/{id}/availability`; `explain_stock(item_id: UUID)` → `GET /items/{id}/explain`; `list_low_stock()` → `GET /items?below_reorder_point=true` (each item carries `stat.on_hand` and `reorder_point`); `list_moves(item_id: UUID | None = None, since: date | None = None, limit: int = 20)` → `GET /moves`; `search_documents(kind: DocKind | None = None, status: DocStatus | None = None, partner_id: UUID | None = None, since: date | None = None, limit: int = 20)` → `GET /documents`; `get_document(document_id: UUID)`; `search_partners(kind: Literal["customer","supplier"], query: str)` → `GET /customers?q=…` / `GET /suppliers?q=…`; `get_partner(kind, partner_id: UUID)`; `list_locations()`; `list_units(item_id: UUID | None = None)` → `GET /uoms` or `GET /items/{id}/units`; `list_adjustment_reasons()` → `GET /adjustment-reasons`; `today_summary()`.
  - The model-facing argument names are free; the backend names are not. Search text goes out as `q`, and `since: date` goes out as `occurred_from` = that date at 00:00 `Asia/Jerusalem`, converted to an aware UTC datetime.
- `format.py`: `compact_item(raw: dict) -> dict` (id, sku, name_he, base_uom_code, on_hand as str from `stat.on_hand`, reorder_point as str), `compact_document(raw) -> dict`, `compact_partner(raw) -> dict`. Results are compact JSON, never raw API payloads.
- `today_summary` = low-stock count + open drafts (`GET /documents?status=draft`) + last 5 posted.

- [ ] **Step 1: Write failing tests**, one per tool, asserting the backend path/params called (through the conformance harness) and the compact shape. `list_moves(since=date(2026,12,1))` sends `occurred_from=2026-11-30T22:00:00Z`. Plus **Review Focus 1**: `search_items("שקית 50×60 ״כבדה״")` sends the query unchanged (URL-decoded equality) and returns `name_he` byte-identical. Plus: listing `mcp.get_tools()` shows exactly these 15 names (including `list_categories`), all `readOnlyHint=True`.
- [ ] **Step 2–4:** run (FAIL) → implement → run + `make check` (PASS).
- [ ] **Step 5: Commit** `feat(mcp-server): read tools`

### Task 7: Write tools

**Files:**
- Create: `mcp-server/app/tools_write.py`
- Test: `mcp-server/tests/test_tools_write.py`

**Interfaces:**
- Consumes: Task 5 `BackendClient`, `ExecContext`.
- Produces tools, `annotations={"readOnlyHint": False}`, `meta={"label_he": …, "invalidates": [...]}`:
  `create_item(sku, name_he, category_id: UUID, base_uom_code: str, display_uom_code: str | None = None, reorder_point: Decimal = Decimal(0), name_en: str | None = None)` → `["items"]`. Body = `ItemIn`, with `display_uom_code` defaulting to `base_uom_code`; `category_id` and `base_uom_code` are required (the model gets them from `list_categories` and `list_units`, Task 6); `update_item(item_id, fields: ItemPatch)` → `["items"]` (sends `version` from `ctx.bound_versions[str(item_id)]`); `publish_item(item_id)`, `unpublish_item(item_id)` → `["items"]`; `adjust_stock(item_id, delta: Decimal, reason_code: str, note: str | None = None)` → `["stock","documents","items"]`; `create_receipt(supplier_id, lines: list[LineArg], post: bool = False)`, `create_shipment(customer_id, lines, post=False)`, `create_transfer(from_location_id, to_location_id, lines, post=False)` → `["stock","documents"]` (the tool takes the two locations once and copies them onto **every line** as `location_from_id`/`location_to_id`, because `TransferLineIn` carries them per line); `approve_document(document_id)`, `post_document(document_id)`, `cancel_document(document_id)`, `reverse_document(document_id)` → `["stock","documents"]`; `create_customer(name, kind: CustomerKind, tax_id: str | None = None, contact_name: str | None = None, phone: str | None = None, email: str | None = None)` and `create_supplier(name, contact_name=None, phone=None, email=None)` → `["partners"]` (phone/email go into `contacts: [Contact{name: contact_name or name, phone, email, is_primary: True}]`; no contact is sent when neither is given; suppliers have no `tax_id`); `add_partner_note(kind, partner_id, body: str)` → `["partners"]` (`NoteIn.body`, ≤ 2000).
  - `LineArg = {item_id: UUID, qty: Decimal, uom_code: str | None}`. When `uom_code` is missing, the tool resolves the item's `base_uom_code` with `GET /items/{id}` before building `LineIn`/`TransferLineIn`, which require `uom_code`.
  - Every write tool returns `{"ok": bool, "document_number"?: str, "id"?: str, "error"?: {"code","message_he"}, "invalidates": list[str]}`. `invalidates` reflects what **actually changed**: a composite that created a draft and then failed to post still returns `["documents"]`; a call that changed nothing returns `[]`.
  - Argument validation (shared with Task 8): every Decimal must be `is_finite()`; `adjust_stock.delta != 0`; every line `qty > 0`; `reorder_point >= 0`.
- Composite flow (`create_*` with `post=True`, `adjust_stock`): step 0 = create draft; if the tenant rule `require_approval_before_post` (read via `GET /tenant/rules`) is on → step 1 `/approve`, step 2 `/post`; else step 1 `/post`. The version for approve/post is the one returned by the previous step.
- **Partial failure:** if create succeeded and a later step fails, return `ok: false`, the draft's number and id, and the error. Do not cancel the draft.
- Version-bound tools (`update_item`, `approve_document`, `post_document`, `cancel_document` on an existing document) read the version from `ctx.bound_versions`; a missing entry raises `RuntimeError` (preview always binds it). `reverse_document` sends no version.

- [ ] **Step 1: Write failing tests:**
  - `adjust_stock` posts the draft then `/post`, with keys `idem_key(ctx,0)` and `idem_key(ctx,1)`.
  - With the approval rule on: `create_shipment(post=True)` calls create → approve → post.
  - Partial failure: post returns 422 `stock.negative`, so the result has `ok=False`, the draft number, `error.code == "stock.negative"`, `invalidates == ["documents"]`, and no cancel call is made.
  - `update_item` sends the bound version, and a backend 409 surfaces `version.conflict`.
  - Replay: the same ctx twice sends identical keys (a mock that returns `Idempotency-Replayed` is fine).
  - `create_transfer` puts both locations on every line; a line without `uom_code` gets the item's base unit; `create_customer` with a phone sends one primary contact; `create_supplier` never sends `tax_id`; every body passes the conformance harness.
  - `mcp.get_tools()` shows 15 write tools, all `readOnlyHint=False`, each with a non-empty `invalidates`.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check`.
- [ ] **Step 5: Commit** `feat(mcp-server): write tools with execution context`

### Task 8: Internal preview endpoint

**Files:**
- Create: `mcp-server/app/preview.py`
- Modify: `mcp-server/app/main.py` (mount `POST /internal/preview` via `@mcp.custom_route`, guarded by `X-Preview-Secret`)
- Test: `mcp-server/tests/test_preview.py`

**Interfaces:**
- Request: `PreviewRequest {tool: str, args: dict}` with headers `Authorization` (token) and `X-Preview-Secret`.
- Response `200`: `Preview {title_he: str, title_en: str, lines: list[PreviewLine{label_he, before: str | None, after: str | None}], bound_versions: dict[str, int], invalidates: list[str], confirm_label_he: str}`. `confirm_label_he` is `"אשר"`, or `"אישור ורישום"` when the tool will approve+post.
- Response `422`: `{code, message_he}` when args don't validate against the tool's signature, an id doesn't resolve, or a quantity isn't a valid Decimal → no card offered.
- `def build_preview(tool: str, args: dict, backend: BackendClient) -> Preview` — one function per write tool in a dispatch dict; reads only (GET). Hebrew copy is fixed strings + looked-up names and numbers; nothing from the model's free text except user-entered values like `note`/`name`, shown quoted.
- Preview routes are **not** MCP tools: `mcp.get_tools()` contains no `preview_*`.

- [ ] **Step 1: Write failing tests:**
  - `adjust_stock` preview shows the item name, before = on_hand, after = on_hand + delta, `bound_versions == {}`.
  - `post_document` binds `{document_id: version}`.
  - `update_item` binds the item version.
  - `create_shipment(post=True)` with the approval rule on → `confirm_label_he == "אישור ורישום"`.
  - **Review Focus 2:** an unknown item id → 422 `not_found`; `delta="1,000"` → 422 `validation.failed`; `delta="-0"` and `delta="0"` → 422 (zero delta); `delta="NaN"` / `"Infinity"` → 422 (not finite); a line with `qty="0"` → 422.
  - A wrong secret → 403.
  - No tool name starts with `preview_`.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check`.
- [ ] **Step 5: Commit** `feat(mcp-server): internal deterministic previews`

---

## Phase 4 — ai-service and backend orchestration

### Task 9: ai-service scaffold, schemas, settings

**Files:**
- Create: `ai-service/pyproject.toml` (deps: `fastapi`, `uvicorn`, `pydantic>=2`, `pydantic-settings`, `pydantic-ai-slim[openai,mcp]>=1.0`, `httpx`, `sse-starlette`, `structlog`; dev as mcp-server), `uv.lock`, `Makefile` (`install lint type test check dev openapi-snapshot openapi-check eval`), `Dockerfile`, `.env.example`, `README.md`
- Create: `ai-service/app/settings.py`, `app/schemas.py`, `app/auth.py`, `app/main.py`, `openapi.snapshot.json`, `scripts/openapi_snapshot.py`
- Test: `ai-service/tests/test_settings.py`, `tests/test_health_auth.py`

**Interfaces:**
- `Settings`: `ai_mode: Literal["real","test"] = "test"`, `ollama_url: str = "http://host.docker.internal:11434"`, `chat_model: str = "qwen3:8b"`, `chat_think: bool = False`, `provider: Literal["ollama"] = "ollama"`, `mcp_url: str = "http://mcp-server:8200/mcp"`, `mcp_preview_url: str = "http://mcp-server:8200/internal/preview"`, `preview_secret: SecretStr` (env `PREVIEW_SECRET`), `ai_service_secret: SecretStr` (env `AI_SERVICE_SECRET`, the same name the backend uses), `turn_timeout_seconds: int = 90`, `max_tool_calls: int = 8`, `prompt_version: str = "assistant.v1"`. `provider` other than `ollama` fails validation ("masking required before a non-local provider", §7) — the literal enforces it, and a test asserts the message.
- `schemas.py` (all `extra="forbid"`):
  - `PageContext {route: str, entity: Literal["item","document","customer","supplier"] | None, entity_id: UUID | None}`
  - `ChatRequest {history: list[dict], message: str (1..4000), page: PageContext | None, token: str}` — no `supersede` field: the backend persists superseded tool returns itself (Task 13), so the history it sends is always valid.
  - `Decision {tool_call_id: str, approved: bool, conversation_id: UUID, bound_versions: dict[str,int]}`
  - `ToolResult {tool_call_id: str, ok: bool, error_code: str | None, document_number: str | None}`
  - Three **message builders** in `app/schemas.py`, exported for the backend mirror (the backend writes these messages itself, so it needs exact Pydantic AI JSON):
    - `superseded_return(tool_name: str, tool_call_id: str) -> dict`: a `ModelRequest` holding one `ToolReturnPart(…, content="הפעולה בוטלה: נשלחה הודעה חדשה")`;
    - `user_prompt(text: str, at: datetime) -> dict`: a `ModelRequest` holding one `UserPromptPart`;
    - `seal_reply(at: datetime) -> dict`: a `ModelResponse` holding one `TextPart("לא הצלחתי לענות הפעם.")`. The backend copy lives in `backend/app/ai_client/schemas.py`; the contract test (Task 12) asserts both produce JSON that `ModelMessagesTypeAdapter` accepts (run inside ai-service's tests against a fixture file the backend test also reads).
  - `ResumeRequest {history: list[dict], decisions: list[Decision], token: str}`
  - Events (SSE `event:` name = model's `type`): `ToolStart {type:"tool_start", tool, label_he}`, `ToolEnd {type:"tool_end", tool, ok: bool}`, `ApprovalRequired {type:"approval_required", new_messages: list[dict], actions: list[PendingOut{tool_call_id, tool, args, preview: Preview}], meta: CallMeta}`, `Done {type:"done", new_messages: list[dict], text: str, invalidates: list[str], results: list[ToolResult], meta: CallMeta}`, `ErrorEvent {type:"error", code: Literal["assistant.model_unavailable","assistant.turn_limit","assistant.unavailable"], meta: CallMeta | None}`
  - `CallMeta {agent: "assistant", prompt_version, model, input_tokens: int, output_tokens: int, latency_ms: int}`
  - `Preview` mirrors Task 8's model.
- `require_secret` dependency: `X-Service-Secret` must equal `ai_service_secret` (constant-time) → else 401. An empty configured secret rejects everything.
- `GET /health` → `{"status":"ok","mode":…,"model":…}` (no secret).

- [ ] **Step 1: Write failing tests:** a non-ollama provider is rejected; `/health` returns 200 without a secret; `/v1/chat` without the secret returns 401; the snapshot matches (`make openapi-check`).
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check`.
- [ ] **Step 5: Commit** `feat(ai-service): scaffold, schemas and settings`

### Task 10: The agent and per-call execution context

**Files:**
- Create: `ai-service/app/agent.py`, `app/context.py`, `app/prompts/assistant.v1.md`
- Test: `ai-service/tests/test_agent.py`

**Interfaces:**
- `context.py`:
  - `EXEC_CTX: ContextVar[ExecHeaders | None]` and `TOKEN: ContextVar[str | None]`
  - `@dataclass class ExecHeaders: conversation_id: UUID; tool_call_id: str; bound_versions: dict[str,int]`
  - `async def add_headers(request: httpx.Request) -> None` — httpx request event hook. It sets `Authorization: Bearer {TOKEN}` and, when `EXEC_CTX` is set, the three `X-Assistant-*` headers. Each tool call runs in its own task, so contextvars isolate concurrent calls.
- `agent.py`:
  - `def build_mcp(settings, http: httpx.AsyncClient) -> MCPServerStreamableHTTP` with `process_tool_call=_set_exec_ctx`. **A new MCP toolset is built per run** (only the `httpx.AsyncClient` pool is shared) and entered with `async with` inside the run, so its background tasks inherit that run's `TOKEN`/`EXEC_CTX` and nothing is shared between users. The hook looks up the call's `tool_call_id` in a per-run `dict[str, ExecHeaders]` (passed via `RunContext.deps`), sets `EXEC_CTX` for the duration of that call, then calls `call_tool`.
  - `def build_agent(settings, mcp) -> Agent[RunDeps, str | DeferredToolRequests]`. Toolset: `mcp.approval_required(lambda ctx, tool_def, args: not tool_def.metadata.get("readOnlyHint", False))` (or the equivalent `ApprovalRequiredToolset` construction in the installed version). Model: `OpenAIChatModel(settings.chat_model, provider=OllamaProvider(base_url=f"{settings.ollama_url}/v1"))` with `ModelSettings(extra_body={"think": settings.chat_think})`. In `ai_mode="test"` the caller injects a `FunctionModel`. `usage_limits=UsageLimits(tool_calls_limit=settings.max_tool_calls)`.
  - `@dataclass class RunDeps: exec_by_call: dict[str, ExecHeaders]; page: PageContext | None`
  - The system prompt is loaded from `prompts/{prompt_version}.md`, plus a dynamic instruction rendering `page` ("המשתמש צופה כעת בפריט {id}").
- Prompt content (exact rules, Hebrew): answer in the user's language; never state a number that no tool returned in this turn; when a search returns several plausible matches, ask which one; one write per request unless the user asked for several; quantities as plain decimals; never invent ids.

- [ ] **Step 1: Write failing tests** (with `FunctionModel` and an in-memory MCP stub, i.e. a `FastMCP` with one read tool and one write tool mounted on an `httpx.ASGITransport`):
  - A read tool runs immediately.
  - A write tool ends the run with `DeferredToolRequests` holding that call.
  - Resuming with `DeferredToolResults(approvals={id: True})` executes it, and the stub sees `X-Assistant-Tool-Call-Id == id` and the bound versions.
  - Two approved writes run concurrently (stub tools `await anyio.sleep(0.05)`), and each sees its own tool-call id.
  - `tool_calls_limit` exceeded raises `UsageLimitExceeded`.
  - The page context appears in the instructions.
  - **Multi-user isolation:** two parallel runs with different tokens (tenant A, tenant B), each calling tools several times with sleeps in between. The stub records `(Authorization, X-Assistant-Tool-Call-Id)` per call, and every call carries its own run's token, with zero bleed.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check`.
- [ ] **Step 5: Commit** `feat(ai-service): assistant agent with approval and per-call context`

### Task 11: Streaming chat and resume endpoints

**Files:**
- Create: `ai-service/app/runner.py`; modify `app/main.py`
- Test: `ai-service/tests/test_runner.py`, `tests/test_endpoints.py`

**Interfaces:**
- `async def run_turn(req: ChatRequest, deps: Services) -> AsyncIterator[Event]` and `async def resume_turn(req: ResumeRequest, deps: Services) -> AsyncIterator[Event]`
  - Uses `agent.iter(...)`. On each `CallToolsNode`, emits `ToolStart`/`ToolEnd` using the tool's `label_he` meta.
  - On `DeferredToolRequests` output: POST the preview endpoint for every call (with token + preview secret). If **all** previews succeed, emit `ApprovalRequired`. If **any** fails, the whole batch is denied: failed calls get `ToolDenied(<preview error message_he>)`, the others get `ToolDenied("בוטל יחד עם פעולה לא תקינה באותה בקשה")`, and the agent is resumed so the model explains. That preview-retry happens **at most once** per turn; if the model again requests a write whose preview fails, everything is denied and the run ends with a fixed `Done` text, `"לא הצלחתי להכין את הפעולה. נסו לנסח מחדש."`.
  - On text output, emit `Done` with `invalidates` = the union of the `invalidates` **returned by** write tools executed this run, and `results` = one `ToolResult` per executed write tool.
  - Timeout `turn_timeout_seconds` → `ErrorEvent("assistant.turn_limit")`. Ollama connection refused / 404 model → `ErrorEvent("assistant.model_unavailable")`. MCP unreachable → `ErrorEvent("assistant.unavailable")`.
  - History in/out uses `ModelMessagesTypeAdapter` (JSON mode).
- Routes: `POST /v1/chat`, `POST /v1/chat/resume` → `EventSourceResponse`, `Depends(require_secret)`.

- [ ] **Step 1: Write failing tests:**
  - Event order for a read-only turn: tool_start, tool_end, done.
  - A write turn: approval_required with the preview fetched (stub preview endpoint).
  - A preview 422 leads to a denied call and a `done` explaining it.
  - A mixed batch (two writes, one preview fails): both are denied, neither executes, and the model explains.
  - A second broken write after the retry: the run ends with the fixed text and no third model call.
  - A history containing a `superseded_return(...)` message validates and the run completes.
  - A timeout yields `assistant.turn_limit`.
  - Connection refused yields `assistant.model_unavailable`.
  - `meta` is filled.
  - `invalidates` carries the executed tool's tags.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check` + `make openapi-snapshot`.
- [ ] **Step 5: Commit** `feat(ai-service): streaming chat and resume`

### Task 12: Backend ai_client with breaker and contract test

**Files:**
- Create: `backend/app/ai_client/schemas.py`, `backend/app/ai_client/breaker.py`, `backend/app/ai_client/client.py`
- Modify: `backend/app/main.py` (create one `AiServiceClient` on `app.state`), `backend/app/api/deps.py` (`AiClientDep`), `backend/app/platform/readiness.py` + `backend/app/api/v1/health.py`. `/readyz` reports ai-service health and never fails readiness on it: `ReadyResponse` gains `checks: dict[str, Literal["ok","down"]] = {}`, filled with `{"ai_service": …}` from `GET {ai_service_url}/health` with a **1.5 s** timeout. Update `backend/openapi.snapshot.json`.
- Test: `backend/tests/unit/test_breaker.py`, `backend/tests/unit/test_ai_client.py`, `backend/tests/unit/test_ai_contract.py`

**Interfaces:**
- `schemas.py` mirrors the Task 9 models (copy and keep in sync), including `superseded_return`. `test_ai_contract.py` loads `../ai-service/openapi.snapshot.json` and asserts every model's JSON schema equals the backend mirror's `model_json_schema()` for the same name. It also asserts that the backend's three message builders, called with fixed arguments, equal the fixtures `../ai-service/tests/fixtures/{superseded_return,user_prompt,seal_reply}.json`; ai-service's own test validates each fixture with `ModelMessagesTypeAdapter`.
- `class CircuitBreaker: __init__(self, threshold=5, open_seconds=60, now: Callable[[], float] = time.monotonic)`; `allow() -> bool`; `record_success()`; `record_failure()`. Half-open: after `open_seconds` one call is allowed; success closes, failure re-opens.
- `class AiServiceClient: async def chat(req: ChatRequest) -> AsyncIterator[AiEvent]`; `async def resume(req: ResumeRequest) -> AsyncIterator[AiEvent]`.
  - Breaker open → raise `ServiceUnavailable("assistant.unavailable", check="ai_service")` without calling.
  - `chat`: one retry on `httpx.ConnectError` / `ConnectTimeout` only.
  - `resume`: one retry on `httpx.ConnectError` only, **never** on `ReadTimeout`/`RemoteProtocolError`.
  - Read timeout = `ai_service_timeout_seconds`.
  - Transport failures and 5xx count as breaker failures. An `ErrorEvent` from the service does not (the service is up).
  - `AiEvent` = `ToolStart | ToolEnd | ApprovalRequired | Done | ErrorEvent` parsed from SSE lines.

- [ ] **Step 1: Write failing tests:**
  - The breaker opens after 5 failures, half-opens after 60 s on the fake clock, closes on success.
  - The chat retry fires on ConnectError and not on ReadTimeout.
  - The resume retry fires on ConnectError, and a ReadTimeout raises without retrying.
  - SSE parsing of all five event types.
  - **Review Focus 5:** a stub that sleeps 20 s on the first event (fake clock / `anyio` move_on) still succeeds within the timeout, and the breaker stays closed.
  - The contract test passes.
  - `/readyz` with a stub ai-service that hangs returns 200 within 2 s with `checks.ai_service == "down"`.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check`.
- [ ] **Step 5: Commit** `feat(backend): ai-service client with breaker and contract test`

### Task 13: Conversations and the message turn (SSE)

**Files:**
- Create: `backend/app/modules/assistant/schemas.py`, `repo.py`, `history.py`, `service.py`; `backend/app/api/v1/assistant.py`
- Modify: `backend/app/api/v1/router.py`, `backend/pyproject.toml` (add `sse-starlette`), `backend/openapi.snapshot.json`, `backend/tests/conftest.py` (`client_factory` teardown awaits `app.state.turn_runner.shutdown()` before `engine.dispose()`)
- Create: `backend/app/modules/assistant/runner.py` (`TurnRunner`)
- Modify: `backend/app/main.py` + create `backend/app/api/compression.py` — `class SseAwareGZipMiddleware(GZipMiddleware)`: overrides `__call__` to bypass compression (call `self.app` directly) when the request's `Accept` header contains `text/event-stream`; otherwise defers to `super().__call__`. Wrapping `GZipMiddleware` from outside can't work, because its responder is installed before `http.response.start`. The admin's stream client always sends `Accept: text/event-stream` (Task 15). Today's `GZipMiddleware(minimum_size=1024)` would buffer the small SSE events.
- Test: `backend/tests/unit/test_history.py`, `backend/tests/integration/test_assistant_messages.py` (stub ai-service via `app.state.ai_client` replaced by a fake yielding scripted events)

**Interfaces:**
- `history.py`: `def trim_to_turns(rows: list[MessageRow], keep_turns: int) -> list[dict]`. It keeps whole **logical** turns only, the last `keep_turns`, ordered by `(turn, seq)`. A tool call and its return share a logical turn: messages produced by a decision batch (Task 14) and superseded returns are stored under the `turn` of the message turn whose calls they resolve. As a guard, the first kept message must be a user prompt; if it isn't, drop leading messages until one is.
- **Who writes the user prompt.** `start_turn` keeps the prompt on `assistant_turn.user_text` and does **not** write it to `assistant_message`, because Pydantic AI's `new_messages` already begin with the run's user `ModelRequest`. `finish_turn` writes:
  - on `done` or `approval_required`, the full `new_messages`;
  - on a failure without messages, `[user_prompt(user_text), seal_reply()]`, via `def seal_failed_turn(...)` in `service.py`.

  The prompt is stored exactly once, either way.
- **Sealing applies to `kind='message'` turns only.** A failed or stale `decision` turn is never sealed: its tool calls stay unanswered on purpose, and the actions stay `executing` until retried or superseded.
- Routes:
  - `POST /assistant/conversations` (IdempotencyDep, 201 `ConversationOut{id,title,created_at}`)
  - `GET /assistant/conversations` (the user's last 20)
  - `GET /assistant/conversations/{id}` (`ConversationDetailOut{id,title,messages: list[ChatMessageOut{role: "user"|"assistant", text, at}], pending: list[PendingActionOut]}`). It renders text from stored messages and never returns raw tool payloads.
  - `POST /assistant/conversations/{id}/messages` (`Idempotency-Key` header **required**, body `MessageIn{text: str 1..4000, page: PageContext | None}`) → `text/event-stream`.
- `AssistantService.start_turn(uow, actor, conversation_id, key, body) -> TurnStart` — a short UoW that:
  1. locks the conversation row (`SELECT … FOR UPDATE`) and checks ownership (404 `assistant.conversation_not_found`);
  2. on a key already used for a finished turn, returns `Replay(final_event)`;
  3. **serializes the conversation**: any `assistant_turn` in this conversation with `status='running'` and `started_at > now - (ai_service_timeout_seconds + 30 s)` → 409 `assistant.turn_in_progress` (whatever its key). A `running` turn older than that is **stale**: mark it `failed`; if it is a `message` turn, apply `seal_failed_turn`. Then continue;
  4. applies the daily cap: count of `assistant_turn` rows with `kind='message'` by the user since UTC midnight ≥ `assistant_max_turns_per_day` → 429 `assistant.daily_limit`. Decision batches never count;
  5. marks open actions `superseded`, meaning every `pending` action **and** every `executing` action whose lease has passed (left over from a timed-out decision batch). **In the same UoW** it stores one `superseded_return(tool, tool_call_id)` message per action under that action's `turn`. The stored history is valid before the new turn even starts, so a failed turn can't leave dangling tool calls;
  6. inserts the `assistant_turn` row (`kind='message'`, `running`, `turn = conversation.turn_count + 1`, `user_text`) and increments `turn_count`;
  7. loads the trimmed history;
  8. mints a token (`conversation_id`, TTL 180 s).
- `AssistantService.finish_turn(sessions, principal, turn_id, outcome: Done | ApprovalRequired | ErrorEvent | Interrupted, meta) -> None` — a separate short UoW:
  - appends `new_messages` (or, on `ErrorEvent`/`Interrupted` without messages **when `kind='message'`**, applies `seal_failed_turn`);
  - on approval, inserts the pending actions (`expires_at = now + 600 s`, preview, bound_versions, invalidates);
  - sets the turn's status and `final_event`;
  - writes the `ai_call` row (`outcome` from the event, or `timeout`/`error`/`circuit_open` from exceptions).
- The route: no `UowDep`, no `IdempotencyDep`. It runs `start_turn`, then hands the turn to a **producer decoupled from the request**. `class TurnRunner` lives on `app.state`, is created in `create_app` (no lifespan startup needed), and tracks its producers in a `set[asyncio.Task[None]]` (each task removes itself when done). Its methods:
  - `TurnRunner.start(turn) -> MemoryObjectReceiveStream[RelayEvent]`;
  - `async drain(timeout: float) -> None`: waits for in-flight producers;
  - `async shutdown() -> None`: drains with a 5 s timeout, cancels the rest, then closes `app.state.ai_client`.

  `_lifespan` shutdown calls `shutdown()`. So does `tests/conftest.py::client_factory` teardown, **before** `engine.dispose()`, so no producer outlives a test and races `clean_db`'s truncation.

  `start` behaves like this:
  - The producer task consumes `ai_client.chat(...)`, pushes relay events into an `anyio.create_memory_object_stream(max_buffer_size=64)`, and always calls `finish_turn` itself at the end.
  - The SSE generator only reads the receive side. If the browser disconnects, the generator is cancelled, but the producer keeps streaming from ai-service and persists the real outcome (`done` / `approval_required`).
  - When the receiver is gone, the producer drops events, catching `BrokenResourceError`.
  - On app shutdown, producers still running after the drain timeout are cancelled; any turn left `running` is recovered by the stale-turn rule.
- The relay does **not** forward `new_messages` to the browser: `done` → `{type:"done", text, invalidates}`, `approval_required` → `{type:"approval_required", actions: [PendingActionOut]}`. Task 14's `/actions` route uses the same `TurnRunner`.

- [ ] **Step 1: Write failing tests:**
  - `trim_to_turns` never splits a turn (property-style over generated turn sizes) and keeps the last 12.
  - A happy read turn streams tool_start, tool_end, done; the messages and turn are persisted and an `ai_call` row is `ok`.
  - An approval turn persists pending actions with `expires_at` = now+600 s (frozen clock via `set_clock`).
  - The same `Idempotency-Key` after completion replays a single `done` event, and while running returns 409 `assistant.turn_in_progress`.
  - **Two tabs:** two concurrent sends with different keys produce one stream and one 409 `assistant.turn_in_progress`, and no `(conversation_id, seq)` collision.
  - **Stale turn:** a `running` turn with `started_at` 121 s ago (frozen clock) is marked `failed` and sealed, and the new message proceeds.
  - A missing key → 428 `idempotency.required`.
  - A new message with open actions marks them `superseded` and stores their `superseded_return` messages **before** calling the stub.
  - **Supersede then fail:** the stub raises ReadTimeout after superseding. The next message's history (captured by the stub) passes the history invariant: every tool call answered, no two consecutive user prompts.
  - The 501st message turn of the day → 429 `assistant.daily_limit`; decision batches don't count toward it.
  - A stub raising ReadTimeout → stream `error` `assistant.unavailable`, turn `failed`, `ai_call.outcome == "timeout"`.
  - Breaker open → `ai_call.outcome == "circuit_open"`.
  - No DB connection is checked out while the stub is mid-stream (assert `engine.pool.checkedout() == 0` inside the stub).
  - **Review Focus 3:** the client disconnects after the first event (close the httpx stream), yet the stub keeps going. After `await app.state.turn_runner.drain(5)`, the turn is persisted as `done` with its messages.
  - `TurnRunner.shutdown()` cancels a producer stuck past the drain timeout and closes the AI client; the `client_factory` teardown calls it, and the next test's `clean_db` sees no running producer.
  - A successful turn stores the user prompt exactly once (the stub's `new_messages` start with it).
  - A failed turn with no messages stores `[user_prompt, seal_reply]`.
  - Neither path produces two consecutive user prompts.
  - A stale `decision` turn is marked failed and **not** sealed, and its lease-expired `executing` actions are superseded by the next message, with their tool returns stored, so the history invariant holds.
  - SSE responses are not gzip-compressed even with `Accept-Encoding: gzip` (no `Content-Encoding` header, and `tool_start` arrives before the stub finishes); JSON routes are still compressed.
  - Another user's conversation → 404.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check` + `make openapi-snapshot` (drop the Task 4 xfails these now satisfy).
- [ ] **Step 5: Commit** `feat(assistant): conversations and streaming message turns`

### Task 14: Deciding actions (batch, lease, resume)

**Files:**
- Create: `backend/app/modules/assistant/actions.py`; modify `service.py`, `api/v1/assistant.py`
- Test: `backend/tests/unit/test_action_transitions.py`, `backend/tests/integration/test_assistant_actions.py`

**Interfaces:**
- `actions.py`:
  - `def can_start(status: str, executing_until: datetime | None, expires_at: datetime, now: datetime) -> Literal["ok","expired","not_pending"]`. Rules: expired if `now >= expires_at` (checked first); ok if `pending`, or `executing` with `executing_until <= now`; else not_pending.
- Route `POST /assistant/conversations/{id}/actions` (`Idempotency-Key` required), body `DecisionsIn{turn: int, decisions: list[{tool_call_id: str, approved: bool}]}` → SSE.
- `AssistantService.start_decisions(uow, actor, conversation_id, key, body)` — a short UoW that locks the conversation row, then `SELECT … FOR UPDATE` on all the turn's actions in status `pending`/`executing`:
  1. a repeated `decision_key` on a finished batch → `Replay`;
  2. the same serialization rule as `start_turn`: a live `running` turn → 409 `assistant.turn_in_progress`; a stale `message` turn → failed + sealed; a stale `decision` turn → failed only, never sealed;
  3. the decision set must equal the set of the turn's open actions, else 422 `assistant.batch_incomplete`;
  4. any `can_start` = expired → 409 `assistant.action_expired`; = not_pending → 409 `assistant.action_not_pending`;
  5. **every** row of the batch (approved and denied alike) → `executing`, with `decision` set, `executing_until = now + 100 s`, `decision_key = key`. Nothing becomes terminal yet, so a retry after a timeout finds the whole batch again, including all-denied batches;
  6. inserts an `assistant_turn` with `kind='decision'`, `running`, and the **same `turn` number** as the actions. The returned messages are stored under that turn, so a tool call and its return never split across turns;
  7. mints a token;
  8. builds the `ResumeRequest` from every row's stored `decision`, with each approved action's `bound_versions`. On a retry, the stored decisions win over the request body when they differ → 409 `assistant.action_not_pending`.
- `finish_turn` (extended): only here do rows become terminal. Approved rows → `completed`/`failed` from `Done.results`; denied rows → `denied`. On an error without messages, the rows **stay `executing`** (the lease lapses and the user can retry); nothing is sealed, because the tool calls are still unanswered by design.
- The `done` relay includes `invalidates`.

- [ ] **Step 1: Write failing tests:**
  - `can_start` table: pending → ok; executing with a live lease → not_pending; executing with an expired lease → ok; completed → not_pending; past expiry → expired (even when executing).
  - Integration:
    - Approving one action streams `done`, the row is `completed`, and `invalidates` is present.
    - Two concurrent `POST /actions` with different keys: exactly one 200 stream, the other 409 `assistant.action_not_pending`.
    - Resume ReadTimeout leaves the row `executing`. At +101 s (frozen clock) re-approving succeeds, and the stub receives the same `tool_call_id`, so mcp keys repeat.
    - A partial batch (2 open, 1 decided) → 422 `assistant.batch_incomplete`.
    - A denied action → resume is called with `approved=False`, and the row is `denied` only after `done`.
    - **Mixed batch retry:** one approved and one denied, resume ReadTimeout, then both rows are `executing`. At +101 s the same decisions are re-sent, resume receives both decisions, and both rows end terminal.
    - **All-denied retry:** two denied, resume ReadTimeout, then a retry at +101 s works and the conversation isn't wedged (the next message's history passes the invariant).
    - Decision messages are stored under the actions' `turn`, and `trim_to_turns` at the 12-turn boundary keeps call and return together.
    - Approving doesn't count toward the daily cap (at 500 message turns, approval still works).
    - **Review Focus 4:** at +601 s, approving → 409 `assistant.action_expired` and no resume call.
    - The same decision key after completion replays.
- [ ] **Step 2–4:** FAIL → implement → PASS + `make check` + snapshot (drop the remaining Task 4 xfails).
- [ ] **Step 5: Commit** `feat(assistant): batch decisions with execution lease`

---

## Phase 5 — Admin UI

### Task 15: Stream client and hooks

**Files:**
- Create: `apps/admin/src/features/assistant/stream.ts`, `hooks.ts`, `stream.test.ts`, `hooks.test.tsx`
- Modify: `apps/admin/src/api/schema.d.ts` (`npm run api:types`)

**Interfaces:**
- `type AssistantEvent = {type:'tool_start', tool, label_he} | {type:'tool_end', tool, ok} | {type:'approval_required', actions: PendingAction[]} | {type:'done', text, invalidates: string[]} | {type:'error', code: string}`
- `async function* postStream(path: string, body: unknown, idempotencyKey: string, signal?: AbortSignal): AsyncGenerator<AssistantEvent>` — `fetch` POST with `Accept: text/event-stream`. It parses `event:`/`data:` frames across chunk boundaries. A non-2xx JSON problem throws `ProblemError(code)`.
- `useConversations()`, `useConversation(id)` (TanStack Query).
- `useSendMessage(conversationId)` → `{send(text, page), steps: Step[], streaming: boolean, error?: string}`. It generates the idempotency key once per send (`crypto.randomUUID()`) and reuses it on retry.
- `useDecideActions(conversationId, turn)` → `{choose(toolCallId, approved), chooseAll(approved), choices, submit(), submitting}`. With **one** card, `choose` submits at once. With **two or more**, choices can be changed freely, and nothing is sent until `submit()` (the "שלח החלטות" button, enabled once every card has a choice). `chooseAll` only fills the choices.
- `INVALIDATION: Record<string, readonly unknown[][]>` maps the tags `items`/`stock`/`documents`/`partners` to the existing query keys used in `api/hooks.ts`. It is applied on `done`.

- [ ] **Step 1: Write failing Vitest tests:**
  - The parser handles a frame split across chunks.
  - Hebrew UTF-8 split mid-character (use `TextDecoder` with `stream: true`).
  - A 409 problem → `ProblemError('assistant.turn_in_progress')`.
  - The send retry reuses the key.
  - A single card: `choose` submits immediately.
  - Two cards: deciding both doesn't submit; changing one is allowed; `submit()` sends both current choices; `submit` is disabled while a card is undecided.
  - `done` with `["stock"]` invalidates the stock keys.
- [ ] **Step 2–4:** FAIL → implement → PASS (`npm run test:vitest`, `npm run typecheck`).
- [ ] **Step 5: Commit** `feat(admin): assistant stream client and hooks`

### Task 16: Chat panel (desktop drawer, phone sheet)

**Files:**
- Create: `apps/admin/src/features/assistant/panel.tsx`, `messages.tsx`, `action-card.tsx`, `launcher.tsx`, `copy.ts`, and their `*.test.tsx`
- Modify: `apps/admin/src/components/shell.tsx` (mount `<AssistantLauncher/>` + `<AssistantPanel/>` once), `apps/admin/src/components/shortcuts.tsx` (register the toggle shortcut **Alt+J**; Ctrl+J is the browser's Downloads shortcut). Handle `e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyJ'` with `e.preventDefault()` **before** the guard that returns early on `e.altKey`, next to the Cmd/Ctrl+K branch.
- Test: `apps/admin/e2e/assistant.spec.ts` (Playwright, desktop + mobile projects, `page.route` stubs for the SSE endpoints)

**Interfaces:**
- `AssistantPanel`: desktop drawer anchored `inset-inline-end`, ≥ 380 px, stays mounted across route changes. Phone (< 768 px): full-screen sheet.
- `AssistantLauncher`: header button (desktop). On phone, a floating button positioned above the tab bar using the same offset variable the tab bar uses.
- Page context: derived from the router location (`/items/:id` → `{entity:'item', entity_id}`, `/documents/:id`, `/customers/:id`, `/suppliers/:id`).
- `ActionCard`: preview title, before → after lines via the existing `numbers`/`bidi` components, buttons `confirm_label_he` / `בטל`. When there are ≥ 2 cards: the buttons toggle the card's choice (with a visible selected state), plus "אשר הכול" / "בטל הכול" and a primary **"שלח החלטות"** button.
- `copy.ts` (exact Hebrew):
  - empty-state prompts: `"כמה יחידות יש במלאי מהפריט הזה?"`, `"מה מתחת למינימום?"`, `"תכין קבלה מהספק הרגיל לפריטים שמתחת למינימום"`
  - errors by code: `assistant.unavailable` → `"העוזר אינו זמין כרגע. שאר המערכת פועלת כרגיל."`; `assistant.model_unavailable` → `"המודל המקומי אינו פועל. הפעילו את Ollama ונסו שוב."`; `assistant.action_expired` → `"פג תוקף הפעולה. בקשו שוב."`; `assistant.daily_limit` → `"הגעתם למכסת השיחות היומית."`
  - loading: `"המודל נטען… (בפעם הראשונה זה עשוי לקחת עד 20 שניות)"` shown when no event arrives within 3 s.
  - superseded card label: `"בוטל — נשלחה הודעה חדשה"`.

- [ ] **Step 1: Write failing tests:**
  - Vitest: the empty state shows 3 prompts; steps render `label_he` live; a card shows before/after; "אשר הכול" and "שלח החלטות" appear only with ≥ 2 cards; Alt+J toggles the panel and Ctrl+J does not; the loading text appears after 3 s without events; each error code maps to its copy.
  - Playwright, desktop: open with Alt+J, send, approve the card, then the item page's stock refreshes (stubbed GET returns the new value).
  - Playwright, mobile (375×812): the launcher's bounding box doesn't overlap the last list row's actions on `/items` scrolled to the end (reuse the loop's assertion helper); the sheet is full screen; axe has no violations.
- [ ] **Step 2–4:** FAIL → implement → PASS (`npm run test:vitest`, `npm run test:e2e -- assistant`, `npm run typecheck`).
- [ ] **Step 5: Commit** `feat(admin): assistant chat panel`

---

## Phase 6 — Running it together

### Task 17: Compose, CI, failure tests, docs

**Files:**
- Modify: `compose.yaml`
  - add `ai-service` (build `./ai-service`, env `AI_MODE=${AI_MODE:-test}`, internal only)
  - add `mcp-server` (build `./mcp-server`, `BACKEND_URL=http://api:8000`, internal only)
  - give the `api` env `AI_SERVICE_URL`
  - add `extra_hosts: ["host.docker.internal:host-gateway"]` on ai-service
  - `healthcheck` on both new services. ai-service: `GET /health`. mcp-server: add `@mcp.custom_route("/health")` returning `{"status":"ok"}` (Task 5) and probe it. Both use `interval: 5s, retries: 20`. `api` does **not** `depends_on` them (outage independence).
- Modify: `backend/Makefile` `up` → `$(COMPOSE) up -d --build --wait api ai-service mcp-server`, so `make up` starts the whole stack and `--wait` uses the new healthchecks. Update the README targets table.
  - **Secrets:** only `api` keeps `env_file: ./backend/.env`. `ai-service` and `mcp-server` get **no** `env_file`; they receive only what they need through `environment:` interpolation from the compose `--env-file` (`backend/.env`), so they never see `DATABASE_URL`, `POSTGRES_PASSWORD` or `ASSISTANT_TOKEN_SECRET`:
    - `ai-service`: `AI_SERVICE_SECRET: ${AI_SERVICE_SECRET}`, `PREVIEW_SECRET: ${PREVIEW_SECRET}`, `AI_MODE`, `OLLAMA_URL`, `CHAT_MODEL`, `CHAT_THINK`.
    - `mcp-server`: `PREVIEW_SECRET: ${PREVIEW_SECRET}`, `BACKEND_URL`.
    - `ASSISTANT_TOKEN_SECRET` stays with `api` only; mcp-server never verifies tokens, the backend does.
    - The three secrets are documented in `backend/.env.example`; `make env-check` fails if any is empty.
    - Test: `docker compose config` output for ai-service/mcp-server contains none of `DATABASE_URL`, `POSTGRES_PASSWORD`, `ASSISTANT_TOKEN_SECRET` (asserted in `stack_smoke.py`).
- Modify: `.github/workflows/ci.yml` (jobs `ai-service` and `mcp-server` running `make check`; job `stack-smoke` running compose with `AI_MODE=test` + `scripts/stack_smoke.py`)
- Create: `scripts/stack_smoke.py` (repo root)
- Create: `backend/tests/integration/test_assistant_outage.py`
- Modify: root `README.md`, `backend/README.md`, `docs/specs/backlog.md`, `docs/specs/backend-requirements.md` (mark FR-AI-02/03/04/05, IF-AI-01 extract, QA-AI-04 as replaced; FR-AI-08 → turn cap; FR-AI-09 deferred to cloud), `docs/design/03-backend.md` (§2/§8 rule relaxed), `docs/specs/ex1-backend-spec.md` Appendix C already done
- Create: `docs/runbook-assistant.md` — `ollama pull qwen3:8b`, `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_KEEP_ALIVE`, switching `AI_MODE=real`, symptoms → fixes for each error code

**Interfaces:**
- In `AI_MODE=test` the ai-service uses a scripted `FunctionModel`: "כמה" → calls `search_items` then answers; "הוסף" → calls `adjust_stock(delta="1")`. This lets the stack smoke test exercise the real backend ↔ ai-service ↔ mcp-server path without Ollama.
- `stack_smoke.py`: `make up` + seed. It creates a conversation, sends "הוסף 1", approves the card, then asserts stock went up by 1. It re-approves with the same key and asserts no double post. It then stops `mcp-server`, sends a message → expects an error event, and checks `GET /items` is still 200.

- [ ] **Step 1: Write failing tests:**
  - `test_assistant_outage.py` (backend, stub client that raises ConnectError): CRUD and posting work with the AI client failing; `/readyz` stays 200 and reports `ai_service: down`; the 6th message hits the open breaker without calling the stub.
  - The stack smoke script as above.
- [ ] **Step 2–4:** FAIL → implement → PASS: `make check` in all three services; `python scripts/stack_smoke.py` locally with Docker.
- [ ] **Step 5: Commit** `feat(ex3): compose, CI, outage tests and assistant runbook`

### Task 18: Evaluation set and results

**Files:**
- Create: `ai-service/evals/cases.yaml` (≥ 30 cases), `ai-service/evals/run.py`, `ai-service/evals/README.md`, `ai-service/evals/results/.gitkeep`
- Modify: `ai-service/Makefile` (`eval` target), root `README.md` (how to run, link to the latest results)

**Interfaces:**
- Case schema (Pydantic, validated on load): `{id, lang: he|en, kind: read|write|ambiguous|multistep, prompt, page?: PageContext, expect: {tools?: [{name, args_subset}], answer_contains?: [str], asks_clarification?: bool, writes_without_approval: 0}}`. Cases use seed data names from `backend/app/seed/data/*.yaml`.
- Case mix: 12 read, 10 write, 4 ambiguous, 4 multi-step; 26 Hebrew, 4 English.
- `run.py --model qwen3:8b --think off|on --stack http://localhost:8005`:
  - Each case runs through the backend's real `/assistant` API (full stack, `AI_MODE=real`). Write cases are approved automatically and then checked.
  - **State isolation:** the DB is reset to the seed before each of the four runs and before every write or multi-step case. `run.py --reset-cmd "make -C backend reseed"` calls a new backend target, `reseed`, that truncates tenant data and re-runs the seed against the compose DB; add it to the Makefile help and README. Read cases run on the fresh seed without resets between them. Every case starts from identical data across models, so comparisons stay valid.
  - It records per case: pass/fail per expectation, tool calls seen, latency.
  - It writes `evals/results/{date}-{model}-{think}.json` and a markdown summary: date, model, think, prompt_version, `real` label, pass rates per kind, p50/p95 latency.
  - It also writes a `deterministic` run with `AI_MODE=test` to prove the harness works in CI (`make eval-test`, no Ollama).
- Targets: ≥ 90 % correct tool+args on write cases; p50 ≤ 20 s; zero writes without approval. After the 4 real runs (8b/14b × think off/on), set the defaults in `ai-service/app/settings.py` to the best one and record the choice in `evals/README.md`.

- [ ] **Step 1: Write a failing test** `ai-service/tests/test_eval_cases.py`: all cases load and validate; the counts per kind and language match the mix above; every referenced seed name exists in the seed YAML.
- [ ] **Step 2–3:** FAIL → write the cases and the runner → PASS; `make eval-test` produces a deterministic results file.
- [ ] **Step 4:** With Ollama running locally, `make eval MODEL=qwen3:8b THINK=off` (and the other three combinations); commit the four result files and the chosen defaults.
- [ ] **Step 5: Commit** `feat(ai-service): evaluation set and recorded results`

---

## Notes for the executor

- **Plan-level deviation from the spec (§7):** the spec says mcp-server tools are "tested against the real backend ASGI app + Postgres". mcp-server is a separate project and cannot import the backend's test fixtures, so its unit tests use `httpx.MockTransport`, and the real-backend path is covered end to end by `scripts/stack_smoke.py` in CI (Task 17). Log this in `docs/specs/backlog.md` in Task 17.
- Any change to an ai-service schema means updating the ai-service snapshot and the backend mirror in the same commit; the contract test (Task 12) fails if you forget one.
- Pydantic AI and FastMCP APIs move quickly. If a name in this plan (`approval_required`, `process_tool_call`, `custom_route`, `get_http_headers`, `OllamaProvider`) differs in the locked version, use the locked version's equivalent and keep the behaviour the tests pin.
