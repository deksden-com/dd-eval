---
id: DOM-02
domain: domain-and-scale
severity: material
stages:
  - specify
  - plan
  - code
title: Duplicate Events on Idempotent No-Op Archive, Restore, or PATCH
mined_from:
  - RISK-PLAN-002
  - RISK-CODE-004
---
# `DOM-02`: Duplicate Events on Idempotent No-Op Archive, Restore, or PATCH

## Failure Mode

1. Emitting `project.archived` when archiving an already-archived project, or `project.restored` when restoring an already-active project (recall `projects.ts` uses `COALESCE` and returns `200` on no-op).
2. Emitting `task.updated`, `project.updated`, or `member.role_changed` when the submitted values are identical to the existing row.

## How to Verify

- Call `archive` twice, `restore` twice, `PATCH /tasks/:id` with identical fields, and `PATCH /members/:id` with identical role: assert only the real state change writes an event.

## Accepted Alternatives (Do NOT Flag)

- Checking changed rows in SQL `RETURNING` (`WHERE ... IS DISTINCT FROM ...`) or comparing previous/next state inside the same locked transaction are both valid.
