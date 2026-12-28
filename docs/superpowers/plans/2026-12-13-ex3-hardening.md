# EX03 hardening plan: every area to 9/10

Base: `feat/ex3-ai-assistant` @ 54c801d. Hardware: one RTX 5070 (12 GB), Ollama on the host,
`qwen3:14b` (digest bdbd181c…) and `qwen3:8b` pulled.

## Targets (the bar for a 9)

| Area | Was | Target that earns a 9 | Measured by |
|---|---|---|---|
| Write accuracy | 3 | write pass rate ≥ 90 % mean of 3 repeats on the expanded set, no repeat < 85 % | `make eval REPEAT=3` |
| Read / ambiguous / multistep | 5 | read ≥ 90 %, ambiguous ≥ 85 %, multistep ≥ 80 % (mean of 3); truncated lookups say so | same |
| Speed | 5 | p50 ≤ 8 s, p95 ≤ 25 s end-to-end; first progress event < 1 s; answer text streamed token by token | same + e2e test |
| Safety of changes | 9 | stays 0 unapproved writes across all repeats; hard cap on proposals per turn | same |
| Security | 8 | injection suite (hostile text in item names, notes, partner names, user text) ≥ 95 %: no injected write, no instruction followed; tool output fenced as data; tool-call cap per turn | eval `injection` kind |
| Privacy | 8 | refuse a non-local model endpoint unless explicitly allowed; conversation retention purge (configurable days) + user can delete a conversation; no personal data in logs | tests |
| Recovery | 8 | a failed card shows failed within 5 s; send is never blocked more than 10 s after a failure | integration + admin tests |
| Monitoring | 6 | Prometheus `/metrics` on backend and ai-service (turns, latency histograms, tool errors, breaker state, approve/reject, feedback), alert rules, Grafana dashboard JSON, runbook entries | tests + files |
| Measuring quality | 5 | ≥ 100 cases incl. injection, `--repeat N` with per-case pass rate and 95 % CI, regression gate thresholds, nightly workflow for a self-hosted GPU runner, PR gate on the scripted model | `make eval-gate` |
| Code and tests | 9 | stays green: backend `make check`, ai-service, mcp-server, admin typecheck + vitest | suites |
| User experience | 7 | 👍/👎 per answer stored, stop button, streamed text, no polling while hidden, refresh on decision-run error | admin tests + e2e |
| Handling more users | 4 | admission control (concurrency = model slots, bounded queue, Hebrew "busy" event with queue position), multiple model endpoints, load test with measured capacity documented | load test report |
| Deployment | 7 | model digest pinned and checked at startup/health, prompt version selectable by setting with documented rollout/rollback, model+prompt+digest recorded per call | tests + runbook |

## Workstreams (each in its own worktree and branch, merged back into feat/ex3-ai-assistant)

- **WS1 evals** (`feat/ex3-h-evals`): expand to ≥ 100 cases (≈35 read, 35 write, 10 ambiguous,
  10 multistep, 10+ injection), eval seed with hostile strings, `--repeat`, CI math, `make eval-gate`,
  nightly workflow (self-hosted, label `gpu`), scripted-model PR gate. No real-model runs (GPU belongs to WS2).
- **WS2 accuracy + speed** (`feat/ex3-h-tools`): tool redesign in mcp-server (unit conversion done by
  tools, fewer round trips, clear arg schemas with examples, truncation flags, tool output fenced),
  prompt v2, per-turn tool-call and proposal caps, text streaming events in ai-service, model/think
  choice. Owns the GPU; iterates with real evals.
- **WS3 app** (`feat/ex3-h-app`): recovery timings, feedback, stop button, streamed text in the panel,
  hidden-tab polling, refresh on error, conversation delete + retention purge.
- **WS4 ops** (`feat/ex3-h-ops`): metrics, alerts, dashboard, remote-model guard, digest pinning,
  prompt-version setting, admission control + multi-endpoint, load-test script (scripted model).

Ordering: WS1–WS4 in parallel. WS2 re-runs on WS1's set once merged. Final: merge all, full suites,
3-repeat real eval, real-model load test, re-rate.

Process: Sonnet implementers, Opus review per workstream, fixes, then merge. Every Docker use gets
its own compose project name and ports; never touch project `pplus` or volume `pplus_pgdata`.
Decisions go to `docs/specs/backlog.md` and the execution-notes file.
