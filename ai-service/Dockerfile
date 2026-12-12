# BASE_REGISTRY: optional registry prefix (must end with a trailing slash). Empty = default.
ARG BASE_REGISTRY=""

FROM ${BASE_REGISTRY}ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS builder
ENV UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_COMPILE_BYTECODE=0
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app/ ./app/
RUN uv sync --frozen --no-dev

FROM ${BASE_REGISTRY}python:3.12-slim-bookworm AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PATH=/app/.venv/bin:$PATH
ENV PYDANTIC_AI_NO_VERSION_CHECK=1 PYDANTIC_AI_NO_BANNER=1
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /app --no-create-home --shell /usr/sbin/nologin app
WORKDIR /app
COPY --from=builder --chown=app:app /app/.venv /app/.venv
COPY --from=builder --chown=app:app /app/app /app/app
USER app
EXPOSE 8100
HEALTHCHECK --start-period=20s CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8100/health').status==200 else 1)"
CMD ["uvicorn","--factory","app.main:create_app","--host","0.0.0.0","--port","8100","--no-access-log"]
