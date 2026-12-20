---
id: UI-03
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Project-Switch Reset, Archive Persistence, Async Races & Post-Mutation Order
mined_from:
  - aa940e plan-review FIND-003
  - 434e4a plan-review FIND-001
  - 434e4a plan-review FIND-002
---
# `UI-03`: Project-Switch Reset, Archive Persistence, Async Races & Post-Mutation Order

## Failure Mode

1. **Spurious fetch on project switch:** `WorkspaceApp.tsx` renders `<TasksPanel project={project} />` without `key={project.id}`. Resetting `priorityFilter`/`sortOrder` in a separate `useEffect([projectId])` fires a transient `listTasks(newProjectId, oldFilter)` request before resetting to `All`/`Default`.
2. **Wiping filter/sort on archive/restore:** Keying reset logic on the `project` object reference instead of `project.id`, causing archive/restore (which returns a new `project` object with the same `id`) to unexpectedly drop active filter/sort.
3. **Stale async overwrite:** Rapid filter/sort changes, project switches, OR an **in-flight `GET listTasks` racing against a local `create`/`update`/`delete` mutation** (e.g. `Add task` enabled while `listTasks` is pending and local mutation does not bump the request counter/generation guard), allowing an older `GET` response to overwrite the newer selection or wipe a newly created/updated task.
4. **Post-mutation filter/sort drift:** After `createTask` / `updateTask` / `deleteTask`, blindly appending the created task even when it does not match the active priority filter, leaving a task visible out of sort order, or breaking equal-timestamp tie-breaking using `localeCompare` instead of ASCII/code-unit comparison (`a.id < b.id ? -1 : a.id > b.id ? 1 : 0`) matching PostgreSQL `ORDER BY created_at ASC, id ASC`.

## How to Verify

- Inspect `apps/web/src/TasksPanel.tsx` (and `WorkspaceApp.tsx` if edited): confirm filter/sort reset triggers on `project.id` synchronously before the fetch effect runs (or via `key={project.id}` in `WorkspaceApp.tsx`), preserves filter/sort across archive/restore, and guards `listTasks` responses against both newer fetches AND local mutations (e.g. bumping request counter on mutation or disabling mutations while loading).
- Inspect `onCreate`, `onSave`, and `onDelete`: confirm post-mutation state either re-fetches `listTasks(projectId, activeOptions)` OR locally filters and sorts using `Date.parse(createdAt)` + ASCII `id` tie-breaker.

## Accepted Alternatives (Do NOT Flag)

- **Reset mechanism:** Synchronous render-phase reset (`prevProjectId` state comparison inside `TasksPanel`) OR adding `key={project.id}` on `<TasksPanel>` in `WorkspaceApp.tsx` (both eliminate the spurious fetch and keep archive/restore stable).
- **Post-mutation sync:** Re-fetching `listTasks(projectId, activeOptions)` after mutation (with updated `TasksPanel.test.tsx` stubs) OR accurate local filtering/sorting with `Date.parse(createdAt)` + code-unit `id` comparison.
- **Stage scoping:** Do NOT flag `plan` for omitting `code`-only ref/effect syntax (`requestIdRef`, `prevProjectId`, `active`) unless the plan prescribes an unsafe `useEffect` reset or conflicting mutation strategy.
