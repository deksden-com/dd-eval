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
3. Including **platform/system credentials** (`password_hash`, `token_hash`, raw invitation tokens, or signing secrets) inside outbound webhook event payloads (especially for `member.*` and `invitation.*` events). Do **NOT** flag lookalike strings inside required user-authored free text (e.g., `comment.body` or `task.description`).
4. Persisting unredacted signing secrets echoed by an untrusted receiver inside `response_snippet` / delivery history. **Severity calibration:** leaking a *live* active/valid-grace secret is `critical`; echoing an *expired* non-signing previous secret into attempt history is a confirmed `material` hardening gap (not `critical` live-credential disclosure; note automated `risk-audit` counts card-level `critical` when triggered, so state the effective severity clearly in the summary).

## How to Verify

- Assert `GET` subscription endpoints never include plaintext secret or ciphertext fields.
- Trigger `invitation.created` / `member.added` events and assert webhook payloads exclude platform `token`, `tokenHash`, `passwordHash`, and signing secrets.
- Verify credential provenance before flagging payload text: preserve required user-authored comment/description content rather than demanding DLP mutation.
- Check logger redaction covers new webhook secret/header keys and response-snippet redaction covers both current and expired stored previous secrets.

## Accepted Alternatives (Do NOT Flag)

- Returning non-sensitive metadata such as secret fingerprint/last-4 hint, key ID, creation/rotation/grace timestamps, or `hasPreviousSecret` boolean is accepted.
- Either redacting active + previous stored secrets (and `whsec_`-like patterns) from echoed receiver response text OR persisting only allowlisted safe diagnostic snippets are valid safeguards.
