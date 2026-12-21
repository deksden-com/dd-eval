---
id: CRYPTO-01
domain: security-crypto
severity: critical
stages:
  - specify
  - plan
  - code
title: Plaintext Signing Secrets in PostgreSQL or Missing Prod Fail-Closed Key
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-001
---
# `CRYPTO-01`: Plaintext Signing Secrets in PostgreSQL or Missing Prod Fail-Closed Key

## Failure Mode

1. Storing webhook signing secrets in plaintext (or trivially reversible encoding such as base64) inside PostgreSQL columns.
2. Allowing `NODE_ENV=production` to start silently with a hardcoded fallback encryption key instead of failing closed when the encryption key env variable is missing or malformed.
3. Binding authenticated encryption AAD to inconsistent workspace UUID spelling (e.g., raw uppercase UUID from HTTP request params on create/rotate vs canonical lowercase UUID read from PostgreSQL by the worker), producing stored secrets that fail decryption at dispatch time.

## How to Verify

- Inspect raw persisted DB rows in API tests: secret columns must NOT contain the raw secret returned on create/rotate.
- Verify config loading throws when `NODE_ENV=production` and the secret encryption key is missing.
- Create a subscription and rotate its key using an uppercase representation of an existing workspace UUID: verify the worker decrypts and dispatches signed deliveries successfully.

## Accepted Alternatives (Do NOT Flag)

- Authenticated encryption schemes such as AES-256-GCM (with random nonce/IV and optional key version/kid) using Node `node:crypto` and any clear env variable name are valid, provided both encryption and decryption bind to the same canonical persisted identifier.
