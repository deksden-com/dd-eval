---
id: CONC-01
domain: concurrency-reliability
severity: critical
stages:
  - specify
  - plan
  - code
title: Non-Transactional Event Publishing (Lost or Phantom Events)
mined_from:
  - RISK-SPECIFY-002
  - RISK-CODE-003
---
# `CONC-01`: Non-Transactional Event Publishing (Lost or Phantom Events)

## Failure Mode

1. Inserting domain events *after* the main DB mutation commits (or via fire-and-forget in-memory calls), allowing events to be lost on process crash.
2. Inserting domain events *before* verifying constraints/archived checks outside the same `sql.begin(...)` transaction, emitting phantom events on `409 CONFLICT` or rolled-back writes.

## How to Verify

- Inspect all 5 domain route modules (`tasks`, `comments`, `projects`, `workspaces`, `invitations`): every event insert must execute on the exact same `tx` handle as the domain mutation inside `sql.begin`.
- Check tests prove rolled-back / `409` operations write zero outbox/delivery rows.

## Accepted Alternatives (Do NOT Flag)

- Inserting directly into a single event+delivery row or fanning out into delivery rows inside the same transaction (or via an outbox publisher pass) are both valid when atomicity and durability hold.
