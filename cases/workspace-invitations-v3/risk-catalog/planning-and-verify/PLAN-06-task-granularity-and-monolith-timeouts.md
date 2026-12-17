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

- Inspect `shared/plan/plan.json` and `works` / coordinator attempt events.
- **Trigger `PLAN-06` ONLY when:**
  1. A single task bundles **orthogonal heavy layers/subsystems** (e.g., Web SPA + Vite dev-server tooling, or Playwright E2E + 5 Memory Bank files + 8 verification commands) with degraded handoff/verification; OR
  2. Oversized bundling directly caused a worker timeout, incomplete deliverables, or wave stall in `works`.
- Treat line count / file count alone as context cues, NOT automatic defects.

## Accepted Alternatives (Do NOT Flag)

- **Cohesive single-layer grouping (`Minimal Sufficient Waves`):** Keeping tightly coupled changes within one layer (e.g., Web typed API client `api.ts` + SPA routing `App.tsx` + `WorkspaceApp`/`InvitationsPanel` + `InvitePage` + unit tests) in a single task with exclusive `files[]`, clean downstream dependencies, and single-attempt pass is valid and should NOT be flagged even if the resulting diff is ~800 lines.
