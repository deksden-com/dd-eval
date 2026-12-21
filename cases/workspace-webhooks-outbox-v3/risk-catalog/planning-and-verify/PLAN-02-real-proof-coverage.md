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

1. Mocking out PostgreSQL or `fetch`/HTTP layer in integration tests where real multi-worker exclusivity, rollback atomicity, stale-lease recovery, raw-body HMAC verification, redirect blocking, timeout/body-size cap, or bulk-replay races are supposed to be proven.
2. Omitting a live local HTTP mock-receiver Playwright E2E flow covering end-to-end delivery (`200`), failure/DLQ/auto-pause (`500`), replay recovery, secret rotation, and `member`/`viewer` access denial.

## How to Verify

- Confirm `apps/api/tests/` uses real temporary PostgreSQL + real local `node:http` receiver for delivery/SSRF/HMAC/concurrency/recovery tests.
- Confirm `apps/web/tests/browser/` runs a live end-to-end webhook scenario against a local HTTP mock receiver in headless Chromium.

## Accepted Alternatives (Do NOT Flag)

- Injecting a custom DNS lookup stub specifically for deterministic DNS-rebinding tests is valid and encouraged alongside real socket tests against `127.0.0.1`.
