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
| `VERIFY_WRITES` | `true` | second reasoning call confirms a proposed write before its card (`AI_MODE=real` only) |
| `PROVIDER` | `ollama` | only `ollama` (masking is required before a non-local provider) |
| `MCP_URL` | `http://mcp-server:8200/mcp` | MCP endpoint |
| `MCP_PREVIEW_URL` | `http://mcp-server:8200/internal/preview` | preview endpoint |
| `PREVIEW_SECRET` | (required) | shared secret for previews |
| `AI_SERVICE_SECRET` | (required) | `X-Service-Secret` the backend sends |
| `TURN_TIMEOUT_SECONDS` | `90` | per-turn timeout |
| `MAX_TOOL_CALLS` | `12` | tool calls per turn |
| `PROMPT_VERSION` | `assistant.v2` | prompt file used |

## Message fixtures

`tests/fixtures/{superseded_return,user_prompt,seal_reply}.json` are the exact Pydantic AI
JSON for the three message builders in `app/schemas.py`. The backend's copy
(`backend/app/ai_client/schemas.py`) is compared against them.
