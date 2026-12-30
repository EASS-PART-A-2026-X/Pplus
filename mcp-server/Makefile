# Pplus mcp-server Makefile. Recipes are POSIX sh (Git-Bash on Windows, /bin/sh on Linux).
.DEFAULT_GOAL := help
.PHONY: help install lock dev lint type test check

help:
	@echo "Targets: install lock dev lint type test check"

install:
	uv sync --frozen

# Prints the off-network procedure; deliberately does not run `uv lock` against the configured index.
lock:
	@echo "uv.lock must be resolved against public PyPI, off the private network."
	@echo "Run: UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple   (PowerShell: \$$env:UV_NO_CONFIG=1 first)"

dev:
	uv run uvicorn app.main:app --reload --port 8200

lint:
	uv run ruff check . && uv run ruff format --check .

type:
	uv run mypy

test:
	uv run pytest --cov=app --cov-report=term-missing --cov-fail-under=85

check: lint type test
