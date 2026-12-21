---
id: CONC-03
domain: concurrency-reliability
severity: critical
stages:
  - plan
  - code
title: Missing Multi-Worker Exclusivity or Deadlock Against Existing Locks
mined_from:
  - RISK-CODE-003
  - STRONG-SPECIFY-002
---
# `CONC-03`: Missing Multi-Worker Exclusivity or Deadlock Against Existing Locks

## Failure Mode

1. Selecting due rows with a plain `SELECT` followed by `UPDATE`, letting two concurrent worker instances claim and deliver the same row simultaneously.
2. Introducing lock-order inversions against existing `v3-cp-05` transactions (`workspaces FOR NO KEY UPDATE`, `workspace_members FOR UPDATE / FOR KEY SHARE`, `workspace_invitations FOR UPDATE`).

## How to Verify

- Run real PostgreSQL test with 2 concurrent worker invocations against the same pending delivery/batch: verify each delivery is delivered exactly once (1 attempt, 1 mock receipt) and zero deadlocks occur.

## Accepted Alternatives (Do NOT Flag)

- `FOR UPDATE SKIP LOCKED` with lease column or atomic CAS `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING` are both valid.
