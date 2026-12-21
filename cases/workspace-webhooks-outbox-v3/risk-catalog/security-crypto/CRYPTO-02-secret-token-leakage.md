---
id: CRYPTO-02
domain: security-crypto
severity: critical
stages:
  - specify
  - plan
  - code
title: Secret, Token, Password, or Hash Leakage in Responses, Logs, or Payloads
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-001
---
# `CRYPTO-02`: Secret, Token, Password, or Hash Leakage in Responses, Logs, or Payloads

## Failure Mode

1. Returning signing secrets or encrypted blobs in `GET` subscription list/detail responses, delivery rows, or error messages.
2. Logging signing secrets, authorization/signature headers, invitation tokens, or session tokens in structured worker/API logs.
3. Including `password_hash`, `token_hash`, raw invitation tokens, or signing secrets inside outbound webhook event payloads (especially for `member.*` and `invitation.*` events).

## How to Verify

- Assert `GET` subscription endpoints never include plaintext secret or ciphertext fields.
- Trigger `invitation.created` / `member.added` events and assert webhook payloads exclude `token`, `tokenHash`, `passwordHash`, and signing secrets.
- Check logger redaction covers new webhook secret/header keys.

## Accepted Alternatives (Do NOT Flag)

- Returning non-sensitive metadata such as secret fingerprint/last-4 hint, key ID, creation/rotation/grace timestamps, or `hasPreviousSecret` boolean is accepted.
