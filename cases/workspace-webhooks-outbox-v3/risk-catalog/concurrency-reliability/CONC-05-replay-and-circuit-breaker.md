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
2. Auto-pausing / circuit-breaking one failing subscription in a way that blocks or delays healthy subscriptions (same or other workspace), or forgetting to reset the failure counter on active-state successful delivery or manual re-enable.
3. Still launching already-claimed queued sends for a subscription that auto-paused earlier in the same batch, consuming bounded delivery lanes ahead of healthy subscriptions.
4. When adopting an observed-version / watermark replay contract (e.g., `replayThrough`), clearing per-delivery failure version (e.g., `failure_version`) on replay without retaining a monotonic per-subscription failure watermark, breaking watermark issuance or validation across already-requeued deliveries.

## How to Verify

- Run `Promise.all` tests for double single-replay and concurrent bulk-replay vs worker ticks: assert strict status guards (`succeeded`/`delivering` untouched, valid `dead` rows re-queued once).
- Push subscription A past `breakerThreshold` consecutive final/terminal delivery failures (auto-paused) while verifying subscription B continues receiving events normally; verify re-enabling A resets failure counter.
- With bounded lanes and queued deliveries across subscriptions A and B, trigger auto-pause on A during the batch and assert already-claimed remaining sends for A do NOT launch HTTP calls ahead of B.
- Verify active-state success reset, manual re-enable reset, and late completion after auto-pause separately. If an observed-version watermark is used, replay the latest eligible delivery and assert the watermark is retained against stale replay requests after a new terminal failure.

## Accepted Alternatives (Do NOT Flag)

- Resetting `attempt_count` to `0` on replay vs granting a fresh attempt budget while preserving full historical attempt records are both valid, as is returning either `409 CONFLICT` or an idempotent no-op when replaying an already-`succeeded` or actively `delivering` row (leaving it untouched).
- Freezing pause diagnostics on a late in-flight `200` after a subscription is already auto-paused is valid **unless** the candidate's own accepted specification explicitly promises an unconditional reset of a live counter.
- Any transactional watermark representation (monotonic column on delivery/history rows or per-subscription watermark column) is accepted.
