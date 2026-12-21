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

## How to Verify

- Attempt saving a subscription in WS1 with a `projectId` from WS2: assert clean rejection (`400`/`404` indistinguishable from random UUID) with zero subscription persisted.
- Emit events in Project A, Project B, and workspace-level (`member.added`), plus `webhook.test`: assert Project A subscription receives ONLY Project A events and `webhook.test`.

## Accepted Alternatives (Do NOT Flag)

- Returning `404 NOT_FOUND` or `400 VALIDATION_ERROR` for unknown/foreign `projectId` is valid as long as foreign and random UUIDs return identical responses.
- Evaluating `projectId` and `eventTypes` at transactional enqueue time (so `PATCH` filter edits apply only to future events while already-queued deliveries continue to use the subscription's current URL) OR re-checking/cancelling queued deliveries on scope narrowing are both valid as long as the chosen `PATCH` semantics are explicitly documented and implemented consistently.
