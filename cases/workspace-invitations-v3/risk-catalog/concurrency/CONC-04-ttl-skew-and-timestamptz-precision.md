---
id: CONC-04
domain: concurrency
severity: material
stages:
  - plan
  - code
title: Timestamp Anchor Skew, Parser Precision & UTC-Offset Text Ordering
mined_from:
  - L4 plan-review (rev-locks-transactions, rev-grouped)
  - golden_candidates (sota-v22-bal, sol-luna-deep)
  - extracted trial audit refinements (v2)
---
# `CONC-04`: Timestamp Anchor Skew, Parser Precision & UTC-Offset Text Ordering

## Failure Mode

Three subtle PostgreSQL `TIMESTAMPTZ` bugs on invitation creation/acceptance under lock contention or timezone configuration:
1. **TTL Anchor Skew:** Computing `expires_at` from post-lock `clock_timestamp()` (or JS `Date.now()` after lock), while `created_at` uses column `DEFAULT NOW()` (transaction start time). Under lock wait, `expires_at - created_at` exceeds the configured `ttlHours` (causing `ttlHours=720` invariant assertions to drift past 720h or fail exact bounds).
2. **Sub-millisecond Truncation via JS `Date`:** Passing a JS `Date` object bound as `TIMESTAMPTZ` (or comparing `Date` instances parsed with millisecond precision) truncates sub-millisecond microseconds from PostgreSQL `TIMESTAMPTZ` values, diverging near boundary microseconds.
3. **Lexicographical `TIMESTAMPTZ` Text Comparison Across UTC Offsets (DST Fallback):** When `drizzle-orm/postgres-js` initializes `drizzle(sql)` on the shared `postgres.js` client, it installs `transparentParser` on OID `1184`, causing `sql` queries to return **raw timestamp strings** instead of JS `Date` objects. Comparing `row.expiresAt <= row.now` as JS strings breaks chronological order if the database session timezone observes a daylight-saving fallback (two instants can carry different UTC offsets like `+02` vs `+01`).

## How to Verify

- Inspect `POST /api/workspaces/:workspaceId/invitations` insert SQL: verify `created_at` and `expires_at` derive from the **same** post-lock timestamp (e.g., `INSERT ... VALUES (..., decision_at, decision_at + ttl * interval '1 hour')`).
- **Verify the actual effective OID `1184` parser** on the client used by the route *after* ORM initialization (`apps/api/src/db/index.ts`, `drizzle-orm/postgres-js/driver.js`, `pnpm-lock.yaml`):
  - If `TIMESTAMPTZ` is parsed to JS `Date`, check for sub-millisecond truncation.
  - If `transparentParser` returns strings, do **not** misflag JS `Date` truncation; instead check whether lifecycle expiry/status comparisons run inside PostgreSQL SQL (`expires_at <= clock_timestamp()`) or UTC-normalized instants rather than raw lexicographical string `<=`.

## Accepted Alternatives (Do NOT Flag)

- Performing both TTL calculation and expiry/status comparisons directly inside PostgreSQL SQL (`expires_at <= clock_timestamp()`, `WITH ts AS (SELECT clock_timestamp() AS t) ...`).
- Passing `clock_timestamp()::text` -> `$1::text::timestamptz`, or comparing strictly UTC-normalized values (`AT TIME ZONE 'UTC'` / ISO `Z` timestamps with preserved fractional precision).
