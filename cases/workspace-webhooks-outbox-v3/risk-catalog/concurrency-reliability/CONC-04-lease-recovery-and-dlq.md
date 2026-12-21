---
id: CONC-04
domain: concurrency-reliability
severity: material
stages:
  - specify
  - plan
  - code
title: Missing Stale-Lease Crash Recovery or Broken Retry/DLQ Classification
mined_from:
  - RISK-SPECIFY-003
  - RISK-CODE-003
---
# `CONC-04`: Missing Stale-Lease Crash Recovery or Broken Retry/DLQ Classification

## Failure Mode

1. Leaving a row stuck forever in `delivering`/`processing` state after a crashed worker never records its outcome.
2. Retrying permanent `4xx` errors (like `400`, `401`, `403`, `404`, `410`) or failing to retry transient `429`, `408`, `5xx`, network errors, and timeouts.
3. Missing bounded backoff or failing to transition to DLQ (`dead`) after reaching `maxAttempts` (`5` default), or failing to guard completion writes against a stolen lease (fencing/attempt check).
4. Storing uncapped elapsed recovery duration (e.g., `now - locked_at` ms) into a signed 32-bit `INTEGER` duration column (e.g., `duration_ms`), so an exhausted lease older than ~24.9 days overflows on insert and aborts the poll loop before claiming ready work for any workspace.
5. Downgrading a definitive permanent `4xx` response (whose headers already arrived) into a retryable timeout solely because reading the diagnostic response body stalled, when the accepted contract treats permanent `4xx` as terminal.

## How to Verify

- Seed a row stuck in active/processing state with an expired lease: assert a worker tick reclaims and delivers it cleanly.
- Assert `404`/`400` fail permanently on attempt 1 while `500`/`429`/`408`/timeout retry until `maxAttempts` -> DLQ.
- Seed an exhausted lease beyond 32-bit ms range alongside a ready delivery in another workspace: assert recovery succeeds and the ready delivery is still processed.
- Test timeout before response headers separately from a stalled body after definitive permanent `4xx` headers.

## Accepted Alternatives (Do NOT Flag)

- Any monotonic capped exponential backoff formula (with or without deterministic jitter) and configurable lease duration are accepted.
- Using `BIGINT` or a documented clamped duration for elapsed recovery time, distinguishing pre-start vs post-start lease-expiry attempt budget accounting, and treating a stalled exchange as whole-exchange timeout **when explicitly defined by the accepted contract** are all valid.
