# 0007 — Management UI as a Vite single-page app

Status: Accepted, 2026-11-10

## Context

`00-design-system.md §10` names Next.js (App Router) for both front ends, in one repo with `apps/web` and `apps/admin`. Its reasons are the landing page's: static generation, SEO in Hebrew, a small JS budget for buyers on slow connections.

The management app has none of those needs. Every screen sits behind a login, nothing is indexed, and the data is live per request. It is a client-side application over the API.

## Decision

- `apps/admin` is a React + TypeScript single-page app built with Vite and React Router. Everything else in §10 stands: Tailwind v4 with the tokens as `@theme` variables, Radix primitives, TanStack Query, a typed client generated from the OpenAPI snapshot (`openapi-typescript` + `openapi-fetch`).
- The landing page (`apps/web`) stays on Next.js as designed.
- Tables are plain semantic `<table>`s with client sorting rather than TanStack Table; the catalog is tens to hundreds of rows. Revisit at > 200 rows per view (§13 calls for virtualisation there).
- Charts are hand-built SVG, not a chart library: two forms (step line, in/out bars) and a gauge.

## Consequences

Positive:

- No server runtime for the admin app: `vite build` outputs static files any web server (or the API's reverse proxy) can serve.
- Faster dev loop; one fewer framework concept (server components) in the part of the product the owners use daily.
- Initial JS ~206 KB gzipped, inside the 250 KB app budget (§9).

Negative:

- Two build tools in the repo once `apps/web` exists.
- `packages/ui` shared between the two apps has to avoid Next-only APIs.
