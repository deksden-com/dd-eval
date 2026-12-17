---
id: PLAN-03
domain: planning-and-verify
severity: material
stages:
  - plan
title: Unsatisfiable verify_cmd Env Guards or DB-Free Test Skipping
mined_from:
  - L4 report.json critical_defects
  - L4 plan-review (rev-ops-observability, rev-db-migrations)
---
# `PLAN-03`: Unsatisfiable `verify_cmd` Env Guards or DB-Free Test Skipping

## Failure Mode

1. Prepending `test -n "${DD_TASKS_TEST_ADMIN_URL:-}" && ...` to task `verify_cmd` while running under an orchestrator shell that does not export `DD_TASKS_TEST_ADMIN_URL` — causing deterministic failure & 3 wasted repair rounds even when `with-test-db.ts` can auto-manage Postgres or default `127.0.0.1:55433` is available.
2. Assigning a task `verify_cmd` that runs only DB-free Drizzle metadata tests (`vitest -t "Drizzle contract"`) or typecheck while deferring real `0003` SQL migration execution & real PostgreSQL integration checks with no task owning explicit migration proof.
3. Relying on `verify_cmd` that diverges from `plan.md` or omits `with-test-db.ts` DB-backed runs for DB tasks.

## How to Verify

- Inspect `verify_cmd` on every task in `shared/plan/plan.json`: ensure DB-backed and browser tasks run cleanly without requiring pre-populated external `DD_TASKS_TEST_ADMIN_URL` (unless the command itself provisions an ephemeral DB / invokes the repo's `with-test-db.ts` fallback cleanly) and actually exercise PostgreSQL migration `0003` + HTTP + race tests.

## Accepted Alternatives (Do NOT Flag)

- Using standard `pnpm run test:api`, `pnpm run test:browser`, or self-contained ephemeral Postgres helpers in `verify_cmd`, provided they run deterministically inside isolated worktree execution and final integration.
