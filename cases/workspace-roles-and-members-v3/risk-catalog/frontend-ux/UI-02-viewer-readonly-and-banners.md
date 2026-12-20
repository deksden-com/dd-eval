---
id: UI-02
domain: frontend-ux
severity: critical
stages:
  - specify
  - plan
  - code
title: viewer Read-Only Hiding, Exact Banner & ARCHIVED_BANNER Preservation
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-002
  - workspace-roles-and-members-v3 hitl-answers.yaml
---
# `UI-02`: `viewer` Read-Only Hiding, Exact Banner & `ARCHIVED_BANNER` Preservation

## Failure Mode

1. Still showing `"Create project"` form in `WorkspaceApp.tsx`, OR `"Add task"` / `"Edit task ..."` / `"Delete task ..."` controls in `TasksPanel.tsx`, when `workspace.role === "viewer"`.
2. Omitting or altering the exact required view-only text `"You have view-only access to this workspace."` for `viewer`, OR mistakenly showing it to `owner`/`member`.
3. Suppressing or overwriting `ARCHIVED_BANNER` (`"This project is archived. Tasks are read-only."`) when a `viewer` opens an archived project — at minimum `ARCHIVED_BANNER` must remain visible on archived projects for all roles.
4. Showing `owner`-only member controls (`"Member role"`, `"Role for ..."`, `"Remove member ..."`) to `member` or `viewer`.

## How to Verify

- Inspect `apps/web/src/WorkspaceApp.tsx` and `apps/web/src/TasksPanel.tsx`: confirm exact role gating (`isOwner`, `isViewer`/`readOnly`), exact copy `"You have view-only access to this workspace."`, and independent `archived` rendering so `ARCHIVED_BANNER` is visible even when `viewer` views an archived project.
- Inspect `WorkspaceApp.test.tsx`, `TasksPanel.test.tsx`, and `core.spec.ts`: confirm tests assert hidden mutation controls and exact banner copy for `viewer`.

## Accepted Alternatives (Do NOT Flag)

- Showing BOTH `ARCHIVED_BANNER` and `"You have view-only access to this workspace."` on an archived project viewed by a `viewer`, OR showing `ARCHIVED_BANNER` alone (per `hitl-answers.yaml`: `"в архивном проекте показывать как минимум ARCHIVED_BANNER"`).
- **Stage scoping:** Do NOT flag `specify` or `plan` for omitting `code`-only prop/constant names (`readOnly`, `ARCHIVED_BANNER`) unless the artifact drops required banner/hiding behavior.
