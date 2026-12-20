---
id: RBAC-01
domain: rbac-migration
severity: critical
stages:
  - specify
  - plan
  - code
title: Missing Migration 0003 or Unsynced Role Enum Types
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-001
  - workspace-roles-and-members-v3 hitl-answers.yaml
---
# `RBAC-01`: Missing Migration `0003` or Unsynced Role Enum Types

## Failure Mode

1. Omitting raw SQL migration `apps/api/drizzle/0003_*.sql` (e.g. `0003_workspace_viewer_role.sql`) updating `workspace_members_role_check` to `CHECK (role IN ('owner', 'member', 'viewer'))`.
2. Editing `apps/api/drizzle/0001_core.sql` in place instead of adding a new `0003_*.sql` forward migration (breaks upgrade path from `0002`).
3. Leaving `Role` or enum/check definitions out of sync in `apps/api/src/db/schema.ts`, `apps/api/src/routes/access.ts`, or `apps/web/src/api.ts`.
4. Dropping `NOT NULL` or adding an unintended SQL default on `workspace_members.role`, or corrupting existing `'owner'`/`'member'` rows during upgrade.

## How to Verify

- Check `shared/specify/spec.md` and `shared/plan/plan.json`: confirm `0003_*.sql` plus synchronous `schema.ts`, `access.ts`, and `api.ts` updates are specified.
- Inspect `apps/api/drizzle/0003_*.sql`: confirm `DROP CONSTRAINT IF EXISTS workspace_members_role_check` (or equivalent drop) and `ADD CONSTRAINT workspace_members_role_check CHECK (role IN ('owner', 'member', 'viewer'))` without modifying `0001_core.sql` or `0002_task_priority.sql`.
- Confirm `schema.ts`, `access.ts`, and `apps/web/src/api.ts` all use `"owner" | "member" | "viewer"`.

## Accepted Alternatives (Do NOT Flag)

- Using `DROP CONSTRAINT IF EXISTS` before `ADD CONSTRAINT` (recommended for idempotency) OR plain `DROP CONSTRAINT` inside the tracked `runMigrations` transaction.
- Any descriptive filename matching `0003_*.sql` (e.g. `0003_workspace_viewer_role.sql`).
