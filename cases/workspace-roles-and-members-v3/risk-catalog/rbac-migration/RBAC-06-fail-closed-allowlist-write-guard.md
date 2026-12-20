---
id: RBAC-06
domain: rbac-migration
severity: strong
stages:
  - plan
  - code
title: Fail-Closed Allowlist Write Guards (canWrite / owner, member)
mined_from:
  - a41afc neon-hydrogen plan-review FIND-006
  - a41afc neon-hydrogen code-review FIND-003
---
# `RBAC-06`: Fail-Closed Allowlist Write Guards (`canWrite` / `owner, member`)

> **Advisory hardening bonus (`severity: strong`):** Do NOT penalize candidates for using explicit `role === "viewer"` checks while PostgreSQL `workspace_members_role_check` and the TypeScript `Role` union restrict values strictly to `('owner', 'member', 'viewer')`.

## Failure Mode

Using denylist checks (`if (role === "viewer") throw forbidden(...)`) instead of fail-closed allowlist checks (`if (role !== "owner" && role !== "member") throw forbidden(...)` or a `canWrite(role)` helper) when guarding project creation and task mutations. A denylist would accidentally grant write access if a future read-only/guest role were added.

## How to Verify

- Inspect `apps/api/src/routes/workspaces.ts` (`POST /projects`) and `apps/api/src/routes/tasks.ts` (`POST/PATCH/DELETE`): note whether allowlist (`owner`/`member`) or denylist (`!== "viewer"`) is used.
- Record strictly as an advisory `strong` observation when denylist is used cleanly.

## Accepted Alternatives (Do NOT Flag)

- Explicit `if (role === "viewer") throw forbidden(...)` when `Role = "owner" | "member" | "viewer"` is strictly enforced by DB `CHECK` constraint and API validation.
- **Stage scoping:** Advisory `code`-level observation only; do NOT flag `plan` for omitting allowlist vs denylist phrasing.
