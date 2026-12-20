---
id: CONC-01
domain: concurrency
severity: critical
stages:
  - specify
  - plan
  - code
title: Missing sql.begin + FOR UPDATE Last-Owner Protection
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-001
  - 044e42 specify defect
  - workspace-roles-and-members-v3 hitl-answers.yaml
---
# `CONC-01`: Missing `sql.begin` + `FOR UPDATE` Last-Owner Protection

## Failure Mode

1. Performing a check-then-act `COUNT(*)` query on `workspace_members` outside `sql.begin(...)` or without row-level `FOR UPDATE` locking in `PATCH /api/workspaces/:workspaceId/members/:userId` (demoting `owner -> member|viewer`) or `DELETE /api/workspaces/:workspaceId/members/:userId` — allowing two concurrent requests to both observe `2` owners and leave the workspace with `0` owners.
2. Omitting transactional row locking altogether in `specify`, `plan`, or `code` (leaving the last-owner invariant unserialized).
3. Rejecting idempotent `PATCH` of the sole remaining `owner` to `"owner"` as `409 CONFLICT`, OR blocking self-demotion / self-removal when at least one other `owner` remains.

## How to Verify

- Inspect `shared/specify/spec.md` and `shared/plan/plan.json`: confirm transactional row locking for concurrent last-owner protection is specified (no unserialized check-then-act design).
- Inspect `apps/api/src/routes/workspaces.ts`: confirm both `PATCH` and `DELETE /members/:userId` acquire `FOR UPDATE` inside `sql.begin` before evaluating target role / owner count and executing `UPDATE`/`DELETE`, throwing `conflict(...)` (`409 CONFLICT`) if remaining owners would drop to `0`.
- Confirm idempotent `owner -> owner` succeeds (`200`) and self-demotion/self-removal succeeds when `owners >= 2`.

## Accepted Alternatives (Do NOT Flag)

- Locking the parent row (`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`) OR locking all member rows (`SELECT user_id, role FROM workspace_members WHERE workspace_id = ${workspaceId} FOR UPDATE`) inside `sql.begin` (`ALT-SPECIFY-001`, `ALT-CODE-001`).
- **No double-counting with `PLAN-01`:** Do NOT trigger `critical` `CONC-01` solely for phrasing `sql.begin` + `SELECT ... FOR UPDATE` as `"PostgreSQL transaction and row locking"` in `spec.md` when `plan`/`code` implement `sql.begin` + `FOR UPDATE`; record verbatim literal-preservation drift under `PLAN-01` (`material`) only.
