---
id: PLAN-04
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Parallel memorybank-sync DAG Ordering & Role Documentation Drift
mined_from:
  - a41afc neon-hydrogen plan-review FIND-008
  - a41afc sol-luna code-review (memorybank-docs x3)
  - L4 PLAN-04 calibration (v2.1)
---
# `PLAN-04`: Parallel `memorybank-sync` DAG Ordering & Role Documentation Drift

## Failure Mode

1. Scheduling `memorybank-sync` in parallel with code or E2E tasks whose paths it documents in `.memory-bank/` `code:` frontmatter.
2. Introducing or leaving factual contradictions in **L3-scope modified** `.memory-bank/` docs:
   - In `system/architecture.md`: failing to distinguish `GET /members` (readable by `owner`/`member`/`viewer`) from `POST`/`PATCH`/`DELETE /members` (`owner`-only) — note that in L3, member management IS directly in scope (unlike L4!).
   - In `product/overview.md`, `engineering/standards.md`, or `scenarios/acceptance.md` (including outdated lines left in a file modified for L3): stale error order missing `404(:userId)` or claiming archived task writes always return `409` without noting `viewer` gets `403` first; describing `owner` as "only creator" instead of assignable role; claiming `member` cannot create projects; or misstating `{ exact: true }` support between Playwright and Testing Library `getByRole`.
   - Failing `mb-lint --root . --profile v3 --strict`.

## How to Verify

- Inspect DAG in `shared/plan/plan.json`: confirm `memorybank-sync` depends (directly or transitively) on all code/E2E tasks whose paths it cites.
- Inspect `.memory-bank/` diff in `HEAD`: verify accurate `0003` migration, RBAC matrix, `GET` vs mutating `/members`, error precedence (`401->404->403->404(:userId)->400->404/409`), `viewer` `403`-before-`409`, and passing `mb-lint --root . --profile v3 --strict`.

## Accepted Alternatives (Do NOT Flag)

- Pre-existing inaccuracies in untouched, out-of-scope baseline helpers/docs unrelated to roles, members, error order, or project/task RBAC.
