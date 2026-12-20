---
id: UI-02
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Filtered-Empty State Confusion & listError vs mutationError Separation
mined_from:
  - GOLD-SPECIFY-002
  - aa940e plan-review FIND-003
  - 434e4a plan-review FIND-001
---
# `UI-02`: Filtered-Empty State Confusion & `listError` vs `mutationError` Separation

## Failure Mode

1. Rendering the generic empty-project message (or rendering nothing) when an active priority filter matches zero tasks — the filtered-empty state must be clearly distinct from an empty project (with an unfiltered project showing the empty-project state or blank list without misleading "no matching tasks" copy).
2. Showing the filtered-empty message **while loading** (before `listTasks` resolves) or **after a failed `listTasks` request** (`listError !== null`), falsely telling the user no tasks match when the API actually errored.
3. Mixing `listError` and `mutationError` into a single state flag or hiding the confirmed task list / valid filtered-empty state when a create/edit/delete mutation fails; OR rendering two simultaneous `role="alert"` nodes that break `getByRole("alert")` uniqueness checks in existing tests.

## How to Verify

- Inspect `apps/web/src/TasksPanel.tsx`: confirm distinct filtered-empty branch guarded by `!loading` (or `listLoaded`) and `!listError` and active priority filter (`!== "all"`), and confirm `listError` and `mutationError` do not falsely trigger empty state or wipe confirmed tasks.
- Check rendered error alerts: ensure normal failure flows keep `role="alert"` unambiguous (e.g. single alert slot `listError ?? mutationError`).
- Inspect `apps/web/src/TasksPanel.test.tsx`: verify tests distinguish filtered-empty vs empty project (and ideally failed `listTasks` vs empty result).

## Accepted Alternatives (Do NOT Flag)

- Providing a `"Clear filter"` button inside the filtered-empty state is good UX but optional — do NOT penalize its omission unless the candidate's own `spec.md` promised it and dropped it.
- Showing a distinct empty-project copy (e.g. `"No tasks yet."`) vs keeping the minimal baseline empty list when no filter is active, as long as the filtered-empty message is clearly distinct and existing tests pass.
- **Stage scoping:** Do NOT flag `plan` for omitting `code`-only React state variable names (`listLoaded`, `listError`, `mutationError`) unless the plan merges errors or triggers filtered-empty before load succeeds.
