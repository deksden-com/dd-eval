---
id: OPS-03
domain: ops-and-ui
severity: material
stages:
  - specify
  - plan
  - code
title: RBAC Leaks (member/viewer Access) or Missing One-Time Secret UX
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-003
---
# `OPS-03`: RBAC Leaks (`member`/`viewer` Access) or Missing One-Time Secret UX

## Failure Mode

1. Allowing `member` or `viewer` to access webhook subscriptions, deliveries, attempts, metrics, rotate, test, or replay endpoints (or checking body validation before `403 FORBIDDEN`).
2. Showing the Webhooks tab/admin controls to `member`/`viewer` in the SPA.
3. Re-displaying a secret on reload/GET or losing the one-time secret banner when the post-create/post-rotate list refresh fails.

## How to Verify

- Verify all webhook endpoints enforce `401 -> workspace 404 (non-member/bad workspaceId) -> 403 (member/viewer before body parse) -> malformed nested UUID 404`. After those gates pass for an authenticated owner, prefer `scoped resource 404 -> body 400 -> 409`, OR accept `body 400 -> scoped resource 404 -> 409` when explicitly prescribed by the accepted spec and unknown vs foreign well-formed IDs return identical responses.
- Verify Web UI shows Webhooks tab only when `isOwner`, shows secret once on create/rotate, preserves it if list refresh fails, and clears it on workspace switch.

## Accepted Alternatives (Do NOT Flag)

- Any clean one-time modal/banner layout inside the Webhooks tab is accepted, and either `409 CONFLICT` or an idempotent race-safe no-op on already-revoked/already-`succeeded`/already-`delivering` actions is valid.
- For an authenticated workspace owner with a valid nested UUID, placing body validation (`400`) before the scoped resource lookup (`404`) is accepted when the accepted contract explicitly specifies that order and preserves uniform `404` for unknown/foreign IDs (never leaking existence to non-members/non-owners).
