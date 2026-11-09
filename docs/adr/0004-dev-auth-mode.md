# 0004 — Development auth mode

Status: Accepted, 2026-11-07

## Context

EX1 delivers the backend without login. Every route still needs to know the acting user, tenant and role, because audit rows, stock moves and row-level security all depend on them. Real authentication (sessions) is planned for EX2.

## Decision

- Routes depend on `get_principal()`, which returns `Principal {user_id, tenant_id, role}`. Nothing else reads identity.
- `AUTH_MODE=dev` resolves the seeded user (`dev_user_email`) in the tenant `dev_tenant_slug`; both default to the seed values.
- The application refuses to start if `AUTH_MODE=dev` and `APP_ENV=production`.
- `AUTH_MODE=session` is a placeholder: every protected route returns `501 auth.not_implemented`.
- EX2 replaces the body of `get_principal()` with session handling. Routes, services and the unit of work do not change.

## Consequences

Positive:

- EX1 can be run and tested end to end without credentials or an identity provider.
- Audit, ledger and RLS use a real user and tenant from the first day.
- The EX2 change is limited to one dependency.

Negative:

- In dev mode every request acts as the seeded user; there is no access control, so the mode must never face untrusted callers.
- The production guard depends on `APP_ENV` being set correctly; a misconfigured environment is the main risk.
- Role-based rules are not exercised with different users until EX2.
