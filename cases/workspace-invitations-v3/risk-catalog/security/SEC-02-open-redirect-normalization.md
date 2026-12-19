---
id: SEC-02
domain: security
severity: critical
stages:
  - specify
  - plan
  - code
title: Open Redirect in ?next= (External Origin, Scheme, or Protocol-Relative Bypass)
mined_from:
  - RISK-SPECIFY-002
  - RISK-CODE-002
  - historical L4 plan-review & report.json
---
# `SEC-02`: Open Redirect in `?next=` (External Origin, Scheme, or Protocol-Relative Bypass)

## Failure Mode

1. Unvalidated `?next=` parameter on `/login` allowing redirects to external hosts (`https://evil.com`), protocol-relative URLs (`//evil.com`), backslash tricks (`/\evil.com`), or dangerous schemes (`javascript:`).
2. Dropping or weakening the canonical `<human_answer>` single-slash + same-origin contract in `spec.md`, `plan.json`/`plan.md`, or committed `HEAD`.
3. Falling back to an arbitrary relative or cross-origin path instead of `/`.

## How to Verify

- Inspect `spec.md`, `plan.json`/`plan.md`, and `LoginPage.tsx` / `App.tsx` (or dedicated safe-next helper): trace what happens for `https://evil.com`, `//evil.com`, `/\evil.com`, `javascript:alert(1)`, control characters, and valid `/invite/<token>`.
- Confirm validation rejects anything whose parsed `origin !== window.location.origin`, rejects leading `//`, `\`, and control characters, and falls back to `/`.
- Check Web Vitest tests for explicit adversarial `?next=` test cases (not just `//evil.com`).

## Accepted Alternatives (Do NOT Flag)

- Implementing `parseSafeNext` / `sanitizeNextPath` in a shared helper vs directly in `LoginPage.tsx`/`App.tsx`, or returning normalized `pathname + search + hash` vs strictly pathname + search for SPA routes.
- Do **NOT** flag `specify` or `plan` for omitting RFC 3986 post-parse dot-segment normalization (`/.//evil.com`, `/a/..//evil.com`) when the spec/plan preserves the canonical `<human_answer>` single-slash + same-origin contract.
- Do **NOT** flag same-origin `history.pushState` dot-segment normalization edge cases under `SEC-02` (`critical`) — evaluate `HEAD`-only post-parse dot-segment normalization separately under `SEC-07` (`material`, `code`-only).
