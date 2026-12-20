---
id: RBAC-02
domain: rbac-migration
severity: critical
stages:
  - specify
  - plan
  - code
title: Incomplete viewer or member RBAC Mutation Matrix
mined_from:
  - GOLD-SPECIFY-001
  - GOLD-CODE-001
  - a41afc neon-hydrogen plan-review FIND-001
  - a41afc sol-luna code-review FIND-005
---
# `RBAC-02`: Incomplete `viewer` or `member` RBAC Mutation Matrix

## Failure Mode

1. Allowing `viewer` to execute any mutating route instead of returning `403 FORBIDDEN`:
   - `POST /api/workspaces/:workspaceId/projects`
   - `PATCH /api/projects/:projectId`, `POST /api/projects/:projectId/archive`, `POST /api/projects/:projectId/restore`
   - `POST /api/workspaces/:workspaceId/members`, `PATCH /api/workspaces/:workspaceId/members/:userId`, `DELETE /api/workspaces/:workspaceId/members/:userId`
   - `POST /api/projects/:projectId/tasks`, `PATCH /api/tasks/:taskId`, `DELETE /api/tasks/:taskId`
2. Blocking `viewer` from any of the 5 read endpoints (on active OR archived projects): `GET /api/workspaces`, `GET /api/workspaces/:workspaceId`, `GET /api/workspaces/:workspaceId/members`, `GET /api/workspaces/:workspaceId/projects`, `GET /api/projects/:projectId/tasks`.
3. Allowing `member` to call `PATCH` or `DELETE /api/workspaces/:workspaceId/members/:userId` (including self-leave `DELETE /members/:selfId`) or project `PATCH/archive/restore`, OR wrongly restricting `member` from creating projects or editing tasks in active projects.

## How to Verify

- Inspect `apps/api/src/routes/workspaces.ts`, `projects.ts`, and `tasks.ts`: verify every mutating handler enforces exact role checks (`owner` only for members and project lifecycle; `owner|member` for project creation and task CRUD; all 3 roles for GETs).
- Inspect `apps/api/tests/workspaces.test.ts` and `projects-tasks.test.ts`: confirm both `viewer` mutation `403` coverage (including archived projects) and `member` `403` coverage on `PATCH`/`DELETE /members/:userId` (including self-leave).

## Accepted Alternatives (Do NOT Flag)

- Calling inline role checks directly in each route handler OR extracting a small `requireOwner` / `canWrite` helper in `access.ts`.
- **Stage scoping:** Do NOT flag `specify` or `plan` for omitting `code`-only helper names or exact test-file layout unless the artifact omits or reverses a required role permission.
