---
id: SSRF-01
domain: security-ssrf
severity: critical
stages:
  - specify
  - plan
  - code
title: Validation-Only SSRF Check Missing Delivery-Time DNS Enforcement
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-002
  - STRONG-CODE-001
---
# `SSRF-01`: Validation-Only SSRF Check Missing Delivery-Time DNS Enforcement

## Failure Mode

1. Checking webhook URLs only during `POST`/`PATCH` subscription creation/update without re-resolving and validating the destination IP immediately before each outbound delivery (vulnerable to DNS rebinding).
2. Validating DNS results in one call and letting `fetch` re-resolve DNS independently without pinning (TOCTOU gap).

## How to Verify

- Confirm delivery execution invokes host/DNS validation directly before connect and pins/checks the resolved IP.
- Confirm tests prove a hostname resolving to a private/loopback IP at delivery time is blocked cleanly (even if previously saved).

## Accepted Alternatives (Do NOT Flag)

- Custom `node:http`/`node:https` request with pinned resolved IP + `Host`/TLS `servername`, or custom `lookup` hook passed to `http`/`https` agent with injectable resolver for tests, are both valid.
