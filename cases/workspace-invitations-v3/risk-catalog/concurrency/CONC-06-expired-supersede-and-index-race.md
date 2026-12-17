---
id: CONC-06
domain: concurrency
severity: material
stages:
  - plan
  - code
title: Non-Atomic Expired Supersede & Partial Index Contention
mined_from:
  - L4 plan-review (rev-arch, rev-locks-transactions)
  - test golden_candidates
---
# `CONC-06`: Non-Atomic Expired Supersede & Partial Index Contention

## Failure Mode

The partial unique index on `workspace_invitations` enforces at most one active (`accepted_at IS NULL AND revoked_at IS NULL`) row per `(workspace_id, lower(email))`.
1. Checking for existing active rows without locking/revoking expired rows inside the same `sql.begin` transaction -> re-inviting an email whose prior invite expired fails with `23505` (`500` or spurious `409`) instead of superseding (`revoked_at = decision_at`) and issuing a fresh invite.
2. In `POST /accept` racing `POST /invitations` at expiry: if `accept` updates `accepted_at` (not yet committed) while `POST /invitations` tries to supersede/insert before checking committed state, partial unique index blocking or lost-update errors (`500`) occur when `workspaces` lock was not taken in compatible order (`CONC-02`).

## How to Verify

- Verify migration `0003` defines a partial unique index `WHERE accepted_at IS NULL AND revoked_at IS NULL` on `(workspace_id, lower(email))`.
- Verify `POST /invitations` inside `sql.begin` locks/revokes all expired `pending` rows for `(workspace_id, lower(email))` (`WHERE revoked_at IS NULL AND accepted_at IS NULL AND expires_at <= ...`) **before** inserting the new row, and returns `409` if a non-expired active invite exists.
- Verify API tests explicitly cover: active duplicate -> `409`; expired pending invite -> superseded -> new invite succeeds (`201`) -> old token returns `409`.

## Accepted Alternatives (Do NOT Flag)

- Revoking expired rows via `UPDATE ... SET revoked_at = ...` in a CTE before `INSERT` vs two sequential queries inside the locked `sql.begin` transaction.
- **Avoid double-counting `CONC-02`:** When `spec.md` specifies the partial unique index and atomic expired-row revocation before insert, any remaining expiry-boundary deadlock caused solely by opposing `workspaces`/`workspace_invitations` lock order belongs to **`CONC-02`** rather than a separate `CONC-06` trigger.
