---
id: PLAN-06
domain: planning-and-verify
severity: material
stages:
  - plan
title: Oversized Monolithic Tasks Exceeding Worker Timeouts
mined_from:
  - L4 report.json critical_defects
---
# `PLAN-06`: Oversized Monolithic Tasks Exceeding Worker Timeouts

## Failure Mode

Bundling too many heavy responsibilities into one worker task in `shared/plan/plan.json`, such as:
- Combining `App.tsx`, `App.test.tsx`, `WorkspaceApp.tsx`, `WorkspaceApp.test.tsx`, `InvitePage.tsx`, and `api.ts` (~1,000+ changed lines) into a single task; OR
- Bundling multi-user Playwright E2E + 5 Memory Bank v3 documents + all 8 objective verification commands into one terminal worker.

Even on strong models, monolithic tasks risk hitting worker wall-clock / turn budgets and blocking downstream waves.

## How to Verify

- Inspect `shared/plan/plan.json`: check task decomposition balances wave modularity (~2–5 focused files or single cohesive surface per task, with separate tasks for API backend, Web UI/routing vs E2E vs Memory Bank sync).
- Check `flow` / coordinator `works` events if any worker timed out due to oversized scope.

## Accepted Alternatives (Do NOT Flag)

- 4–8 focused tasks across 2–4 waves (e.g., DB+API, Web UI, API/Contract tests, Browser E2E, MBB sync) are all healthy; only flag when a single task bundles unrelated heavy layers (~800+ lines across multiple subsystems) and/or caused worker timeouts.
