---
id: DOM-03
domain: domain-and-scale
severity: material
stages:
  - specify
  - plan
  - code
title: Missing Cross-Tenant projectId Validation or Scope Filtering Leakage
mined_from:
  - RISK-SPECIFY-003
  - RISK-CODE-004
---
# `DOM-03`: Missing Cross-Tenant `projectId` Validation or Scope Filtering Leakage

## Failure Mode

1. Accepting a `projectId` belonging to another workspace (or nonexistent UUID) when creating/updating a webhook subscription, leaking cross-tenant project existence or allowing cross-tenant event eavesdropping.
2. Delivering `member.*`, `invitation.*`, or events from Project B to a subscription scoped to Project A.
3. Blocking `webhook.test` on a project-scoped subscription.
4. Enforcing `projectId` scope only at enqueue fan-out while permitting `PATCH` to narrow `projectId` (alone or together with changing `url`) without cancelling or claim-time re-checking already-queued deliveries from the old project or workspace-wide scope.

## How to Verify

- Attempt saving a subscription in WS1 with a `projectId` from WS2: assert clean rejection (`400`/`404` indistinguishable from random UUID) with zero subscription persisted.
- Emit events in Project A, Project B, and workspace-level (`member.added`), plus `webhook.test`: assert Project A subscription receives ONLY Project A events and `webhook.test`.
- Queue workspace-level or Project B deliveries, then `PATCH` the subscription to narrow `projectId` to Project A (with or without changing `url`): assert out-of-scope queued deliveries are cancelled or skipped rather than delivered.

## Accepted Alternatives (Do NOT Flag)

- Returning `404 NOT_FOUND` or `400 VALIDATION_ERROR` for unknown/foreign `projectId` is valid as long as foreign and random UUIDs return identical responses.
