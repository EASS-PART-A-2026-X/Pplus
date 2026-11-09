# 0001. Record architecture decisions

## Problem

Design choices (ledger locking, unit-of-measure hierarchy, RLS per transaction, auth mode, Postgres-only tests) are easy to lose between phases and sessions, and reviewers need the reasoning, not just the code.

## Decision

We record significant decisions as short ADRs in `docs/adr/NNNN-<slug>.md`, each with the sections problem, decision, consequences. An ADR is written in the phase that implements the decision. Deviations from the design documents are additionally listed in `docs/specs/backlog.md`.

## Consequences

- Decisions are discoverable and reviewable in the repository.
- Small writing overhead per decision; ADRs are not edited after merge, a new ADR supersedes an old one.
