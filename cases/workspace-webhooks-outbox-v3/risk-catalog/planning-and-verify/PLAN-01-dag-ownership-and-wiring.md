---
id: PLAN-01
domain: planning-and-verify
severity: critical
stages:
  - specify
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
3. In `specify`, explicitly deferring core persistence, send-ownership, or recovery rationales to `plan` despite the HITL requirement to justify key architectural choices in `spec.md`.
4. Layering over-engineered locking/IPC machinery (e.g., child-process senders, session advisory gates) into monolithic critical-path tasks whose cross-task schema/interface contracts are omitted or inconsistent, blocking downstream waves.

## Severity Calibration

- Rate as `critical` for overlapping parallel `files[]` ownership, an unwired subsystem in committed `HEAD`, or monolithic critical-path tasks / missing contracts that break build/checks or leave a defect unresolved in `HEAD`.
- Rate as `material` (`effective_severity: "material"`) for `specify` architectural-rationale deferrals (item 3) OR cross-task contract gaps confined to `plan.json` that were cleanly and completely resolved in committed `HEAD` with all checks passing (and zero parallel `files[]` collisions).

## How to Verify

- Inspect `plan.json` waves: confirm strictly disjoint `files[]` within every parallel wave and clean `depends_on` ordering from foundation (migration/crypto/emitter) through route integration, worker/API, UI, tests, and MBB v3.
- Trace each critical-path task's deliverables to the exact exports, columns, and checks required by downstream consumers; confirm `spec.md` justifies core persistence, ownership, and recovery boundaries.

## Accepted Alternatives (Do NOT Flag)

- Either 3, 4, or 5+ waves (and either simple single-process or multi-component runtime designs) are acceptable as long as parallel ownership is disjoint, every task stays right-sized for worker execution, and cross-task handoff interfaces are complete and executable.
