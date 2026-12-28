# Pplus ai-service Makefile. Recipes are POSIX sh (Git-Bash on Windows, /bin/sh on Linux).
.DEFAULT_GOAL := help
.PHONY: ollama-model help install lock dev lint type test check openapi-snapshot openapi-check eval eval-test eval-gate

help:
	@echo "Targets: ollama-model install lock dev lint type test check openapi-snapshot openapi-check eval eval-test eval-gate"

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
# `REPEAT=3` runs every case three times (per-case pass rate, Wilson 95 % CI per kind, mean/min/max
# over repeats; the file is named ...-x3.json). The eval stack also gets the hostile records of
# evals/eval_seed.yaml after every reseed.
MODEL ?= pplus-qwen3-14b
THINK ?= off
REPEAT ?= 1
eval:
	uv run python ../scripts/eval_stack.py --mode real --model "$(MODEL)" --think "$(THINK)" --repeat "$(REPEAT)"

# Regression gate over a real-model results file (default: the newest one in evals/results):
# `make eval-gate RESULTS=evals/results/2026-12-14-qwen3-14b-on-x3.json`. Thresholds live in
# evals/thresholds.yaml; fails (exit 1) below them, refuses scripted (deterministic) runs (exit 2).
# Add MIN_REPEATS=1 to gate a single run.
eval-gate:
	uv run python -m evals.gate $(RESULTS) $(if $(MIN_REPEATS),--min-repeats $(MIN_REPEATS),)

# Deterministic harness check with the scripted model (no Ollama); pass rates are meaningless.
eval-test:
	uv run python ../scripts/eval_stack.py --mode test --repeat "$(REPEAT)"

# Derived chat model with the 8192-token context (Ollama's /v1 ignores num_ctx per request).
ollama-model:
	ollama create pplus-qwen3-14b -f ollama/Modelfile.qwen3-14b
