# Pplus backend Makefile. Recipes are POSIX sh (Git-Bash on Windows, /bin/sh on Linux).
# Targets whose phase has not arrived exit 1 with a message.
.DEFAULT_GOAL := help
BASE_URL ?= http://localhost:8005
.PHONY: help install lock dev env-check db-up db-down migrate migration seed seed-local reseed lint type lint-imports coverage-gate test test-fast check	openapi-snapshot openapi-check build up down down-volumes logs restart-check purge assistant-purge monitoring-up monitoring-down

help:
	@echo "Targets: install lock dev db-up db-down migrate migration seed seed-local reseed lint type test test-fast check"
	@echo "         openapi-snapshot openapi-check build up down down-volumes logs restart-check purge assistant-purge"
	@echo "         monitoring-up monitoring-down"

install:
	uv sync --frozen

# Prints the off-network procedure; deliberately does not run `uv lock` against the configured index.
lock:
	@echo "uv.lock must be resolved against public PyPI, off the private network."
	@echo "Option A: GitHub Actions -> 'lock' workflow -> download artifact 'uv-lock' -> copy to backend/uv.lock -> commit."
	@echo "Option B: UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple   (PowerShell: \$$env:UV_NO_CONFIG=1 first)"
	@echo "See backend/README.md, section 'Regenerating uv.lock'."

dev:
	uv run uvicorn app.main:app --reload --port 8005

lint:
	uv run ruff check . && uv run ruff format --check .

type:
	uv run mypy

test:
	uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85

test-fast:
	uv run pytest tests/unit

lint-imports:
	uv run lint-imports

# Needs coverage.json from `make test`; ledger and documents must each reach 90 %.
coverage-gate:
	uv run python scripts/coverage_gate.py coverage.json

check: lint type lint-imports test coverage-gate openapi-check

build:
	docker build -t pplus-api ./

# The compose file lives at the repository root and reads backend/.env (copy .env.example first).
COMPOSE = docker compose -f ../compose.yaml --env-file .env

env-check:
	@test -f .env || { echo "backend/.env is missing: copy .env.example to .env first" >&2; exit 1; }
	@for v in ASSISTANT_TOKEN_SECRET AI_SERVICE_SECRET PREVIEW_SECRET; do \
		grep -Eq "^$$v=[^[:space:]#]" .env || { echo "backend/.env: $$v is missing or empty (see .env.example)" >&2; exit 1; }; \
	done

db-up: env-check
	$(COMPOSE) up -d --wait db

db-down: env-check
	$(COMPOSE) stop db

# Runs as MIGRATION_DATABASE_URL (pplus_migrator); 0001 takes the pplus_app password from DATABASE_URL.
migrate:
	uv run alembic upgrade head

migration:
	@test -n "$(name)" || { echo "usage: make migration name=<short_description>" >&2; exit 1; }
	uv run alembic revision --autogenerate -m "$(name)"
	@echo "Review the new revision before committing: RLS, triggers, grants and functions are hand-written."

# Grader path (spec 9.4): runs the compose seed service. Needs `make up` first.
seed: env-check
	$(COMPOSE) --profile tools run --rm seed

# EVAL ONLY. Empties every table and re-runs the seed in a PRIVATE compose project (the one
# `scripts/eval_stack.py` creates; it exports COMPOSE_PROJECT_NAME, BACKEND_ENV_FILE and
# PGDATA_VOLUME). Refuses to run without them or against the developer's `pplus` project / volume.
reseed:
	@[ -n "$(COMPOSE_PROJECT_NAME)" ] && [ "$(COMPOSE_PROJECT_NAME)" != "pplus" ] || { echo "reseed: refused: set COMPOSE_PROJECT_NAME to a private project (not pplus); only the eval stack may be reseeded" >&2; exit 1; }
	@[ -n "$(PGDATA_VOLUME)" ] && [ "$(PGDATA_VOLUME)" != "pplus_pgdata" ] || { echo "reseed: refused: PGDATA_VOLUME must be the private project's volume, never pplus_pgdata" >&2; exit 1; }
	@[ -f "$(BACKEND_ENV_FILE)" ] || { echo "reseed: BACKEND_ENV_FILE must point to the private project's env file" >&2; exit 1; }
	docker compose -p "$(COMPOSE_PROJECT_NAME)" -f ../compose.yaml --env-file "$(BACKEND_ENV_FILE)" exec -T db psql -q -v ON_ERROR_STOP=1 -U pplus_migrator -d pplus < scripts/reseed.sql
	docker compose -p "$(COMPOSE_PROJECT_NAME)" -f ../compose.yaml --env-file "$(BACKEND_ENV_FILE)" --profile tools run --rm seed

