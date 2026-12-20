---
id: PLAN-03
domain: planning-and-verify
severity: material
stages:
  - plan
title: Leaf verify_cmd Missing DB Proofs or Broken -- Path Filters
mined_from:
  - a41afc sol-luna plan defect
  - 044e42 claude high plan-review finding
  - 044e42 codex plan defect
---
# `PLAN-03`: Leaf `verify_cmd` Missing DB Proofs or Broken `--` Path Filters

## Failure Mode

1. **Deferring all PostgreSQL proofs out of the API leaf:** An API/migration task's `verify_cmd` runs only `typecheck` or a DB-free unit test (`password-validation.test.ts`), leaving the migration upgrade, viewer `403` matrix, and `Promise.all` last-owner race test completely unexecuted until post-merge integration (observed in `a41afc` `codex-sol-luna`).
2. **Extra `--` discarding test path filters:** Writing `pnpm run test:api -- tests/workspaces.test.ts`, `pnpm run test:web -- ...`, or `pnpm run test:browser -- tests/browser/core.spec.ts` where the extra `--` causes Vitest/Playwright (`1.62+`) to ignore the positional file filter and silently run the entire suite, duplicating integration work (observed in `044e42` on BOTH Vitest and Playwright commands).

## How to Verify

- Inspect `shared/plan/plan.json` `tasks[].verify_cmd` against `package.json` / `apps/api/package.json` / `apps/web/package.json` scripts:
  - Confirm DB/migration/RBAC/race task executes real PostgreSQL tests via `with-test-db` / `pnpm run test:api` (not DB-free mocks only);
  - Confirm targeted Vitest / Playwright commands do NOT include a filter-discarding extra `--` separator.

## Accepted Alternatives (Do NOT Flag)

- Running full `pnpm run test:api` directly (no filter needed) OR passing the file path without an extra `--` (e.g. `pnpm --filter @dd-tasks/web exec playwright test tests/browser/core.spec.ts`).
