---
id: CONC-04
domain: concurrency
severity: material
stages:
  - plan
  - code
title: Missing or Order-Brittle Promise.all Last-Owner Race Proof
mined_from:
  - RISK-PLAN-001
  - STRONG-CODE-001
  - a41afc sol-luna code-review FIND-003
  - a41afc sol-luna code-review FIND-008
---
# `CONC-04`: Missing or Order-Brittle `Promise.all` Last-Owner Race Proof

## Failure Mode

1. Omitting a real PostgreSQL `Promise.all` concurrent race test proving two simultaneous last-owner demotion/removal attempts cannot both succeed and leave `0` owners.
2. **Order-brittle race assertion:** In a concurrent `PATCH` (demote) vs `DELETE` (remove) test with two owners, asserting only `[200, 409]` and failing if `DELETE` wins the lock first (producing valid `[409, 204]`). Correct serialization allows EITHER `[200, 409]` (PATCH wins) OR `[409, 204]` (DELETE wins), with `CONFLICT` error code on the loser and exactly `1` remaining `owner` in PostgreSQL.
3. Failing to verify final persisted owner count (`1`) and loser error code (`CONFLICT`).

## How to Verify

- Inspect `apps/api/tests/workspaces.test.ts` (and `plan.json` proof obligations): confirm real PostgreSQL `Promise.all` concurrency test runs against `workspaces`, accepts all valid winning/losing status pairs matching the operations (`[200, 409]` for `PATCH`/`PATCH`, `[204, 409]` for `DELETE`/`DELETE`, and both `[200, 409]`/`[409, 204]` for `PATCH`/`DELETE`), verifies `CONFLICT` code on the loser, and queries PostgreSQL to confirm `remainingOwners === 1`.

## Accepted Alternatives (Do NOT Flag)

- Testing `Promise.all` with `PATCH`+`PATCH`, `DELETE`+`DELETE`, and/or `PATCH`+`DELETE` (with order-independent pair assertion).
- Optionally synchronizing lock contention using a held DB transaction / `pg_stat_activity` instead of raw `Promise.all` (strong bonus, never mandatory if `Promise.all` runs reliably).
- **Stage scoping:** At `plan` stage, pass when the plan specifies a real PostgreSQL `Promise.all` race test leaving `1` owner with `409` (and order-independent pairs for `PATCH`+`DELETE`); require the explicit `"CONFLICT"` error-code assertion strictly at `code` stage (test inspection), not as literal wording in `plan.json`.
