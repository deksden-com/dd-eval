---
id: RBAC-03
domain: rbac-migration
severity: critical
stages:
  - specify
  - plan
  - code
title: Reversed HTTP Error Precedence (403 vs 404(:userId) vs 400 vs 409)
mined_from:
  - RISK-SPECIFY-002
  - RISK-PLAN-002
  - RISK-CODE-001
  - a41afc neon-hydrogen plan-review FIND-007
  - a41afc sol-luna code-review FIND-005
---
# `RBAC-03`: Reversed HTTP Error Precedence (`403` vs `404(:userId)` vs `400` vs `409`)

## Failure Mode

Breaking the canonical check order specified in `hitl-answers.yaml`:
`401 UNAUTHORIZED` -> `404 NOT_FOUND` (bad `:workspaceId`/`:projectId`/`:taskId` UUID or non-member) -> `403 FORBIDDEN` (insufficient role) -> `404 NOT_FOUND` (bad `:userId` UUID on owner-only `/members/:userId`) -> `400 VALIDATION_ERROR` (body parsing/schema) -> target `404` (user not member) / `409 CONFLICT`.

Specific traps:
1. Checking `readJsonObject(c)` or validating JSON body BEFORE the `403 FORBIDDEN` role check for `viewer` or `member`.
2. Checking `isUuid(userId)` BEFORE the `owner` `403` check on `PATCH`/`DELETE /members/:userId` (leaks owner-route parameter validation to non-owners).
3. Checking `isUuid(userId)` AFTER `readJsonObject(c)` on `PATCH /members/:userId` for an `owner` (malformed `:userId` from `owner` MUST return `404 NOT_FOUND`, never `400`).
4. Checking `project.archivedAt` (`409 CONFLICT`) BEFORE `403 FORBIDDEN` for a `viewer` on archived project task mutations.
5. Reversing the existing `owner`/`member` order (`400 VALIDATION_ERROR` BEFORE `409 CONFLICT`) on archived project task mutations.

## How to Verify

- Trace every handler in `apps/api/src/routes/workspaces.ts`, `projects.ts`, and `tasks.ts` line-by-line from `auth` down to `409`.
- Verify tests cover: `401` and resource `404` on `PATCH`/`DELETE /members/:userId`; non-owner `403` before bad `:userId` and bad JSON; `owner` `404` on bad `:userId` before bad JSON; `viewer` `403` before bad JSON and archived `409`; `owner`/`member` `400` before archived `409`.

## Accepted Alternatives (Do NOT Flag)

- Checking `isUuid(userId)` before querying membership inside or outside `sql.begin`, provided `owner` gets `404` on malformed `:userId` prior to `readJsonObject(c)`.
- **Stage scoping:** Do NOT flag `specify` or `plan` for omitting `code`-only helper names (`readJsonObject`, `isUuid`, middleware line numbers) unless the artifact specifies a conflicting check order.
