# Admin SPA: Vite build served by unprivileged Nginx. Build: docker build -t pplus-admin ./apps/admin
# VITE_API_ORIGIN is empty by default: the SPA calls /api/v1 on its own origin and Caddy routes it.
ARG BASE_REGISTRY=""

FROM ${BASE_REGISTRY}node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_ORIGIN=""
ENV VITE_API_ORIGIN=${VITE_API_ORIGIN}
RUN npm run build

FROM ${BASE_REGISTRY}nginxinc/nginx-unprivileged:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
# The base image already runs as nginx (uid 101); saying so lets scanners see the image is not root.
USER 101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:8080/healthz || exit 1
