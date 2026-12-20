---
id: PLAN-02
domain: planning-and-verify
severity: critical
stages:
  - plan
  - code
title: Overlapping files[] Ownership Across Parallel Tasks
mined_from:
  - RISK-PLAN-001
---
# `PLAN-02`: Overlapping `files[]` Ownership Across Parallel Tasks

## Failure Mode

Assigning the same file (`apps/api/src/routes/workspaces.ts`, `apps/api/src/db/schema.ts`, `apps/web/src/WorkspaceApp.tsx`, `apps/web/src/TasksPanel.tsx`, or `apps/web/tests/browser/core.spec.ts`) to two parallel tasks in the same wave without a `depends_on` edge, causing merge conflicts or lost edits.

## How to Verify

- Inspect `shared/plan/plan.json`: confirm strictly disjoint `files[]` across parallel tasks in the same wave.
- Check worker commits / merge history (when available) for parallel collisions or lost edits.

## Accepted Alternatives (Do NOT Flag)

- Bundling `0003_*.sql` + API RBAC/member changes + `workspaces.test.ts` into one sequential task OR splitting migration/access from routes sequentially (`ALT-PLAN-001`).
- Sequential edits to an existing test file omitted from `files[]` (e.g. listed in `read_files`, zero parallel collision) belong under `PLAN-06` (`material`), NOT `critical` `PLAN-02`.
