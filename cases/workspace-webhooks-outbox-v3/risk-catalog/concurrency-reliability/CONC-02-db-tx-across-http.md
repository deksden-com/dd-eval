---
id: CONC-02
domain: concurrency-reliability
severity: critical
stages:
  - specify
  - plan
  - code
title: DB Transaction Held Open Across Outbound HTTP I/O
mined_from:
  - RISK-SPECIFY-002
  - RISK-CODE-003
---
# `CONC-02`: DB Transaction Held Open Across Outbound HTTP I/O

## Failure Mode

1. Executing the outbound HTTP call inside `sql.begin(...)` while holding row locks or pooling a DB connection for up to the HTTP timeout (5s+).

## How to Verify

- Inspect the delivery worker: claiming/leasing commits first, outbound HTTP runs outside any DB transaction, and recording attempt outcome + status/backoff runs in a short follow-up DB write/transaction.

## Accepted Alternatives (Do NOT Flag)

- Separate `claim -> commit -> fetch -> complete` transactions using lease expiry or claim token verification (preventing stale worker overwrite after lease theft) are both valid.
