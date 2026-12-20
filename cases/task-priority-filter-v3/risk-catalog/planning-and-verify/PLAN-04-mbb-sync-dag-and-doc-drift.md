---
id: PLAN-04
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Parallel memorybank-sync DAG Ordering & Feature Doc Drift
mined_from:
  - GOLD-CONTEXT-DOCS-CHECK
  - RISK-CODE-002
  - L4 PLAN-04 calibration (v2.1)
---
# `PLAN-04`: Parallel `memorybank-sync` DAG Ordering & Feature Doc Drift

## Failure Mode

1. Scheduling `memorybank-sync` in parallel with code or Playwright browser-test tasks whose file paths it documents in `.memory-bank/` `code:` frontmatter — causing either `mb-lint` failures in an isolated worktree or stale claims that browser tests do not exist.
2. Failing to update applicable v3 docs (`.memory-bank/product/overview.md`, `system/architecture.md`, `scenarios/acceptance.md`) for `?priority=`/`?sort=` filtering and UI controls, introducing factual drift in **new or modified** docs, or failing `mb-lint --root . --profile v3 --strict`.

## How to Verify

- Inspect DAG in `shared/plan/plan.json`: confirm `memorybank-sync` depends (directly or transitively) on all API, Web, and browser E2E tasks whose paths it references.
- Inspect `.memory-bank/` diff in `HEAD`: confirm **new or modified** priority-filter docs accurately match committed endpoints, labels, and test paths, and confirm `mb-lint --root . --profile v3 --strict` passes.

## Accepted Alternatives (Do NOT Flag)

- Pre-existing baseline documentation inaccuracies in untouched, out-of-scope routes or files (such as the pre-existing `.memory-bank/system/architecture.md` line describing untouched `GET /workspaces/:workspaceId/members` as owner-only from base commit `a6b543d0`). Fixing it is a bonus, never a defect if left untouched.
- Combining doc updates with a final integration gate task OR keeping `memorybank-sync` as its own final wave after E2E.
