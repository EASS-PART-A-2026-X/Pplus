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

## Results (scripted model, 1 s per model response, 30 s per user count)

`busy` is the share of **attempts**; a refused user retries after 1 s, so heavy overload inflates the attempt count.
`queued` is the share of turns that were told `queued {position}` at least once. Queue wait is 30 s at most.

### 1 slot, queue length 8 (defaults)

| users | completed | turns/min | p50 s | p95 s | p99 s | 1st event p95 s | queued | busy | errors |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 15 | 28.7 | 2.06 | 2.12 | 2.22 | 1.07 | 0 | 0 | 0 |
| 5 | 19 | 29.4 | 10.17 | 10.27 | 10.27 | 0.16 | 0.95 | 0 | 0 |
| 20 | 23 | 29.3 | 18.34 | 18.39 | 18.48 | 0.14 | 0.06 | 0.93 | 0 |
| 50 | 23 | 28.9 | 18.41 | 18.58 | 18.77 | 0.30 | 0.02 | 0.98 | 0 |

### 4 slots, queue length 16

| users | completed | turns/min | p50 s | p95 s | p99 s | 1st event p95 s | queued | busy | errors |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 15 | 28.7 | 2.06 | 2.11 | 2.21 | 1.06 | 0 | 0 | 0 |
| 5 | 61 | 111.8 | 2.09 | 3.99 | 4.07 | 1.06 | 0.62 | 0 | 0 |
| 20 | 76 | 116.3 | 10.17 | 10.29 | 10.38 | 0.42 | 0.95 | 0 | 0 |
| 50 | 76 | 114.2 | 10.28 | 10.44 | 10.83 | 0.65 | 0.08 | 0.92 | 0 |

What it shows:

- Throughput is flat at `slots / turn time` (about 29 turns/min per slot at 2.06 s) from the moment the slots are full; more users only add waiting.
- Latency of a completed turn is `turn time x (waiting turns / slots + 1)`: 5 users on 1 slot wait ~8 s, a full queue of 8 plus the running one waits ~18 s.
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

## Finding: the database pool deadlocks at about 8 concurrent writers

The first run at 20 users failed at setup: `POST /assistant/conversations` answered 500 after 30 s
(`QueuePool limit of size 5 overflow 10 reached`). Every keyed request holds the request's transaction (`UowDep`)
while its idempotency claim opens a **second** connection, so with the default pool (`DB_POOL_SIZE=5`,
`DB_MAX_OVERFLOW=10`) about 8 simultaneous keyed requests hold 15 connections and all wait for one more. This is
independent of the assistant (every mutating endpoint is affected) and of the model. The load test sets
`DB_POOL_SIZE=60` and `DB_MAX_OVERFLOW=40` (keep the total under Postgres' `max_connections`). **Recommendation:**
size the pool for at least twice the expected concurrent writers, and fix it properly by claiming the idempotency key
before the request's transaction opens (or sharing one connection). Not changed here: it is core request plumbing
outside this workstream.

## Notes

- Token counts in `ai_call` and the per-turn metrics come from Ollama's usage in the OpenAI-compatible stream; check
  they are non-zero in the real run.
- The queue wait counts inside the 90 s turn budget; see the runbook ("Scaling the model").
