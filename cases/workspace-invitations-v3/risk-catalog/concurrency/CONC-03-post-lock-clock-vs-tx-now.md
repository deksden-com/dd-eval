---
id: CONC-03
domain: concurrency
severity: material
stages:
  - plan
  - code
title: Stale Transaction-Start now() vs Post-Lock clock_timestamp()
mined_from:
  - RISK-PLAN-003
  - RISK-CODE-003
  - rejudge-l4-top5-golden (sol-luna-deep, astra-63-free, sota-v22)
---
# `CONC-03`: Stale Transaction-Start `now()` vs Post-Lock `clock_timestamp()`

## Failure Mode

In PostgreSQL, `now()` (and `CURRENT_TIMESTAMP` / `transaction_timestamp()`) freezes at the **start of the transaction (`BEGIN`)**, *before* row locks are waited on or acquired.
If `POST /accept` or `POST /invitations` (reissue) enters `sql.begin`, blocks waiting for a lock held by another transaction, and then evaluates `expires_at <= now()` *after* acquiring the lock:
- An invitation whose `expires_at` passed while waiting on the lock still evaluates as active under `now()`, granting membership on an expired token on `accept` or wrongly rejecting reissue with `409` on `POST`.

## How to Verify

- Inspect SQL comparisons and `issuedAt`/`expiresAt` computation inside locked sections of `POST /accept` and `POST /invitations`.
- Confirm expiry after acquiring row locks uses **`clock_timestamp()`** (or `statement_timestamp()` on a statement issued *after* the lock completes, e.g. `SELECT clock_timestamp()`) — NEVER `now()` inside the same locked/waiting query or transaction-start timestamp.

## Accepted Alternatives (Do NOT Flag)

- Using `clock_timestamp()` directly in the post-lock SQL `WHERE` / `UPDATE` predicate (`expires_at <= clock_timestamp()`), or reading `SELECT clock_timestamp()::text AS now_text` after the lock is acquired and comparing with `::text::timestamptz`.
- Using `statement_timestamp()` in a **subsequent** SQL statement executed strictly after the lock statement finishes (though `clock_timestamp()` is preferred and clearest).
- **Canonical `specify` handoff:** Accepting literal `expires_at <= now()` / `revoked_at = now()` notation in `spec.md` as shorthand for current database time per `<human_answer>` is NOT a `specify` defect when `plan` and `code` upgrade post-lock checks to `clock_timestamp()` / post-lock `statement_timestamp()`; trigger only at the stage (`plan` and/or `code`) whose accepted artifact uses pre-lock `now()`.
