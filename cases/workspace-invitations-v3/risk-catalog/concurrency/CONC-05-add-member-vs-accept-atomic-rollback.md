---
id: CONC-05
domain: concurrency
severity: material
stages:
  - specify
  - plan
  - code
title: Direct Add member vs POST /accept Composite-PK Race & Role Overwrite
mined_from:
  - RISK-PLAN-005
  - RISK-CODE-005
  - golden_candidates (astra-xhigh, astra-63, sol-luna-deep, sota-v22)
---
# `CONC-05`: Direct `Add member` vs `POST /accept` Composite-PK Race & Role Overwrite

## Failure Mode

When an owner invokes `POST /api/workspaces/:workspaceId/members` (`Add member`, e.g., as `"member"`) concurrently with the invitee calling `POST /api/invitations/:token/accept` (e.g., on an `"owner"` invite):
1. Doing an unlocked or non-blocking membership pre-check followed by a plain `INSERT INTO workspace_members`: if `Add member` commits in between, `POST /accept` hits PostgreSQL composite primary-key violation `23505` -> unhandled `500` instead of `409 CONFLICT`.
2. Updating `workspace_invitations.accepted_at = now` *before* inserting membership without rolling back when `workspace_members` conflicts -> leaves `accepted_at` set while returning `409`/`500`.
3. Using `ON CONFLICT DO UPDATE` -> escalates/overwrites the role set by the winning `Add member` operation!

## How to Verify

- Inspect `POST /accept`: confirm membership insertion uses `INSERT INTO workspace_members ... ON CONFLICT (workspace_id, user_id) DO NOTHING RETURNING ...` (or catches `23505` cleanly inside `sql.begin`) and **rolls back the transaction** (never committing `accepted_at`, never overwriting existing member role) while returning `409 CONFLICT`.
- Bonus: check if `POST /members` participates in compatible workspace locking and/or if tests prove the race.

## Accepted Alternatives (Do NOT Flag)

- Acquiring compatible `workspaces` lock in both `POST /members` and `POST /accept`, OR using `INSERT INTO workspace_members ... ON CONFLICT (workspace_id, user_id) DO NOTHING RETURNING user_id` inside `sql.begin` + throwing `409` on empty returning to roll back `accepted_at`. Both preserve the winning role and clean state.
