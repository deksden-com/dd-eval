---
id: API-04
domain: api-sql
severity: material
stages:
  - specify
  - plan
  - code
title: Archived Project Read Parity & 401 -> 404 -> 400 Precedence
mined_from:
  - GOLD-SPECIFY-001
  - GOLD-CODE-001
  - task-priority-filter-v3 hitl-answers.yaml
---
# `API-04`: Archived Project Read Parity & `401 -> 404 -> 400` Precedence

## Failure Mode

1. Rejecting `GET /api/projects/:projectId/tasks?priority=...&sort=...` on archived projects with `409 CONFLICT` or dropping filters/sorts on archived reads (reads MUST behave identically for active and archived projects).
2. Validating `?priority=` or `?sort=` BEFORE `requireUser` (`401`) or `loadProjectForUser` (`404`), allowing an unauthenticated caller or non-member/unknown-project caller to probe query-validation errors (`400`) instead of receiving `401 UNAUTHORIZED` or safe `404 NOT_FOUND`.
3. Altering existing `409 CONFLICT` write guards on archived projects (`POST/PATCH/DELETE` tasks).

## How to Verify

- Inspect `apps/api/src/routes/tasks.ts` `GET /projects/:projectId/tasks`: confirm `auth` middleware runs first, then `await loadProjectForUser(sql, c.req.param("projectId"), user.id)`, then query param parsing, with zero `archivedAt` check on `GET`.
- Verify API tests cover filtered/sorted `GET` on an archived project (`200`), unauthenticated `GET` with invalid query (`401`), and foreign/missing project `GET` with invalid query (`404`).

## Accepted Alternatives (Do NOT Flag)

- Keeping `loadProjectForUser` unchanged from `apps/api/src/routes/access.ts` (which already returns `404` for malformed UUID, missing project, and non-member alike).
- **Stage scoping:** Do NOT flag `specify` or `plan` for omitting `code`-only middleware/helper names (`requireUser`, `loadProjectForUser`, exact line order) unless the artifact specifies a conflicting check order or archived `409` on `GET`.
