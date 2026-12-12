# Pplus ai-service Makefile. Recipes are POSIX sh (Git-Bash on Windows, /bin/sh on Linux).
.DEFAULT_GOAL := help
.PHONY: help install lock dev lint type test check openapi-snapshot openapi-check eval

help:
	@echo "Targets: install lock dev lint type test check openapi-snapshot openapi-check eval"

install:
	uv sync --frozen

# Resolve against public PyPI, off the private network.
lock:
	UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple

dev:
	uv run uvicorn --factory app.main:create_app --reload --port 8100

lint:
	uv run ruff check . && uv run ruff format --check .

type:
	uv run mypy

test:
	uv run pytest --cov=app --cov-report=term-missing --cov-fail-under=85

check: lint type test openapi-check

openapi-snapshot:
	uv run python scripts/openapi_snapshot.py

openapi-check:
	uv run python scripts/openapi_snapshot.py --check

# The eval harness arrives with the agent (a later EX3 task).
eval:
	@echo "eval: not implemented yet" >&2; exit 1
