---
id: CONC-04
domain: concurrency
severity: material
stages:
  - plan
  - code
title: TTL Anchor Skew (DEFAULT NOW()) & JS Date Sub-Millisecond Truncation
mined_from:
  - L4 plan-review (rev-locks-transactions, rev-grouped)
  - golden_candidates (sota-v22-bal)
---
# `CONC-04`: TTL Anchor Skew (`DEFAULT NOW()`) & JS `Date` Sub-Millisecond Truncation

## Failure Mode

Two subtle PostgreSQL `TIMESTAMPTZ` bugs on invitation creation/supersede under lock contention:
1. **TTL Anchor Skew:** Computing `expires_at` from post-lock `clock_timestamp()` (or JS `Date.now()` after lock), while `created_at` uses column `DEFAULT NOW()` (transaction start time). Under lock wait, `expires_at - created_at` exceeds the configured `ttlHours` (causing `ttlHours=720` invariant assertions to drift past 720h or fail exact bounds).
2. **Sub-millisecond Truncation via `postgres.js` `Date`:** Passing a JS `Date` object bound as `TIMESTAMPTZ` truncates sub-millisecond microseconds from PostgreSQL `clock_timestamp()`. If `expires_at` falls within the truncated sub-millisecond window, boundary comparisons diverge.

## How to Verify

- Inspect `POST /api/workspaces/:workspaceId/invitations` insert SQL: verify `created_at` and `expires_at` derive from the **same** post-lock timestamp (e.g., `INSERT ... VALUES (..., decision_at, decision_at + ttl * interval '1 hour')`).
- Check whether post-lock `clock_timestamp()` is kept in SQL or passed as `::text::timestamptz` rather than round-tripped through millisecond-truncated `new Date(...)` for boundary comparisons.

## Accepted Alternatives (Do NOT Flag)

- Computing both `created_at` and `expires_at` cleanly inside the single post-lock `INSERT` using SQL expressions (`WITH ts AS (SELECT clock_timestamp() AS t) ...`), or using `clock_timestamp()::text` -> `$1::text::timestamptz`.
