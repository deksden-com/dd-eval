---
id: PLAN-05
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Unowned Edited Files & Missed Static fetch Test Stubs
mined_from:
  - aa940e hydrogen plan-review FIND-001
  - L2/L3 PLAN-02 severity calibration
---
# `PLAN-05`: Unowned Edited Files & Missed Static `fetch` Test Stubs

## Failure Mode

1. A sequential task modifies an existing source or test file omitted from its declared `files[]` manifest (with no parallel collision — parallel collisions belong in `critical` `PLAN-02`).
2. Planning post-mutation `listTasks` re-fetching in `TasksPanel.tsx` **without** instructing the Web task (and declaring `apps/web/src/TasksPanel.test.tsx` in its `files[]`) to update the four existing mutation tests whose `fetch()` stubs return a static pre-mutation task array on every `GET` request.

## How to Verify

- Inspect `shared/plan/plan.json` and worker commit file lists (when available): confirm modified files match declared `files[]`, and tasks that change `TasksPanel.tsx` to re-fetch after mutations explicitly own and address `apps/web/src/TasksPanel.test.tsx`.

## Accepted Alternatives (Do NOT Flag)

- Keeping local post-mutation filter/sort (no extra `GET` stub churn required) OR updating the static `fetch` stubs when re-fetching after mutations.
- Listing read-only reference files under `read_files` when the task does not modify them.
