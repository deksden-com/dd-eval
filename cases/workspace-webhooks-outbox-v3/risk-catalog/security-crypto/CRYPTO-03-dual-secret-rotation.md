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
4. Snapshotting previous-secret eligibility at batch-claim time and queuing rows behind earlier HTTP sends in bounded lanes, so a delivery still signs with a revoked or grace-expired key after revocation/expiry committed before dispatch.

## How to Verify

- Rotate secret with a short configured grace window: assert outbound deliveries carry valid signatures for BOTH new and old secrets while active.
- Revoke the old secret (and separately advance/expire the grace window): assert subsequent deliveries carry only the new secret's signature.
- Hold an earlier claimed send behind a barrier in bounded concurrency, revoke the previous secret while the queued sibling awaits dispatch, then release the barrier: assert the sibling does NOT sign with the revoked key.

## Accepted Alternatives (Do NOT Flag)

- Storing previous secret columns directly on the subscription row or using a separate versioned secrets table are both valid.
- Evaluating expiry/revocation against the DB clock at the documented dispatch authorization point immediately before signing (without queueing rows behind earlier network sends between check and signing) is accepted; a sub-millisecond window across non-transactional HTTP I/O is inherent when DB locks cannot span network calls.
