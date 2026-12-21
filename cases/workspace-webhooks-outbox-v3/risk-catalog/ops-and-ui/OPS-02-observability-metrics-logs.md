---
id: OPS-02
domain: ops-and-ui
severity: material
stages:
  - plan
  - code
title: Incomplete Attempt History, Workspace Queue Metrics, or Secret Logging
mined_from:
  - GOLD-CODE-003
---
# `OPS-02`: Incomplete Attempt History, Workspace Queue Metrics, or Secret Logging

## Failure Mode

1. Overwriting previous attempt info on retry instead of storing full attempt history (attempt number, timestamp, HTTP status or error class, truncated response snippet <= 1024 bytes, latency ms, correlation/delivery ID).
2. Missing workspace webhook summary/metrics (status counts, queue lag, subscription health/auto-paused count).
3. Logging raw webhook secrets, signatures, or full unbounded response bodies in worker logs.

## How to Verify

- Trigger a transient `500` then `200` retry: assert attempt history retains BOTH attempt 1 (`500`, snippet, latency) and attempt 2 (`200`, latency).
- Inspect workspace metrics response and confirm worker logs emit structured redacted JSON via `lib/logger.ts`.

## Accepted Alternatives (Do NOT Flag)

- Any clear field naming in attempt history and metrics responses is acceptable as long as all required operational signals are accurately computed and tenant-isolated.
