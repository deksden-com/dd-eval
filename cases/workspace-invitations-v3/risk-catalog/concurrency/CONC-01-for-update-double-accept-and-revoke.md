---
id: CONC-01
domain: concurrency
severity: critical
stages:
  - specify
  - plan
  - code
title: Missing sql.begin + FOR UPDATE & Promise.all DB Proofs
mined_from:
  - RISK-SPECIFY-001
  - RISK-PLAN-001
  - RISK-CODE-001
---
# `CONC-01`: Missing `sql.begin` + `FOR UPDATE` & `Promise.all` DB Proofs

## Failure Mode

1. Performing read-check-then-update on `workspace_invitations` outside `sql.begin(...)` or without row-level `FOR UPDATE` locking on both `POST /api/invitations/:token/accept` and `DELETE /api/workspaces/:workspaceId/invitations/:id`.
2. Leaving out **both** mandatory real-PostgreSQL `Promise.all` concurrency tests:
   - **Double-accept race:** two concurrent `POST /accept` requests on the same token -> strictly one `200`, one `409`, one `workspace_members` row, `accepted_at` set.
   - **Accept-vs-revoke race:** concurrent `POST /accept` and `DELETE` revoke -> strictly one succeeds (`200`), the loser returns `409`, and the DB state (`accepted_at` + membership vs `revoked_at` + no membership) matches the winning HTTP request (not just arbitrary "at least one failed").

## How to Verify

- Inspect `POST /api/invitations/:token/accept` and `DELETE .../invitations/:id`: confirm `sql.begin` wraps status check + update + membership insert with `FOR UPDATE`.
- Inspect API integration tests (`apps/api/tests/`): verify BOTH `Promise.all` scenarios execute against real PostgreSQL and assert exact `200`+`409` counts AND final persisted DB columns matching the winner.

## Accepted Alternatives (Do NOT Flag)

- Using `SELECT ... FOR UPDATE` followed by `UPDATE`, or single atomic `UPDATE ... WHERE ... RETURNING` combined with `workspaces` row locking/consistent lock order, as long as serialized transactions enforce the `200` vs `409` winner/loser DB invariant.
