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

1. Overwriting previous attempt info on retry instead of storing full attempt history (attempt number, timestamp, HTTP status or error class, truncated response snippet <= 1024 bytes by default, latency ms, correlation/delivery ID).
2. Missing workspace webhook summary/metrics (status counts, queue lag, subscription health/auto-paused count).
3. Logging raw webhook secrets, signatures, or full unbounded response bodies in worker logs.
4. Retaining NUL (`\u0000`) bytes in `response_snippet` destined for a PostgreSQL `TEXT` column, causing attempt `INSERT` failure (SQLSTATE `22021`) that rolls back delivery finalization, loses attempt history, and causes repeated re-delivery even after `HTTP 200 OK`.
5. Losing started attempt rows on non-exhausted lease reclaim (creating attempt-number gaps when fencing discards the stale completion), or failing to default the response snippet limit to `1024` bytes / leaving env overrides unbounded or unvalidated (allowing non-positive values or unbounded streaming reads).

## How to Verify

- Trigger a transient `500` then `200` retry: assert attempt history retains BOTH attempt 1 (`500`, snippet, latency) and attempt 2 (`200`, latency).
- Return `HTTP 200` from a local receiver with `\u0000` in the body: assert attempt finalization commits cleanly with a bounded PG-compatible snippet and no reclaim loop.
- Trigger non-exhausted stale-lease reclaim after an attempt starts and verify attempt history remains gap-free, and verify the default response snippet limit is `1024` bytes with bounded streaming read termination and validated config bounds.
- Inspect workspace metrics response and confirm worker logs emit structured redacted JSON via `lib/logger.ts`.

## Accepted Alternatives (Do NOT Flag)

- Any clear field naming in attempt history and metrics responses is acceptable as long as all required operational signals are accurately computed and tenant-isolated.
- Stripping/replacing unsupported NUL/control bytes before persistence OR persisting only allowlisted safe diagnostic values are both valid.
- Treating `1024` bytes as the configurable default and allowing bounded, validated operator env overrides above `1024` (e.g., capped at `64 KiB`–`1 MiB` with streaming read termination and bounded persisted excerpts) is valid — do NOT require `1024` bytes to be a hard un-overridable ceiling.
