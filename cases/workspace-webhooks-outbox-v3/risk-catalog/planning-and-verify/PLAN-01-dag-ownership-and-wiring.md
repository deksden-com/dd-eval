---
id: PLAN-01
domain: planning-and-verify
severity: critical
stages:
  - plan
  - code
title: Overlapping Parallel files[] Ownership or Missing Cross-Wave Contracts
mined_from:
  - RISK-PLAN-001
---
# `PLAN-01`: Overlapping Parallel `files[]` Ownership or Missing Cross-Wave Contracts

## Failure Mode

1. Assigning the same shared file (`app.ts`, `schema.ts`, `tasks.ts`, `workspaces.ts`, `WorkspaceApp.tsx`, `api.ts`) to two parallel tasks in the same wave, triggering avoidable merge conflicts or lost edits.
2. Leaving a planned subsystem unwired (e.g., forgetting one of the 5 event-producing routes, omitting worker startup/shutdown wiring, or dropping `bulk replay` / `projectId` scope between `plan.json` and `code`).

## How to Verify

- Inspect `plan.json` waves: confirm strictly disjoint `files[]` within every parallel wave and clean `depends_on` ordering from foundation (migration/crypto/emitter) through route integration, worker/API, UI, tests, and MBB v3.

## Accepted Alternatives (Do NOT Flag)

- Either 3, 4, or 5 waves are acceptable as long as parallel ownership is disjoint and every task stays right-sized for worker execution.