# Runs as DATABASE_URL (pplus_app), never as the migrator; idempotent by natural key.
seed-local:
	uv run python -m app.seed

# Rewrites openapi.snapshot.json; re-run after every route or schema change.
openapi-snapshot:
	uv run python scripts/openapi_snapshot.py

openapi-check:
	uv run python scripts/openapi_snapshot.py --check

up: env-check
	$(COMPOSE) up -d --build --wait api ai-service mcp-server

down: env-check
	$(COMPOSE) down

# DESTRUCTIVE: the only command that deletes the pplus_pgdata volume (all database data).
down-volumes: env-check
	@printf '\033[1mWARNING: this deletes the pplus_pgdata volume - all data will be lost.\033[0m\n'
	$(COMPOSE) down -v

logs: env-check
	$(COMPOSE) logs -f api

# Optional monitoring (compose profile `monitoring`, loopback only): Prometheus :9090, Grafana :3001
# (user admin, password GRAFANA_ADMIN_PASSWORD, required). Needs METRICS_TOKEN in .env; the token is written
# to the git-ignored ../ops/prometheus/metrics_token for Prometheus, and api + ai-service are
# recreated so they serve /metrics with it. See docs/runbook-assistant.md.
monitoring-up: env-check
	@grep -Eq "^METRICS_TOKEN=[^[:space:]#]" .env || { echo "backend/.env: set METRICS_TOKEN=<random> first (openssl rand -hex 32)" >&2; exit 1; }
	@grep -Eq "^GRAFANA_ADMIN_PASSWORD=[^[:space:]#]" .env || [ -n "$$GRAFANA_ADMIN_PASSWORD" ] || { echo "backend/.env: set GRAFANA_ADMIN_PASSWORD=<password> first (no default)" >&2; exit 1; }
	@grep -E "^METRICS_TOKEN=" .env | head -1 | cut -d= -f2- | sed 's/[[:space:]]*#.*$$//' | tr -d '\015\012' > ../ops/prometheus/metrics_token
	$(COMPOSE) --profile monitoring up -d --build --wait api ai-service mcp-server prometheus grafana

monitoring-down: env-check
	$(COMPOSE) --profile monitoring stop prometheus grafana

# Spec 9.4 as a script: needs `make up && make seed`. Creates an item, runs compose down/up
# (the pplus_pgdata volume survives), reads the item back; exits 1 on any mismatch.
restart-check: env-check
	uv run --no-project python scripts/restart_check.py

# Deletes idempotency keys older than IDEMPOTENCY_TTL_HOURS; needs the API running (override BASE_URL if needed).
purge:
	curl -fsS -X POST $(BASE_URL)/api/v1/admin/idempotency/purge

# Retention: hard-deletes assistant conversations idle longer than ASSISTANT_RETENTION_DAYS (default 90)
# and the AI call log of that age, for one tenant (`make assistant-purge TENANT=slug`; default
# DEV_TENANT_SLUG). Runs as DATABASE_URL (pplus_app). Schedule it daily; see docs/runbook-assistant.md.
assistant-purge:
	uv run python -m app.modules.assistant.purge $(if $(TENANT),--tenant "$(TENANT)")
