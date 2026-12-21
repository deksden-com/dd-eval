---
id: CONC-03
domain: concurrency-reliability
severity: critical
stages:
  - specify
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
3. Allowing a delivery lease to expire during an active HTTP send — either by leaving lease duration unvalidated against outbound request timeout, or by assigning a single shared lease deadline across a batch where batch size exceeds concurrency while only validating lease duration > single request timeout (instead of covering lane wait + full exchange deadline or renewing/checking per row before send). Completion fencing protects DB state, not duplicate outbound HTTP sends.

## Severity Calibration

- Rate as `critical` when `SKIP LOCKED`/atomic claiming is missing OR default configuration allows overlapping concurrent sends.
- Rate as `material` (misconfiguration-guard / boundary gap) when default and test configs have ample margin and overlap requires manually tightening valid operator env settings (note exact config values in evidence; note automated `risk-audit` counts card-level `critical` when triggered).

## How to Verify

- Run real PostgreSQL test with 2 concurrent worker invocations against the same pending delivery/batch: verify each delivery is delivered exactly once (1 attempt, 1 mock receipt) and zero deadlocks occur.
- Check both default settings and accepted operator timing ranges (batch size, concurrency, outbound request timeout, lease duration) to verify later queued rows in a batch cannot outlive their lease before sending.

## Accepted Alternatives (Do NOT Flag)

- `FOR UPDATE SKIP LOCKED` with lease column or atomic CAS `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING` are both valid.
