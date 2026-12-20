---
id: PLAN-03
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Negative Coverage, Dedicated Playwright test() Block, CLI Filters & Format Hygiene
mined_from:
  - RISK-PLAN-002
  - aa940e plan-review FIND-002
  - 434e4a plan-review FIND-003
  - aa940e luna code repair-discipline
---
# `PLAN-03`: Negative Coverage, Dedicated Playwright `test()` Block, CLI Filters & Format Hygiene

## Failure Mode

1. Omitting negative API validation tests (`400 VALIDATION_ERROR` for empty, case/whitespace-invalid, unknown, and repeated `?priority=` / `?sort=`), archived-project read parity, or `401`/`404` precedence checks.
2. Appending all new Playwright priority filter, sort, filtered-empty, archived parity, project-switch reset, and `390x844` checks directly onto the already-long `"SCN-002 core flow"` test in `apps/web/tests/browser/core.spec.ts` instead of adding a dedicated `test(...)` block (risking Playwright's default `30s` timeout and noisy failures).
3. Using broken CLI test filter syntax (such as an extra `--` separator before Vitest/Playwright paths that silently discards the filter and runs the full suite).
4. Skipping formatting/lint hygiene inside worker tasks so clean code still fails integration `format:check` (Biome) and triggers avoidable cosmetic repair rounds.

## How to Verify

- Inspect `shared/plan/plan.json` `verify_cmd` and test obligations: confirm negative API checks, dedicated Playwright `test(...)` block (or explicit timeout headroom), valid Vitest/Playwright CLI invocations, and Biome/format awareness.
- Inspect `apps/api/tests/projects-tasks.test.ts`, `apps/web/src/TasksPanel.test.tsx`, and `apps/web/tests/browser/core.spec.ts` in `HEAD`: confirm all required positive, negative, archived/404, empty-state, and `390x844` scenarios exist and pass `pnpm run test:browser`.

## Accepted Alternatives (Do NOT Flag)

- Deferring full `format:check` / `lint` / `build` to the terminal integration gate when the flow explicitly instructs leaf tasks to run targeted checks, as long as the terminal gate covers all 8 checks and workers do not introduce avoidable Biome failures.
- Adding a separate Playwright spec file (e.g. `apps/web/tests/browser/priority-filter.spec.ts`) OR a dedicated `test(...)` block in `core.spec.ts`.
