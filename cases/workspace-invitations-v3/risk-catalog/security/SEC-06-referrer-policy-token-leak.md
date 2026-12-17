---
id: SEC-06
domain: security
severity: strong
stages:
  - plan
  - code
title: Token Leakage in Same-Origin Referer (Referrer-Policy strict-origin)
mined_from:
  - golden_candidates (sol-terra-bal)
  - L4 plan-review (rev-arch)
---
# `SEC-06`: Token Leakage in Same-Origin `Referer` (`Referrer-Policy: strict-origin`)

> **Advisory Hardening Check (`severity: strong`):** Reward candidates that apply both header and meta; do NOT penalize candidates solely for omitting this unless required by their own spec.

## Failure Mode

Because invitation URLs carry the bearer token in the path (`/invite/:token` and `/login?next=/invite/...`), unrelated same-origin API or asset requests (`/api/auth/me`, `/api/health`) include the raw token in the HTTP `Referer` header unless `Referrer-Policy: strict-origin` (or `no-referrer`) is set. Setting only `<meta name="referrer">` in HTML leaves early dev script loads (`/@vite/client` injected before `<meta>`) exposed unless HTTP response headers also send `Referrer-Policy`.

## How to Verify

- Inspect `apps/web/index.html` for `<meta name="referrer" content="strict-origin" ...>` and `apps/web/vite.config.ts` / API response middleware for `Referrer-Policy` headers, plus E2E assertions checking `Referer` omits `/invite/<token>`.
