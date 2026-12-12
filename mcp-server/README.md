# Pplus MCP server

Internal FastMCP service that exposes the Pplus backend REST API as MCP tools for the AI
assistant. It is stateless: every request carries the caller's delegation token and execution
context in its headers, and the server calls the backend as that user.

## Commands

`make install` · `make lint` · `make type` · `make test` · `make check` · `make dev`
(`make lock` prints how to resolve `uv.lock` against public PyPI.)

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `BACKEND_URL` | `http://api:8000` | Base URL of the backend API |
| `PREVIEW_SECRET` | (required) | Secret shared with ai-service |
| `PORT` | `8200` | Listen port |

## Endpoints

- `POST /mcp` — MCP streamable HTTP (stateless).
- `GET /health` — `{"status":"ok"}`, used by the container healthcheck.

## Request headers

`Authorization: Bearer <delegation token>`; for write tools also
`X-Assistant-Conversation-Id`, `X-Assistant-Tool-Call-Id` and `X-Assistant-Bound-Versions`
(JSON object). Idempotency keys are derived deterministically (`uuid5`) from the conversation id,
tool call id and step, so a retried call replays instead of writing twice.

## Regenerating uv.lock

Resolve against public PyPI, off the private network:
`UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple`.
