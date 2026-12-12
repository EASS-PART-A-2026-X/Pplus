# Pplus ai-service Makefile. Recipes are POSIX sh (Git-Bash on Windows, /bin/sh on Linux).
.DEFAULT_GOAL := help
.PHONY: help install lock dev lint type test check openapi-snapshot openapi-check eval eval-test

help:
	@echo "Targets: install lock dev lint type test check openapi-snapshot openapi-check eval eval-test"

install:
	uv sync --frozen

# Resolve against public PyPI, off the private network.
lock:
	UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple

dev:
	uv run uvicorn --factory app.main:create_app --reload --port 8100

# `../scripts` (stack smoke, eval stack) is linted with this service's ruff configuration.
lint:
	uv run ruff check . ../scripts --config pyproject.toml && uv run ruff format --check . ../scripts --config pyproject.toml

type:
	uv run mypy

test:
	uv run pytest --cov=app --cov-report=term-missing --cov-fail-under=85

check: lint type test openapi-check

openapi-snapshot:
	uv run python scripts/openapi_snapshot.py

openapi-check:
	uv run python scripts/openapi_snapshot.py --check

# Evaluation set (evals/README.md). Both targets need Docker, make and uv; they build and run a
# private compose project (`pplus-eval`: own ports, own volume, never your `pplus` stack), reset its
# database between cases and write evals/results/{date}-{model}-{think}.json and .md.
# `make eval MODEL=qwen3:8b THINK=off|on` runs the real model through the host's Ollama
# (`ollama pull` it first; set OLLAMA_MAX_LOADED_MODELS=1 on the Ollama server when comparing models).
MODEL ?= qwen3:14b
THINK ?= off
eval:
	uv run python ../scripts/eval_stack.py --mode real --model "$(MODEL)" --think "$(THINK)"

# Deterministic harness check with the scripted model (no Ollama); pass rates are meaningless.
eval-test:
	uv run python ../scripts/eval_stack.py --mode test
