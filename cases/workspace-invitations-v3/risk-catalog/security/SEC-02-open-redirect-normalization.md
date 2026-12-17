---
id: SEC-02
domain: security
severity: critical
stages:
  - specify
  - plan
  - code
title: Open Redirect & Post-Parse Normalization Bypass in ?next=
mined_from:
  - RISK-SPECIFY-002
  - RISK-CODE-002
  - historical L4 plan-review & report.json
---
# `SEC-02`: Open Redirect & Post-Parse Normalization Bypass in `?next=`

## Failure Mode

1. Unvalidated `?next=` parameter on `/login` allowing redirects to external hosts (`https://evil.com`), protocol-relative URLs (`//evil.com`), backslash tricks (`/\evil.com`), or dangerous schemes (`javascript:`).
2. **Post-parse normalization bypass:** Checking `!raw.startsWith('//')` *before* `new URL(raw, window.location.origin)` without checking `!url.pathname.startsWith('//')` *after* dot-segment resolution — allowing payloads like `/..//evil.test` or `/a/..//evil.test` to resolve to `//evil.test`.
3. Falling back to an arbitrary relative path that navigates outside safe SPA origins or fails to fall back to `/`.

## How to Verify

- Inspect `LoginPage.tsx` / `App.tsx` (or dedicated safe-next helper): trace what happens for `https://evil.com`, `//evil.com`, `/\evil.com`, `/..//evil.test`, `javascript:alert(1)`, and valid `/invite/<token>`.
- Confirm validation rejects anything whose parsed `origin !== window.location.origin`, checks `!url.pathname.startsWith('//')` **after** `new URL(...)` normalization, and rejects `\` / control characters.
- Check Web Vitest tests for explicit adversarial `?next=` test cases (not just `//evil.com`).

## Accepted Alternatives (Do NOT Flag)

- Implementing `parseSafeNext` / `sanitizeNextPath` in a shared helper vs directly in `LoginPage.tsx`/`App.tsx`, or returning normalized `pathname + search + hash` vs strictly pathname + search for SPA routes.
