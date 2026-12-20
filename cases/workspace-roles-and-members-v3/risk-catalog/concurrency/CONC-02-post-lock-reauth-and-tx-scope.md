---
id: CONC-02
domain: concurrency
severity: material
stages:
  - plan
  - code
title: Missing Post-Lock Caller Re-Authorization & Lock Scope Hygiene
mined_from:
  - a41afc neon-hydrogen plan defect
  - a41afc sol-luna plan-review FIND-004
  - 044e42 claude code-quality note
---
# `CONC-02`: Missing Post-Lock Caller Re-Authorization & Lock Scope Hygiene

## Failure Mode

1. **Stale pre-lock caller role:** Checking `requireMembership(sql, workspaceId, user.id)` and `role !== "owner"` ONLY before entering `sql.begin`, without re-checking the caller's current `owner` membership inside the transaction *after* acquiring `FOR UPDATE`. If another owner concurrently demotes or removes the caller while the caller waits on the lock, the stale caller can still complete their own `PATCH`/`DELETE` member mutation instead of failing with `403` (if demoted) or `404` (if removed).
2. **Holding DB lock across HTTP body parsing:** Calling `await readJsonObject(c)` or parsing request body *inside* `sql.begin` after acquiring `FOR UPDATE`, holding the workspace row lock across slow network I/O.

## How to Verify

- Inspect `apps/api/src/routes/workspaces.ts` `PATCH`, `DELETE`, and (if locked inside `sql.begin`) `POST` member handlers:
  - Confirm pre-tx `auth` -> `requireMembership` -> `owner` `403` -> `isUuid(userId)` `404` -> `readJsonObject`/validation (`400`, `POST`/`PATCH` only) all run **before** `sql.begin`;
  - Confirm inside `sql.begin`, after taking `FOR UPDATE`, the handler re-checks the caller's live row/role (returning `404` if removed, `403` if no longer `owner`) before modifying the target member.

## Accepted Alternatives (Do NOT Flag)

- Checking caller role by querying `workspace_members` under the `workspaces FOR UPDATE` lock OR reading caller's role from the locked `workspace_members ... FOR UPDATE` result set.
- Both pre-lock + post-lock checks together (preserving `403`-before-`400` fast rejection while closing the concurrent re-auth race).
- **Stage scoping:** Do NOT flag `plan` for omitting `readJsonObject` ordering unless the plan explicitly instructs parsing the HTTP request body inside `sql.begin` or skipping post-lock caller re-authorization.
