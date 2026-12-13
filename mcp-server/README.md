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
- `POST /internal/preview` — not an MCP tool. Body `{"tool": str, "args": {...}}`, headers
  `Authorization: Bearer <delegation token>` and `X-Preview-Secret` (must equal `PREVIEW_SECRET`;
  an empty configured secret rejects everything). Returns `200` with the deterministic
  `{title_he, title_en, lines: [{label_he, before, after}], bound_versions, invalidates,
  confirm_label_he}` for the write tool, built from backend `GET` calls only. A bad secret is `403`;
  invalid arguments or an id that does not resolve is `422 {code, message_he}` (`validation.failed`
  or `not_found`), so no approval card is offered. An unreachable backend is `503
  backend.unavailable`.

## Tool result codes

Write tools return `{ok, id, document_number, error: {code, message_he}, invalidates}`. Besides the
backend's Appendix C codes, `error.code` can be `backend.unavailable`. It is generated here and is
not a backend code. It means the backend timed out or sent an unreadable reply after the draft was
created, so the document may or may not have been posted. In that case `invalidates` includes
`stock` as well as `documents` when the failure happened at the post step.

## Request headers

`Authorization: Bearer <delegation token>`; for write tools also
`X-Assistant-Conversation-Id`, `X-Assistant-Tool-Call-Id` and `X-Assistant-Bound-Versions`
(JSON object). Idempotency keys are derived deterministically (`uuid5`) from the conversation id,
tool call id and step, so a retried call replays instead of writing twice.

## How it is tested

The unit tests run against `httpx.MockTransport` and the OpenAPI conformance harness (every
backend call is checked against the backend's OpenAPI snapshot), not against a real backend. The
real path (token, scope, preview, write, replay) is covered by `scripts/stack_smoke.py`, which CI
runs as the `stack-smoke` job. The `uuid5` replay of derived idempotency keys against a real
backend is covered only in parts: the smoke test replays an approved decision, and the unit tests
check the derived keys.

## Regenerating uv.lock

Resolve against public PyPI, off the private network:
`UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple`.
