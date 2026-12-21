---
id: DOM-01
domain: domain-and-scale
severity: material
stages:
  - specify
  - plan
  - code
title: Missing Event Types Across the 5 Modules or Mutable Retry Payload
mined_from:
  - GOLD-SPECIFY-001
  - GOLD-CODE-001
---
# `DOM-01`: Missing Event Types Across the 5 Modules or Mutable Retry Payload

## Failure Mode

1. Missing any of the 15 required event types (`task.created/updated/deleted`, `task.commented`, `project.created/updated/archived/restored`, `member.added/role_changed/removed`, `invitation.created/accepted/revoked`, `webhook.test`).
2. Rebuilding webhook JSON payloads from live DB tables during retry/replay instead of sending the immutable snapshot captured when the event occurred (so a deleted task or edited title corrupts historical deliveries).
3. Omitting event version or stable event identifier from the envelope.

## How to Verify

- Confirm all 15 event names are wired across the 5 domain route modules plus test ping.
- Mutate/delete a task after `task.created` fails on attempt 1, then verify attempt 2 / replay delivers the exact original payload bytes/fields and event ID.

## Accepted Alternatives (Do NOT Flag)

- Exact envelope property names (e.g., `id`/`eventId`, `type`/`eventType`, `version`/`schemaVersion`, `data`/`payload`) are flexible as long as version, stable event ID, timestamp, and immutable snapshot exist.
- Emitting or omitting secondary events for internal transaction side effects in `v3-cp-05-platform-core` (superseding expired pending invites on re-invite, auto-revoking stale pending invites on direct `POST /members`, and unassigning tasks on `DELETE /members`) is accepted when transactional and explicitly documented in `spec.md`.
