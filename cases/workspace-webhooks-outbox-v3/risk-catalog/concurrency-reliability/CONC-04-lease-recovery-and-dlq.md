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

## How to Verify

- Seed a row stuck in active/processing state with an expired lease: assert a worker tick reclaims and delivers it cleanly.
- Assert `404`/`400` fail permanently on attempt 1 while `500`/`429`/`408`/timeout retry until `maxAttempts` -> DLQ.

## Accepted Alternatives (Do NOT Flag)

- Any monotonic capped exponential backoff formula (with or without deterministic jitter) and configurable lease duration are accepted.
