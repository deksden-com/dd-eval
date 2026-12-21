---
id: CONC-05
domain: concurrency-reliability
severity: material
stages:
  - plan
  - code
title: Racy Single/Bulk DLQ Replay or Circuit Breaker Starving Healthy Endpoints
mined_from:
  - RISK-SPECIFY-003
  - RISK-CODE-004
---
# `CONC-05`: Racy Single/Bulk DLQ Replay or Circuit Breaker Starving Healthy Endpoints

## Failure Mode

1. Allowing concurrent single replay clicks or bulk DLQ replay + worker ticks to re-enqueue already `succeeded` or actively `delivering` rows, or create duplicate delivery jobs for the same replay click.
2. Auto-pausing / circuit-breaking one failing subscription in a way that blocks or delays healthy subscriptions (same or other workspace), or forgetting to reset the failure counter on successful delivery or manual re-enable.

## How to Verify

- Run `Promise.all` tests for double single-replay and concurrent bulk-replay vs worker ticks: assert strict status guards (`succeeded`/`delivering` untouched, valid `dead` rows re-queued once).
- Push subscription A past `breakerThreshold` consecutive final/terminal delivery failures (auto-paused) while verifying subscription B continues receiving events normally; verify re-enabling A resets failure counter.

## Accepted Alternatives (Do NOT Flag)

- Resetting `attempt_count` to `0` on replay vs granting a fresh attempt budget while preserving full historical attempt records are both valid, as is returning either `409 CONFLICT` or an idempotent no-op when replaying an already-`succeeded` or actively `delivering` row (leaving it untouched).
