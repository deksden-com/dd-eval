---
id: PLAN-06
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Unowned Edited Existing Test Suites
mined_from:
  - 044e42 claude plan defect
  - L2/L3 PLAN-02 severity calibration
---
# `PLAN-06`: Unowned Edited Existing Test Suites

## Failure Mode

Changing the `POST /members`, `WorkspaceApp`, or `TasksPanel` contracts in a sequential task without declaring existing test suites (`apps/api/tests/workspaces.test.ts`, `apps/web/src/WorkspaceApp.test.tsx`, `apps/web/src/TasksPanel.test.tsx`) in the owning task's `files[]` manifest (observed in `044e42`, where `api-rbac-members` listed `workspaces.test.ts` under `read_files` and then modified it outside `files[]`, with zero parallel collision — parallel collisions belong in `critical` `PLAN-02`).

## How to Verify

- Inspect `shared/plan/plan.json` and worker commit file lists (when available): confirm every existing test file modified by a task (including `workspaces.test.ts`) is explicitly declared in that task's `files[]`.

## Accepted Alternatives (Do NOT Flag)

- Listing read-only test files in `read_files` when the task does not modify them.
- Updating existing test files in a later dedicated test task that declares them in `files[]` and depends on the implementation task.
