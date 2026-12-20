---
id: RBAC-04
domain: rbac-migration
severity: material
stages:
  - specify
  - plan
  - code
title: Member Endpoints Contract & Immediate Revocation (404)
mined_from:
  - GOLD-SPECIFY-001
  - GOLD-SPECIFY-002
  - a41afc sol-luna plan-review FIND-001
---
# `RBAC-04`: Member Endpoints Contract & Immediate Revocation (`404`)

## Failure Mode

1. `POST /api/workspaces/:workspaceId/members`:
   - Failing to allow optional `role` via `assertOnlyKeys(body, ["email", "role"])` (default `"member"` ONLY when the `role` key is omitted — `"role" in body` with `null`, `""`, non-string, or unknown string MUST return `400 VALIDATION_ERROR`, NOT fall back to `"member"`).
   - Failing to echo the assigned `role` in `201` response `{ member: { userId, email, role } }`.
2. `PATCH /api/workspaces/:workspaceId/members/:userId`:
   - Missing `assertOnlyKeys(body, ["role"])`, making `role` optional, rejecting idempotent `owner -> owner` update as a conflict, or returning wrong shape/status (must be `200 { member: { userId, email, role } }`).
   - Returning `400` instead of `404` when `:userId` is a valid UUID that is not a member of this workspace.
3. `DELETE /api/workspaces/:workspaceId/members/:userId`:
   - Returning `200` instead of `204 No Content`, or failing to return `404` for a non-member target.
4. **Immediate revocation:** Removed user's existing session cookie still retaining cached/stale access to workspace, members, projects, task list, or task mutations instead of immediately receiving `404 NOT_FOUND`.

## How to Verify

- Inspect `apps/api/src/routes/workspaces.ts` and `apps/api/src/validation.ts`: check `"role" in body` handling on `POST`, required `role` on `PATCH`, `assertOnlyKeys`, response shapes/status codes (`201`, `200`, `204`), and live DB lookup in `access.ts` (no role caching in session).
- Inspect `apps/api/tests/workspaces.test.ts`: confirm `POST` `{ email, role: null }`, `PATCH` `{}`, `PATCH` idempotent `owner -> owner`, non-member `404`, and post-removal `404` checks.

## Accepted Alternatives (Do NOT Flag)

- Returning `404` when calling `PATCH` on a non-member valid UUID either before or inside `sql.begin` (after `owner` check, `isUuid`, and `400` body validation).
- **Stage scoping:** Do NOT flag `specify` or `plan` for omitting `code`-only syntax (`"role" in body`, helper implementation) unless the artifact treats explicit `null`/empty `role` as default `"member"` or drops a required contract field.
