# ai_client

Clients for local AI services.

- `receipt_scan.py` reads a delivery-note photo with a local vision model (EX1).
- `client.py` is the typed client for the separate `ai-service` (EX3): `chat` and `resume` stream
  server-sent events, with a connect retry, a read timeout of `AI_SERVICE_TIMEOUT_SECONDS` and a
  circuit breaker (`breaker.py`: 5 failures open it for 60 s).
- `schemas.py` mirrors `ai-service/app/schemas.py`. Keep it in sync: `tests/unit/test_ai_contract.py`
  compares it with `ai-service/openapi.snapshot.json` and `ai-service/tests/fixtures/`.
