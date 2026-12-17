---
id: PLAN-05
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Missing Boundary/Invariant Coverage & Monolithic Vitest 5000ms Timeouts
mined_from:
  - L4 report.json critical_defects
---
# `PLAN-05`: Missing Boundary/Invariant Coverage & Monolithic Vitest `5000ms` Timeouts

## Failure Mode

1. **Missing boundary/negative API coverage:** Testing `expiresAt - createdAt` only for default `168h` (missing `ttlHours` boundaries `1` and `720`, non-int/out-of-range `400`), omitting wrong-email `403`, unknown token `404`, non-member `404`, `owner`-role invite accept, or `expired -> reissue -> old token 409`.
2. **Weak race/E2E assertions:** Leaving out timestamp checks in double-accept, failing to match winning HTTP request to persisted DB row in `accept-vs-revoke`, or writing conditional E2E revocation checks (`if no Accept button || API returns 409`) that weaken end-to-end proof.
3. **Oversized `it()` blocks hitting Vitest default `5000ms` timeout:** Bundling full DB migrations + multiple HTTP calls + race scenarios into a single Vitest `it(...)` block without explicit timeout (`{ timeout: 15000 }` / separate `it()` blocks), causing flaky `test:api` or `test:web` timeouts under runner load.

## How to Verify

- Inspect `apps/api/tests/*.test.ts` and `apps/web/tests/browser/*.spec.ts` (and `plan.json` proof obligations): confirm focused test cases cover boundaries (`1`, `720`), full HTTP status matrix, DB winner/loser assertions on both races, multi-user + revoked Playwright E2E, and zero `5000ms` monolithic `it()` traps.

## Accepted Alternatives (Do NOT Flag)

- Splitting scenarios into multiple focused `it()` blocks vs giving long DB/browser integration tests generous Vitest timeouts (`15000–30000ms`).
