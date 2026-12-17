---
id: PLAN-04
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Parallel memorybank-sync vs e2e-browser & Base Architecture Doc Drift
mined_from:
  - RISK-PLAN-004
  - golden_candidates (sol-luna-deep, sota-v22)
  - L4 plan-review (rev-memorybank-docs)
---
# `PLAN-04`: Parallel `memorybank-sync` vs `e2e-browser` & Base Architecture Doc Drift

## Failure Mode

1. Scheduling `memorybank-sync` in parallel with `e2e-browser` (or before code/test tasks finish):
   - In an isolated worktree before `e2e-browser` merges, `apps/web/tests/browser/invitations.spec.ts` does not exist yet! Either `mb-lint` fails checking `code:` frontmatter pointers, OR the docs worker falsely records `"Playwright invitation spec is absent"` even though E2E exists in `HEAD`.
2. Missing explicit ownership of final AC-8 MBB commit/lint boundary (`npm run lint:mb` / `pnpm run mb:lint`), or ignoring the pre-existing doc-vs-code contradiction between `.memory-bank/system/architecture.md` (claiming `GET /members` is owner-only) and `apps/api/src/routes/workspaces.ts` (allowing any member).

## How to Verify

- Inspect DAG in `shared/plan/plan.json`: `memorybank-sync` MUST depend on (transitively or directly) all feature/test tasks whose file paths it documents in `code:` frontmatter (including `e2e-browser`).
- Inspect `.memory-bank/` in `HEAD`: confirm v3 docs exist, accurately cite committed test/source paths, and `mb-lint` passes.

## Accepted Alternatives (Do NOT Flag)

- Sequencing `memorybank-sync` after `e2e-browser` vs updating docs cleanly in a final docs wave before final `reduce` verification — both work when pointers match committed files.
