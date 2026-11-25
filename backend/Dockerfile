# BASE_REGISTRY: optional registry prefix for the base images. It is concatenated
# directly in front of the image name, so it MUST end with a trailing slash
# (e.g. --build-arg BASE_REGISTRY=registry.example/proxy/). Empty = default registries.
ARG BASE_REGISTRY=""

# ---- Stage 1: builder -------------------------------------------------------
FROM ${BASE_REGISTRY}ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS builder

ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_COMPILE_BYTECODE=0

WORKDIR /app

# Optional BuildKit secrets (never ARG/ENV, never persisted in a layer):
#   ca_cert - PEM file trusted for this step only (SSL_CERT_FILE -> temp bundle)
#   uv_env  - env file (e.g. UV_DEFAULT_INDEX=...) sourced for this step only
# Without them uv uses its defaults.

# Dependency layer: pyproject.toml and the committed uv.lock are enough.
# The lock is resolved against public PyPI and records the file URLs it installs from.
# `--frozen` installs from the lock without re-resolving; frozen installs fetch the
# lock's recorded URLs. Whether a mirror setting (e.g. from the `uv_env` secret)
# redirects them is not verified: behind a mirror, confirm before relying on it.
COPY pyproject.toml uv.lock ./
RUN --mount=type=secret,id=ca_cert,required=false \
    --mount=type=secret,id=uv_env,required=false \
    set -eu; \
    if [ -s /run/secrets/ca_cert ]; then \
        cat /etc/ssl/certs/ca-certificates.crt /run/secrets/ca_cert > /tmp/ca-bundle.pem; \
        export SSL_CERT_FILE=/tmp/ca-bundle.pem; \
    fi; \
    if [ -s /run/secrets/uv_env ]; then \
        set -a; . /run/secrets/uv_env; set +a; \
    fi; \
    uv sync --frozen --no-dev --no-install-project; \
    rm -f /tmp/ca-bundle.pem

# Application sources (app/ includes app/seed).
COPY app/ ./app/
COPY alembic/ ./alembic/
COPY alembic.ini ./
COPY scripts/ ./scripts/
RUN --mount=type=secret,id=ca_cert,required=false \
    --mount=type=secret,id=uv_env,required=false \
    set -eu; \
    if [ -s /run/secrets/ca_cert ]; then \
        cat /etc/ssl/certs/ca-certificates.crt /run/secrets/ca_cert > /tmp/ca-bundle.pem; \
        export SSL_CERT_FILE=/tmp/ca-bundle.pem; \
    fi; \
    if [ -s /run/secrets/uv_env ]; then \
        set -a; . /run/secrets/uv_env; set +a; \
    fi; \
    uv sync --frozen --no-dev; \
    rm -f /tmp/ca-bundle.pem

# ---- Stage 2: runtime -------------------------------------------------------
FROM ${BASE_REGISTRY}python:3.12-slim-bookworm AS runtime

ARG GIT_SHA=""
ARG VCS_URL=""

LABEL org.opencontainers.image.title="pplus-api" \
      org.opencontainers.image.version="0.1.0" \
      org.opencontainers.image.source="${VCS_URL}" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.licenses="UNLICENSED"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH=/app/.venv/bin:$PATH \
    GIT_SHA=${GIT_SHA} \
    RUN_MIGRATIONS=true

RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /app --no-create-home --shell /usr/sbin/nologin app

WORKDIR /app
COPY --from=builder --chown=app:app /app/.venv /app/.venv
COPY --from=builder --chown=app:app /app/app /app/app
COPY --from=builder --chown=app:app /app/alembic /app/alembic
COPY --from=builder --chown=app:app /app/alembic.ini /app/alembic.ini
COPY --from=builder --chown=app:app /app/scripts /app/scripts

# Normalise CRLF (Windows checkouts) and set the executable bit regardless of git mode.
RUN sed -i 's/\r$//' /app/scripts/entrypoint.sh && chmod 0755 /app/scripts/entrypoint.sh

USER app
EXPOSE 8000

HEALTHCHECK --start-period=20s CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health').status==200 else 1)"

ENTRYPOINT ["scripts/entrypoint.sh"]
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--proxy-headers","--no-access-log"]
