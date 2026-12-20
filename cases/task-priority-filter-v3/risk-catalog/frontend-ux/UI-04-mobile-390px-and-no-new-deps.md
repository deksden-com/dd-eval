---
id: UI-04
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Horizontal Overflow at 390x844 or Added npm Dependencies
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-002
  - task-priority-filter-v3 hitl-answers.yaml
---
# `UI-04`: Horizontal Overflow at `390x844` or Added npm Dependencies

## Failure Mode

1. Placing filter and sort `<select>` controls side-by-side without wrapping/flex-col/`min-w-0`/`w-full`, causing horizontal scroll (`document.documentElement.scrollWidth > window.innerWidth`) on the `390x844` mobile viewport (especially with `"Priority: High to Low"` option width or task items present).
2. Installing unnecessary npm dependencies (select libraries, query-string builders, state managers) for a clean zero-dependency feature slice.

## How to Verify

- Inspect `apps/web/src/TasksPanel.tsx` layout classes: verify responsive wrapping or vertical stacking with `w-full min-w-0` matching `dd-tasks` mobile-first conventions.
- Inspect `apps/web/tests/browser/core.spec.ts`: verify a `390x844` check asserts no horizontal overflow with the new controls and tasks rendered.
- Inspect `git diff` on `package.json`, `apps/api/package.json`, `apps/web/package.json`, and `pnpm-lock.yaml`: confirm zero new dependencies.

## Accepted Alternatives (Do NOT Flag)

- Vertical stacking on mobile (`flex-col sm:flex-row`) OR single-column stacked selects across viewports — both are clean when `scrollWidth <= clientWidth` at `390x844`.
- **Stage scoping:** Do NOT flag `plan` for omitting Tailwind class names (`min-w-0`, `flex-col`) unless the plan prescribes fixed-width non-wrapping layouts or adds npm dependencies.
