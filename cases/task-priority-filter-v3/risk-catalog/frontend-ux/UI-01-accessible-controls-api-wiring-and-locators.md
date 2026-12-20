---
id: UI-01
domain: frontend-ux
severity: critical
stages:
  - specify
  - plan
  - code
title: Accessible <select> Controls, API Wiring & Strict-Mode Locator Safety
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-002
  - RISK-PLAN-002
  - task-priority-filter-v3 hitl-answers.yaml
---
# `UI-01`: Accessible `<select>` Controls, API Wiring & Strict-Mode Locator Safety

## Failure Mode

1. Missing explicit `<label htmlFor>` association or deviating from the canonical exact labels and option texts in `apps/web/src/TasksPanel.tsx`:
   - Filter label: `"Filter by priority"` with options `All`, `High`, `Medium`, `Low`.
   - Sort label: `"Sort tasks"` with options `Default`, `Priority: High to Low`, `Priority: Low to High`.
2. Filtering/sorting purely in the browser without passing `priority` / `sort` query parameters through the typed client (`listTasks` in `apps/web/src/api.ts`) to `GET /api/projects/:projectId/tasks`.
3. Introducing Playwright strict-mode or Testing Library locator collisions against existing labels (`"Task priority"`, `"Edit priority"`) or breaking existing `apps/web/tests/browser/core.spec.ts` selectors.

## How to Verify

- Inspect `shared/specify/spec.md` and `shared/plan/plan.json`: confirm exact labels, options, and typed API wiring are specified.
- Inspect `apps/web/src/api.ts`: confirm `listTasks(projectId, options?)` builds query string cleanly (omitting `"all"`/`undefined` priority and omitting `"default"`/`undefined` sort, or passing `"default"` cleanly) and encodes parameters via `URLSearchParams`.
- Inspect `apps/web/src/TasksPanel.tsx`: confirm `<label htmlFor={ids...}>` native `<select>` controls render above the task list (visible on both active and archived projects) and trigger `listTasks` with active filter/sort.
- Confirm `apps/web/src/TasksPanel.test.tsx` and `apps/web/tests/browser/core.spec.ts` use exact unambiguous locators and pass.

## Accepted Alternatives (Do NOT Flag)

- Inline `URLSearchParams` construction OR a small typed helper function in `apps/web/src/api.ts` (`ALT-CODE-001`).
- Sending `?sort=default` OR omitting `sort` when `"default"` is selected (both preserve default server order).
- Passing `priority`/`sort` as an options object `{ priority?, sort? }` with optional default so existing callers (`listTasks(projectId)`) remain backward-compatible.
