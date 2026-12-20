---
id: RBAC-05
domain: rbac-migration
severity: material
stages:
  - plan
  - code
title: Vacuous Task Revocation & Missing Archived Precedence Tests
mined_from:
  - a41afc sol-luna code-review FIND-005
  - a41afc sol-luna code-review FIND-012
  - a41afc sol-luna code-review FIND-022
---
# `RBAC-05`: Vacuous Task Revocation & Missing Archived Precedence Tests

## Failure Mode

1. **Vacuous revocation test:** Testing immediate task revocation after `DELETE /members/:userId` by calling a non-existent route such as `GET /api/tasks/:taskId` (which always returns `404` from Hono's router even for an active member!) instead of calling real `PATCH /api/tasks/:taskId` (with valid body), `DELETE /api/tasks/:taskId`, and/or `GET /api/projects/:projectId/tasks` with the removed user's cookie.
2. **Missing archived precedence regressions:** Omitting tests verifying:
   - `viewer` receives `403 FORBIDDEN` (not `409`) on archived `DELETE /api/tasks/:taskId` and `POST`/`PATCH` with malformed body;
   - `member` on an archived project still receives `400 VALIDATION_ERROR` on invalid body and `409 CONFLICT` on valid body (preserving `400`-before-`409`).

## How to Verify

- Inspect `apps/api/tests/workspaces.test.ts` (and `projects-tasks.test.ts`): verify every post-removal task revocation call targets an existing Hono route (`PATCH`/`DELETE /api/tasks/:taskId` or `GET /api/projects/:projectId/tasks`) and asserts `404 NOT_FOUND`.
- Confirm archived matrix covers `viewer` `403` (including `DELETE` and invalid body) and `member` `400` / `409`.

## Accepted Alternatives (Do NOT Flag)

- Placing the RBAC/archived matrix in `workspaces.test.ts`, `projects-tasks.test.ts`, or a dedicated RBAC test file, as long as `pnpm run test:api` executes it.
- **Stage scoping:** Do NOT flag `plan` unless it explicitly prescribes calling a non-existent route (like `GET /api/tasks/:taskId`) or drops archived `viewer` `403` / `member` `400`-before-`409` coverage.
