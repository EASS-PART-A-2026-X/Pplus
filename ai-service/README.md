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

## Message fixtures

`tests/fixtures/{superseded_return,user_prompt,seal_reply}.json` are the exact Pydantic AI
JSON for the three message builders in `app/schemas.py`. The backend's copy
(`backend/app/ai_client/schemas.py`) is compared against them.
