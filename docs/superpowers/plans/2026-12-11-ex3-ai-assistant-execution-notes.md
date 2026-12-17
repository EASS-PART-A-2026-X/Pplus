# EX3 AI assistant — execution notes

Decisions taken during subagent-driven execution of `2026-12-11-ex3-ai-assistant.md` (controller rulings, parked findings) and every deferred minor finding. Review and rework anything that looks wrong.

## Rulings

- Rulings:
- Ruling R4: user asked "do what you can in parallel" — run three independent tracks concurrently: backend (T1-4) in main checkout, mcp-server (T5-8) and ai-service (T9-11) each in an isolated worktree branched from 1cefa14; merge each reviewed track into feat/ex3-ai-assistant. Tracks touch disjoint dirs (backend/, mcp-server/, ai-service/) — cost if wrong: merge conflicts in shared files (README/CI), resolved at merge.
- Task 5: Ruling R5: brief's 'harness rejects GET /stock/balances' is a plan error — the endpoint exists in the snapshot (round-2 review misread); implementer's substitute negative tests stand — cost if wrong: none
- Task 9: Ruling R6: message builders take an optional `at` datetime (deterministic fixtures); backend mirror (Task 12) must call with the same fixed timestamps — cost: none
- Task 9: Ruling R7: `make eval` stub exits 1 until Task 18 — plan-sequenced
- Ruling R8: Task 6 strengthens the conformance harness: jsonschema FormatChecker (uuid, date-time), required query params, and required Idempotency-Key header on mutating ops — reviewer minor #3, load-bearing for Tasks 6-8 — cost: small
- Task 10: Ruling R9: locked pydantic-ai uses MCPToolset + httpx2 client and tool_def.annotations.read_only — accept locked equivalents (plan's notes allow); R3 amended: ai-service dev fastmcp = 4.2.5 (pulled by pydantic-ai), mcp-server stays 2.14.7 — cost: test stub version differs from production server; stack smoke (Task 17) covers the real pairing
- Ruling R10: Task 7 adds `tzdata` to mcp-server runtime deps and attaches `components` when validating query param schemas in the harness (Task 6 minors 2,3; load-bearing for runtime + later params) — cost: small
- Task 10: review 1 — Important: shared httpx2 client accumulates fastmcp response hooks per run (leak + cross-run session_id); concurrency/isolation tests can pass sequentially (plan-mandated test strengthened — Ruling: strengthen, aligns with plan intent); cross-user test can pass vacuously
- Task 10: Ruling R11: promote minor 4 (approved write without exec entry must fail closed) and minor 5 (pin fastmcp>=4.2 dev) into fix round 1 — security anti-goal / correctness of lock — cost: small
- Task 10: Ruling R12: "≤8 tool calls per turn" = per agent run; a deferred turn's resume gets its own budget (plan's UsageLimits is per run) — cost if wrong: up to 16 calls in an approval turn
- Task 10: Ruling R13: Task 11 must set PYDANTIC_AI_NO_VERSION_CHECK=1 and disable the banner (no outbound calls from the service) — carry into Task 11 dispatch
- Task 7: Ruling R14: reverse_document returns the reversal's own id+number plus `reversed_document_id` = original — the model needs both — cost: none
- Ruling R15: Task 11 carries Task 10 re-review notes: build_mcp per-run client gets explicit timeout (≥ turn_timeout_seconds) and trust_env=False; one long-lived shared transport owned by the app, closed at shutdown, per-run client aclose() in finally; UnexpectedModelBehavior/ModelRetry exhaustion → ErrorEvent (no crash); R13 env vars; cap PageContext.route length (e.g. 200) before it reaches instructions
- Ruling R16: `backend.unavailable` is an mcp-server tool-result code, not a backend HTTP problem code → no Appendix C entry; document it in mcp-server README — cost: none
- Ruling R17: Task 8 also sets invalidates to ["stock","documents"] on the uncertain path when the failure happened at the post step (post may have committed) — cost: one extra refetch
- Task 2: Ruling R18: accept deviations — require_assistant_scope in app/api/deps.py (import-linter forbids modules→api), signature (request, settings) resolving principal only when a pda1 bearer is present (keeps /health,/readyz DB-free), path matching on compiled templates (FastAPI 0.162 router-relative route.path), probe router carries the dep in test — cost: none
- Ruling R19: Task 3 also adds the inactive-token-user 401 test and logs R18 deviations in docs/specs/backlog.md (CLAUDE.md requires deviation logging) — cost: small
- Task 8: Ruling R20: promote minors 3 (InvalidOperation → 500; broad except hides bugs) and 5 (first-page-only lookups → false not_found; use GET by id) into fix round 1 — correctness of the card — cost: small
- Task 11: Ruling R21: promote minors 3 (OllamaProvider default AsyncOpenAI max_retries=2/600s/trust_env → explicit client max_retries=0, trust_env=False) and 4 (TimeoutError anywhere in cause chain → turn_limit misclassifies connect timeouts) into fix round 1 — correctness of error mapping/budget — cost: small
- Task 11: Ruling R22: preview-retry cap is per agent run (a resume gets its own single retry), consistent with R12 — cost if wrong: one extra model call
- Ruling R23: one follow-up polish on mcp-server previews (Task 8b) for re-review minors #1 (create_item display_uom must be the base unit/own units; weight units rejected on lines), #2 (inactive reasons rejected), #3 (quote uom code in URL path) — #3 bypasses the validation, #1/#2 let a card pass for a failing write — cost: one small reviewed commit
- Task 3: Ruling R24: Step 0's purpose (confirm Task 2 green) is satisfied by Task 3's final full make check (1009 passed) at a superset HEAD — not re-run — cost: none
- Task 3: Ruling R25: promote minors 3/4 (real CHECK rejection tests for via, turn.kind, pending status/decision, ai_call.outcome — Tasks 13-14 rely on them), 6 (ORM FK names match migration), 7 (index ai_call.conversation_id), 8 (log FK choices in backlog) into fix round 1 — migration can't be edited after merge — cost: small
- Task 3: Ruling R26: the dropped ck_assistant_turn_status case is restored by Task 4's implementer (one parametrize line, same checkout, next task) instead of a separate round — cost: none
- Task 12: Ruling R27: fix may add an ai-service test that writes/checks `ai-service/tests/fixtures/event_schemas.json` ({name: model_json_schema()}) — the only way to publish SSE event schemas; backend contract test extends to all 14 models — cost: small cross-project test change
- Task 12: Ruling R28: promote minors 1 (probe ownership token), 2 (explicit `yielded` guard before retry), 3 (docstring: read timeout is per-read; Task 13 enforces turn budget), 5 (log deviations in backlog) into fix round 1 — breaker correctness — cost: small
- Ruling R29: split Task 17 → 17a now (compose services+healthchecks+secrets env wiring, backend Makefile `up`, CI jobs for ai-service/mcp-server make check, runbook, backlog/requirements/03-backend doc updates) and 17b after Task 14 (stack_smoke.py, outage tests, AI_MODE=test scripted model in ai-service). Split Task 18 → 18a now (cases.yaml, case schema + loader test, evals README) and 18b after 17b (run.py, make eval/eval-test, reseed target, real runs). 17a+18a run in worktree ex3-infra (branch ex3-infra from e03b94b) in parallel with Task 13 — disjoint files except root README (merge resolves) — cost: possible README merge conflict
- Ruling R30 (Task 13 I1, plan defect): a new message (and a new decision batch) is refused with 409 assistant.turn_in_progress while any action in the conversation is `executing` with executing_until > now; test asserts history invariant on that path — implemented in Task 14 — cost: user waits ≤100 s after a failed decision before typing
- Ruling R31: Task 15 runs in worktree ex3-admin (from 02d139c) in parallel with Task 14; /actions request/response types declared locally from the plan contract until Task 14's snapshot lands, then swapped to generated types at merge — cost: one small follow-up
- Ruling R32: Task 14 implementer first commits `ci(ex3): new service jobs follow the workflow guards` — make the ai-service/mcp-server CI jobs comply (needs: lock-check; uv sync --frozen; cache key hashes the lock) and update test_jobs_present / test_services_and_profile expected sets to include the new jobs/services; full make check green; then Task 14 — cost: one extra commit
- Ruling R33: ApprovalRequired gains `results: list[ToolResult] = []` (ai-service schema + runner fills it for tools executed in the resumed run; event_schemas.json regenerated; backend mirror + contract test updated) so a decision turn ending in new cards still resolves approved rows — cost: cross-project contract change
- Ruling R34: check order in start_decisions: action-state checks (expired / not_pending / batch_incomplete) before the live-turn check, so two concurrent batches yield action_not_pending; a live message turn still yields turn_in_progress — cost: none
- Ruling R35: Task 16 exposes the shared per-conversation in-flight state to the panel (cards/input disabled while any turn streams) and fixes c7/c8 test guard cleanup (export test-only guards reset in afterEach); assistant.turn_in_progress gets Hebrew copy — cost: small
- Ruling R36: PendingActionOut gains turn (sent to Task 14 implementer); Task 16 then uses card.turn only
- Ruling R37: backend fix round 1 = I3 (open_actions <= now + test at exactly +100 s); detail returns open_actions-semantics rows (pending, executing incl. leased) with PendingActionOut.decision + executing_until; pin "same key after failed batch → replays error; new key after lapse → runs"; minor 4 (CI guard ties glob to job working-directory), 5 (different decision set under used key → idempotency.mismatch), 6 (docs: retry after crash ≈120 s), 8 (trim test at configured boundary, drop tautology). Admin side (rotate key after server error; cards = pending + lapsed-executing prefilled from decision; leased shown disabled "running") goes into Task 16b — cost: two coordinated changes
- Ruling R38: final fix (#2) — approved rows that lapse/expire with unknown outcome become status `failed` with outcome {"unknown": true}, history return "הסטטוס לא ידוע: ייתכן שהפעולה בוצעה. בדקו בכלי קריאה לפני שחוזרים עליה." (no migration); card shows "לא ידוע אם בוצע"; expired lapsed cards not offered for resend; ErrorEvent gains `results` so executed writes settle honestly — cost: contract change ai-service+backend mirror+fixture
- Ruling R39: #3 — ApprovalRequired gains `invalidates` (ai-service, mirror, fixture), relayed via StreamApprovalRequired, applied in admin
- Ruling R40: minors 5 (wire ASSISTANT_LEASE_SECONDS and validate lease > ai_service_timeout_seconds), 6-9, 10 (add admin vitest job to CI, keep guard tests green), 11, 12 (validate history before streaming → 422) included in the single fix wave
- Ruling R41: no admin CI job added — .github/workflows/frontend-ci.yml already runs admin typecheck/vitest (+e2e on PRs); a duplicate in ci.yml would add nothing — cost: none
- Final: parked — backlog wording on partial-settle batch is wrong — Ruling: real, doc-only, deferred to follow-up
- Final: parked — no test for partial-settle resend (relies on pydantic-ai 'skip') — Ruling: real, deferred; behaviour verified by reading source
- Final: parked — no conversation refresh on decision-run error event (card shows executing up to ~100 s) — Ruling: real UX gap, deferred

## Deferred minors

- Task 1: minor (deferred): assistant_token_ttl_seconds has no lower bound (gt=0)
- Task 1: minor (deferred): test file duplicates _b64/_unb64/_sign helpers (drift risk)
- Task 5: minor (deferred): PORT setting documented but unused (Dockerfile/make dev hardcode 8200)
- Task 5: minor (deferred): harness KeyError on non-JSON requestBody op
- Task 5: minor (deferred): _parse_context accepts non-int versions; partial ctx silently None
- Task 5: minor (deferred): 2xx non-JSON body raises JSONDecodeError not BackendError
- Task 5: minor (deferred): shared httpx client never closed; test _seen monkeypatch hack
- Task 5: minor (deferred): TestClient deprecation warning in test output; no .gitattributes for mcp-server
- Task 5: minor (deferred): Settings env_file=".env" can leak into tests
- Task 9: minor (deferred): test_defaults skips ollama_url/mcp_url/mcp_preview_url/chat_think/provider
- Task 9: minor (deferred): pydantic-ai lower bound >=1.0 vs fixtures tied to resolved major — raise pin or document
- Task 9: minor (deferred): superseded_return `at` optional while others required
- Task 9: minor (deferred): openapi-snapshot needs PYTHONUTF8=1 on Windows
- Task 9: minor (deferred): test_entrypoint may read a local ai-service/.env; doesn't pin CMD strings
- Task 6: minor (deferred): Review Focus 1 test lacks RTL mark/geresh/ASCII quote cases
- Task 6: minor (deferred): custom date-time checker looser than RFC 3339
- Task 6: minor (deferred): list_moves/search_documents lack has_more; today_summary returns up to 200 drafts
- Task 6: minor (deferred): compact_stock.locations / explain.arithmetic / reservations passed through unprojected, untested shapes
- Task 6: minor (deferred): document_receipt.json fixture inconsistent (draft with posted_at)
- Task 10: minor (deferred): PageContext.route unbounded in instructions (cap length) — carry to Task 11
- Task 10: minor (deferred): prompt phrase "באותה שיחה-תור" awkward; test helper uses str/dict round-trip instead of args_as_dict()
- Task 7: minor (deferred): PLR0917 ignored globally (prefer keyword-only/per-file)
- Task 7: minor (deferred): update_item explicit nulls reach backend; ItemPatch subset undocumented; lead_time_days not checked >=0
- Task 7: minor (deferred): loose "finite" assertion in invalid-args test; harness doesn't coerce $ref query params
- Task 10: minor (deferred): multi-user overlap check timing-dependent; transport-survival test uses ASGITransport only
- Task 7: minor (deferred): empty 2xx body from rules → AttributeError bypasses partial-failure; timeout on step-0 create gives raw tool error
- Task 2: minor (deferred): no WWW-Authenticate header on 401; match on route.path_format later; Appendix C row order; malformed JSON reported before scope 403
- Task 8: minor (deferred): stat missing defaults on_hand "0"; tenant-wide on_hand vs per-location; transfer from==to accepted; display_uom_code omitted; True/False shown; precision inconsistent; validate_lines twice; README missing 401/403 codes
- Task 11: minor (deferred): _stream_tools typed Any and reaches into run.ctx.deps.tool_manager; no disconnect-cancels-producer test; __import__ in test; shared transport created outside lifespan
- Task 11: minor (deferred): UsageLimitExceeded matched only top-level; misleading ollama_url in connect-timeout test; test name contradicts assertion
- Task 8: minor (deferred): loose mock bodies in preview tests; backend malformed replies → 500
- Task 11: minor (deferred): lifespan closes clients sequentially without protection; Ollama client built even in ai_mode=test
- Task 3: minor (deferred): no 0012→0011 targeted downgrade test; R19 test mutates shared seeded user
- Task 4: minor (deferred): stream-code tests sync in integration module (need PG); test_errors.py hard-codes stream set; conversation_not_found raised as bare AppError in fixture
- Task 4: minor (deferred): Task 4 backlog entries sit under the 0012 FK heading
- Task 12: minor (deferred): breaker clock whole seconds (open window up to 1 s short)
- Task 12: minor (deferred): real-socket timeout tests have 0.5 s margins (widen to 0.2/2.0); allow() compat path; schema compare couples pydantic versions
- Task 13: minor (deferred): M2 gzip integration test vacuous on Starlette 1.10; M3 failed finish_turn blocks conversation ~120 s; M4 shutdown unbounded; M5 relay edge leaks; M6 supersede assumes only action rows are unanswered calls; M7 replay quirks (page ignored, stale cards, seal timestamp); M8 loads full conversation; M9 openapi_examples reformat, typo
- Task 15: minor (deferred): stale choices entries after new cards; cast in toDecisions
- Task 16: minor (deferred): duplicate assistantEver state; numbers component unused (preview strings preformatted?)
- Task 14: minor (deferred): Turn.user_text holds decision fingerprint for kind='decision' (add model comment — folded into 17b); test module coupling prompts_of; CI test hardcodes len(jobs)-1
- Task 16b: minor (deferred): lapsed card past expires_at still offered (server returns action_expired)
- Task 16b: minor (deferred): polling continues while panel hidden; polling never ends for a lapsed untouched card; lapse check vulnerable to client-ahead clock skew (add margin)
- Task 18b: minor (deferred): re-scored stored runs rely on create rule not snapshot; bare "?" counts as clarification; repeated expected creates not flagged; read-09 truncated output on 14b-on (model, cause unknown)

## Carry-overs noted during execution

- Note for Task 17: CI must run ai-service `make check` (event_schemas.json drift guard) — carry
- Carry to 18b: pin uom_code on base-unit any-of alternatives (write-04/05); min_length on answer any-of groups; README line for any_of tools; multi-01 search_partners query; _literals single-value parse
- Carry to Task 14: M1 real-client ReadTimeout → ai_call.outcome timeout test
- Carry to admin follow-up after Task 14 (Task 16b): swap local /actions + turn types to generated (R31/R36), drop TODO(R36) fallback; combined FAB+bulk-bar rule with e2e; iOS focus fallback to launcher when opener is body; guard empty-draft retry; repeated step label announce; rename open_
