---
id: SEC-03
domain: security
severity: material
stages:
  - specify
  - plan
  - code
title: Status Probing Before Email Binding (409 vs 403 Precedence)
mined_from:
  - golden_candidates (sol-luna-deep)
  - L4 spec/code error precedence checks
---
# `SEC-03`: Status Probing Before Email Binding (`409` vs `403` Precedence)

## Failure Mode

On `POST /api/invitations/:token/accept`, checking invitation lifecycle status (`accepted_at`, `revoked_at`, `expires_at` -> `409 CONFLICT`) **before** verifying that `authenticatedUser.email === invitation.email` (`403 FORBIDDEN`).
This lets any authenticated non-recipient who obtains or guesses a token probe whether the invitation is pending, accepted, revoked, or expired.

Required precedence on `POST /api/invitations/:token/accept`:
1. `401` unauthenticated
2. `404` unknown token
3. `403` wrong user email (regardless of whether the invitation is pending, accepted, revoked, or expired)
4. `409` terminal/inactive state (`accepted`, `revoked`, `expired`, or already a member)

## How to Verify

- Inspect `POST /api/invitations/:token/accept` handler in `apps/api/src/routes/` and `spec.md`: verify email check executes strictly before returning `409` for accepted/revoked/expired/member states.
- Inspect API tests: check whether wrong-email `403` is tested (bonus if tested against expired/revoked/accepted invites too).
- Verify public `GET /api/invitations/:token` has no auth check and uses `404` / `200` (with status/expiry) without claiming all 5 routes share identical `401->409` order.

## Accepted Alternatives (Do NOT Flag)

- Checking `403` inside the `sql.begin` locked transaction or after locking `workspace_invitations`, as long as `403` wins over `409` before returning to the client and does not leak lifecycle status.
