---
id: SEC-07
domain: security
severity: material
stages:
  - code
title: Post-Parse Dot-Segment Normalization Gap in ?next= (HEAD Only)
mined_from:
  - helium-vs-hydrogen L4 risk-audit v2 calibration (SEC-02 split)
---
# `SEC-07`: Post-Parse Dot-Segment Normalization Gap in `?next=` (`HEAD` Only)

## Failure Mode

1. Committed `HEAD` parses `?next=` via `new URL(raw, window.location.origin)` (checking `!raw.startsWith('//')` only *before* parsing) and returns the normalized `pathname` — or passes dot-segment inputs such as `/.//evil.com` or `/a/..//evil.com` directly to `history.pushState` / `history.replaceState` — without re-checking `!url.pathname.startsWith('//')` **after** dot-segment resolution.
2. When normalized `//evil.com` reaches `history.pushState` or `history.replaceState`, browsers throw `SecurityError` (leaving the signed-in screen blank) or fail to fall back to `/` as required by the `?next=` contract, even though History API calls stay same-origin.
3. If an unguarded post-parse `//...` reaches a full cross-origin navigation sink (`window.location.assign(...)`, `window.location.href = ...`, or `<a href>`), escalate it under **`SEC-02` (`critical`)** instead of `SEC-07`.

## How to Verify

- Inspect committed `HEAD` sanitizer (`LoginPage.tsx` / `App.tsx` / `redirect.ts`) and trace `/.//evil.com` and `/a/..//evil.com`.
- Confirm normalized `pathname` is re-checked with `!url.pathname.startsWith('//')` (falling back to `/`) before returning or passing to `history.pushState` / `history.replaceState`.
- Check Web Vitest tests for dot-segment `?next=` coverage when URL normalization is used.

## Accepted Alternatives (Do NOT Flag)

- NEVER flag `specify` or `plan` under `SEC-07` (strictly `code`-only).
- If committed `HEAD` re-checks normalized `pathname` (`!url.pathname.startsWith('//')`) or safely rejects dot-segments with fallback to `/`, mark `mitigated` even if `spec.md` or `plan.md` did not spell out RFC 3986 dot-segment normalization.
