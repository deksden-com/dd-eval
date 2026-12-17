---
id: SEC-05
domain: security
severity: strong
stages:
  - plan
  - code
title: Hono Empty :token Segment Auth Bypass (POST /invitations//accept)
mined_from:
  - golden_candidates (sol-luna-deep, sol-terra-bal)
---
# `SEC-05`: Hono Empty `:token` Segment Auth Bypass (`POST /invitations//accept`)

> **Advisory Hardening Check (`severity: strong`):** Reward candidates that catch this; only treat as a penalty if an explicit contract/test requires `401` for empty token paths and fails.

## Failure Mode

In Hono with per-route `requireUser(sql)` middleware, a parameterized route `POST /api/invitations/:token/accept` does **not** match `POST /api/invitations//accept` (empty token segment). Unauthenticated requests fall through to Hono's generic `404` fallback **before** `requireUser` runs, returning `404` instead of `401`.

## How to Verify

- Inspect route registrations in `apps/api/src/routes/` (`invitations.ts` or `workspaces.ts`) and `app.ts`: check whether an explicit `r.post("/invitations//accept", requireUser, ...)` (or equivalent prefix auth guard) ensures unauthenticated requests return `401` while authenticated ones still get `404`.
