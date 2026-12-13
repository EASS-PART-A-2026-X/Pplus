# Assistant capacity

How many people can use the assistant at once, how to measure it, and the model to plan with.
Numbers below come from the **scripted model** (no GPU, 1 s artificial delay per model response, two
responses per turn, so one turn is about 2.06 s). They prove the admission control, the queue and the
plumbing, **not** model speed: the real-model rows are empty on purpose and are filled by the final
verification run.

## Measuring

`scripts/load_test.py` drives N concurrent users through the backend's assistant API (one conversation
each, one read-only question after another for `--duration` seconds) and prints throughput, latency
p50/p95/p99 and time to first event of completed turns, the share of turns that waited in the model
queue (`queued`), were turned away (`assistant.busy`) or failed.

```bash
# scripted model, private compose project `pplus-load` (never `pplus`), removes itself afterwards
python scripts/load_test.py --stack --users 1,5,20,50 --duration 30 --delay-ms 1000 --slots 1
python scripts/load_test.py --stack --users 1,5,20,50 --duration 30 --delay-ms 1000 --slots 4 --queue-max 16

# REAL MODEL (not run yet; needs the GPU and Ollama on the host, nothing else using them)
python scripts/load_test.py --stack --real --users 1,2,4,8 --duration 120 --slots 1
```

`--real` starts the ai-service with `AI_MODE=real` (host Ollama, `CHAT_MODEL`); run it alone on the machine,
with the model already pulled, and at user counts around the expected capacity.

## Results (scripted model, 1 s per model response, 30 s per user count; 20 and 50 users on the default database pool)

`busy` is the share of **attempts**; a refused user retries after 1 s, so heavy overload inflates the attempt count.
`queued` is the share of turns that were told `queued {position}` at least once. Queue wait is 30 s at most.

### 1 slot, queue length 8 (defaults)

| users | completed | turns/min | p50 s | p95 s | p99 s | 1st event p95 s | queued | busy | errors |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 15 | 28.7 | 2.06 | 2.12 | 2.22 | 1.07 | 0 | 0 | 0 |
| 5 | 19 | 29.4 | 10.17 | 10.27 | 10.27 | 0.16 | 0.95 | 0 | 0 |
| 20 | 23 | 29.0 | 18.30 | 18.42 | 18.69 | 0.22 | 0.07 | 0.93 | 0 |
| 50 | 23 | 29.1 | 18.50 | 18.57 | 18.60 | 0.26 | 0.02 | 0.98 | 0 |

### 4 slots, queue length 16

| users | completed | turns/min | p50 s | p95 s | p99 s | 1st event p95 s | queued | busy | errors |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 15 | 28.7 | 2.06 | 2.11 | 2.21 | 1.06 | 0 | 0 | 0 |
| 5 | 61 | 111.8 | 2.09 | 3.99 | 4.07 | 1.06 | 0.62 | 0 | 0 |
| 20 | 76 | 114.7 | 10.19 | 10.40 | 10.67 | 0.48 | 0.95 | 0 | 0 |
| 50 | 76 | 115.2 | 10.31 | 10.42 | 10.51 | 0.53 | 0.08 | 0.92 | 0 |

What it shows:

- Throughput is flat at `slots / turn time` (about 29 turns/min per slot at 2.06 s) from the moment the slots are full; more users only add waiting.
- Latency of a completed turn is `turn time x (waiting turns / slots + 1)`: 5 users on 1 slot wait ~8 s, a full queue of 8 plus the running one waits ~18 s (the wait is capped by `QUEUE_MAX_WAIT_SECONDS`, 30 s).
- Past `slots + queue length` users the surplus gets `assistant.busy` at once (no hanging) and the running turns are unaffected; the error rate stays 0 (busy is a refusal, not a failure).
- The first event arrives in well under a second for queued turns (the `queued` event), so the panel never looks dead.

## Capacity model

```
turn_time      = model_calls_per_turn x seconds_per_model_call + tool_time      (scripted: 2 x 1 s)
per-slot rate  = 60 / turn_time                         turns per minute (scripted: 29)
capacity       = slots x endpoints x per-slot rate      turns per minute
users served   = capacity x think_time_factor           (a person asks about once a minute when active:
                                                         about `capacity` simultaneously active users)
max wait       = turn_time x ceil(queue_length / (slots x endpoints))   <= QUEUE_MAX_WAIT_SECONDS (30 s)
admitted at once = slots x endpoints + QUEUE_MAX_LENGTH
```

Plan with the real numbers once they exist: measure `turn_time` for the read question set (p50 and p95 from
`make eval`), set `MODEL_SLOTS_PER_ENDPOINT` to what the GPU really runs in parallel (usually 1 for a 14B model; check
`OLLAMA_NUM_PARALLEL` and memory), add endpoints before raising the queue, and keep
`QUEUE_MAX_LENGTH x turn_time / slots` below `QUEUE_MAX_WAIT_SECONDS`, otherwise users wait until `assistant.busy` anyway.

| model | slots x endpoints | turn p50 / p95 s | turns/min per slot | capacity turns/min | status |
|---|---|---|---|---|---|
| scripted (1 s calls) | 1 x 1 | 2.06 / 2.12 | 29 | 29 | measured |
| scripted (1 s calls) | 4 x 1 | 2.06 / 2.11 | 29 | 116 | measured |
| qwen3:14b, think on | 1 x 1 | _to fill_ | _to fill_ | _to fill_ | real run pending |
| qwen3:14b, think off | 1 x 1 | _to fill_ | _to fill_ | _to fill_ | real run pending |
| qwen3:8b | 1 x 1 | _to fill_ | _to fill_ | _to fill_ | real run pending |

## Finding (fixed): keyed requests starved the database pool

The first run at 20 users failed at setup: `POST /assistant/conversations` answered 500 after 30 s
(`QueuePool limit of size 5 overflow 10 reached`). Mechanism: FastAPI opened the request's transaction
(`UowDep`, connection 1, idle for the whole handler) and then the idempotency dependency opened a second
transaction for the key claim (connection 2). Each keyed request needed two connections in a nested order, so
once about `pool_size + max_overflow` (15) keyed requests were in flight at the same moment every one of them waited
for a second connection that nothing would release, and all failed after the 30 s pool timeout. It affected every
mutating endpoint, not only the assistant.

Fixed in this branch: the claim now lives in the request's own transaction (claim, effect and stored response
commit or roll back together; a transaction-scoped advisory lock answers a concurrent duplicate with 409 at once),
so a keyed request holds one connection. Test: 40 concurrent keyed requests on the default pool (5 + 10) all
succeed, and a concurrent same-key burst creates exactly one conversation. The tables above for 20 and 50 users were
re-measured on the **default pool** after the fix (the earlier runs needed `DB_POOL_SIZE=60`); the numbers did not
change (29.0 and 29.1 turns/min on 1 slot, 114.7 and 115.2 on 4 slots).

## Notes

- Token counts in `ai_call` and the per-turn metrics come from Ollama's usage in the OpenAI-compatible stream; check
  they are non-zero in the real run.
- The queue wait counts inside the 90 s turn budget; see the runbook ("Scaling the model").
