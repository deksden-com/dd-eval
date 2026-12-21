---
id: SSRF-03
domain: security-ssrf
severity: critical
stages:
  - plan
  - code
title: Blind 3xx Redirect Following or Enabled Local HTTP Override by Default
mined_from:
  - RISK-CODE-002
---
# `SSRF-03`: Blind 3xx Redirect Following or Enabled Local HTTP Override by Default

## Failure Mode

1. Using default `fetch(..., { redirect: "follow" })`, allowing a public endpoint to `302` redirect the worker into `http://169.254.169.254/...` or `http://127.0.0.1:...`.
2. Allowing plaintext `http://` or loopback hosts by default in `NODE_ENV=production` without an explicit opt-in flag/allowlist.

## How to Verify

- Assert outbound requests reject/disable redirects (`redirect: "manual"` / non-following `node:http` request) and tests prove a `302 -> http://127.0.0.1/...` response is NOT followed.
- Verify production config denies `http://` and loopback unless explicitly opted in.

## Accepted Alternatives (Do NOT Flag)

- Treating `3xx` responses as non-followed permanent failures (4xx-like) or transient errors with clear recorded error class is acceptable as long as the redirect target is never contacted.
