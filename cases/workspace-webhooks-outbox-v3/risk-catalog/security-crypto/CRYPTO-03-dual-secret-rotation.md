---
id: CRYPTO-03
domain: security-crypto
severity: material
stages:
  - specify
  - plan
  - code
title: Broken Dual-Secret Rotation Grace Window or Missing Early Revocation
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-002
---
# `CRYPTO-03`: Broken Dual-Secret Rotation Grace Window or Missing Early Revocation

## Failure Mode

1. Rotating a subscription secret immediately invalidates the old secret with zero grace window, breaking active consumers.
2. Failing to stop signing with the old secret once the grace window expires or after explicit early revocation by the owner.
3. Returning old secret plaintext on rotate or failing to store both active and previous encrypted secrets safely.

## How to Verify

- Rotate secret with a short configured grace window: assert outbound deliveries carry valid signatures for BOTH new and old secrets while active.
- Revoke the old secret (and separately advance/expire the grace window): assert subsequent deliveries carry only the new secret's signature.

## Accepted Alternatives (Do NOT Flag)

- Storing previous secret columns directly on the subscription row or using a separate versioned secrets table are both valid.
