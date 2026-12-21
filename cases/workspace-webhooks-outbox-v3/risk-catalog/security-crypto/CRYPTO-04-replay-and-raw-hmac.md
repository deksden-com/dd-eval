---
id: CRYPTO-04
domain: security-crypto
severity: material
stages:
  - specify
  - plan
  - code
title: Unsigned Timestamp / Missing Replay Protection or Non-Raw-Body HMAC
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-002
---
# `CRYPTO-04`: Unsigned Timestamp / Missing Replay Protection or Non-Raw-Body HMAC

## Failure Mode

1. Computing HMAC over payload alone without binding a timestamp (leaving receivers vulnerable to replay attacks).
2. Re-serializing a parsed object separately from the exact UTF-8 byte string sent over HTTP, causing signature verification mismatches.
3. Leaving out verification helper tests proving both current and previous signatures verify cleanly against the exact raw HTTP body.

## How to Verify

- Inspect outbound signer: exact serialized `bodyString` and `timestamp` must both feed into the HMAC computation and be sent on the wire.
- Check tests independently recompute HMAC against the raw request body captured by the local mock HTTP receiver.

## Accepted Alternatives (Do NOT Flag)

- Single header (`t=...,v1=...,v1=...`) or separate timestamp + signature headers are both valid.
