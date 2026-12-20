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

Assigning the same file (especially `apps/web/src/TasksPanel.tsx`, `apps/web/src/api.ts`, `apps/api/src/routes/tasks.ts`, or `apps/web/tests/browser/core.spec.ts`) to two parallel tasks without a `depends_on` edge, causing merge conflicts or lost edits.

## How to Verify

- Inspect `shared/plan/plan.json`: verify parallel tasks in the same wave have strictly disjoint `files[]`.
- Inspect worker commits / merge history (when available): verify no parallel collision caused lost edits or unresolved merge conflicts.

## Accepted Alternatives (Do NOT Flag)

- Both 2-wave (`API + Web -> Browser/Docs`) and 3-wave (`API -> Web -> Browser -> Docs`) DAGs are valid when `files[]` never collide (`ALT-PLAN-001`).
- Sequential edits to an existing test file omitted from `files[]` (e.g. listed in `read_files`, zero parallel collision) or missed static `fetch` stub instructions belong under `PLAN-05` (`material`), NOT `critical` `PLAN-02`.
