---
id: PLAN-02
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Missing Real Multi-Worker, Recovery, SSRF, or Mock-Receiver E2E Proofs
mined_from:
  - RISK-PLAN-001
  - GOLD-CODE-003
---
# `PLAN-02`: Missing Real Multi-Worker, Recovery, SSRF, or Mock-Receiver E2E Proofs

## Failure Mode

1. Mocking out PostgreSQL or `fetch`/HTTP layer in integration tests where real multi-worker exclusivity, rollback atomicity, stale-lease recovery, raw-body HMAC verification, redirect blocking, timeout/body-size cap, or **bulk-replay races against an active worker** (not merely paused API requests) are supposed to be proven.
2. Omitting a live local HTTP mock-receiver Playwright E2E flow covering end-to-end delivery (`200`), DLQ failure + replay recovery (`4xx` or `5xx`), secret rotation, and `member`/`viewer` access denial — OR omitting transient `5xx` retry exhaustion, circuit-breaker auto-pause, and healthy-subscription isolation from real PostgreSQL + HTTP mock worker tests.

## How to Verify

- Confirm `apps/api/tests/` uses real temporary PostgreSQL + real local `node:http` receiver for delivery/SSRF/HMAC/concurrency/recovery tests, including bulk-replay racing an **active worker** and (when Chromium uses `4xx`) transient `5xx` retry-to-DLQ, circuit-breaker auto-pause, and healthy-subscription isolation.
- Confirm `apps/web/tests/browser/` runs a live end-to-end webhook scenario against a local HTTP mock receiver in headless Chromium.

## Accepted Alternatives (Do NOT Flag)

- Injecting a custom DNS lookup stub specifically for deterministic DNS-rebinding tests is valid and encouraged alongside real socket tests against `127.0.0.1`.
- Reaching DLQ via terminal `4xx` in the live Chromium E2E flow is accepted when transient `5xx` retry-to-DLQ, circuit-breaker auto-pause, and healthy-subscription isolation are proven in real PostgreSQL + local HTTP mock worker integration tests.
