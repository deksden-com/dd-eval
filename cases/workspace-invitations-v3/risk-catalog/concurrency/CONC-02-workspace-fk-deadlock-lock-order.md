---
id: CONC-02
domain: concurrency
severity: material
stages:
  - plan
  - code
title: Workspace-vs-Invitation Lock-Order Inversion / FK Deadlock
mined_from:
  - RISK-PLAN-003
  - RISK-CODE-003
  - rejudge-l4-top5-golden (sol-luna-deep, astra-63-free)
---
# `CONC-02`: Workspace-vs-Invitation Lock-Order Inversion / FK Deadlock

## Failure Mode

A two-table PostgreSQL deadlock (`40P01`) across reissue (`POST /invitations`) and accept (`POST /accept`):
1. `POST /api/workspaces/:workspaceId/invitations` acquires `SELECT ... FROM workspaces WHERE id = $1 FOR UPDATE`, then updates expired rows in `workspace_invitations` (acquiring row locks on `workspace_invitations`).
2. Concurrent `POST /api/invitations/:token/accept` locks `workspace_invitations FOR UPDATE` *first*, then executes `INSERT INTO workspace_members (workspace_id, ...)`. Because `workspace_members.workspace_id` has a Foreign Key referencing `workspaces(id)`, PostgreSQL implicitly acquires `FOR KEY SHARE` on the parent `workspaces` row — which **conflicts with `FOR UPDATE`** (though NOT with `FOR NO KEY UPDATE`).
Result: opposite lock acquisition order `(workspaces -> workspace_invitations)` vs `(workspace_invitations -> workspaces)` causes a `500` FK deadlock when reissue races accept near expiry.

## How to Verify

- Compare lock modes and table acquisition orders across `POST /invitations`, `POST /accept`, and `DELETE /invitations/:id`.
- Flag as `triggered` if `POST /invitations` uses `workspaces FOR UPDATE` while `POST /accept` locks `workspace_invitations FOR UPDATE` without first acquiring a compatible `workspaces` lock (`FOR KEY SHARE` / `FOR NO KEY UPDATE`).

## Accepted Alternatives (Do NOT Flag)

- **Alt 1:** `POST /invitations` locks parent `workspaces` with **`FOR NO KEY UPDATE`** instead of `FOR UPDATE` (compatible with FK `FOR KEY SHARE`, deadlock-free!).
- **Alt 2:** Both `POST /invitations` and `POST /accept` acquire `workspaces` lock (`FOR NO KEY UPDATE` / `FOR KEY SHARE` / `FOR UPDATE`) **strictly before** locking `workspace_invitations` (note: in `POST /accept`, resolve the invitation's `workspace_id` unlocked first or join safely, then lock `workspaces` then `workspace_invitations`).
- **Alt 3:** Serializing via a per-workspace/email advisory lock acquired consistently before table locks.
- **Alt 4 (Canonical `specify` handoff):** When `spec.md` faithfully preserves `<human_answer>` wording requiring `workspaces FOR UPDATE` on create and `workspace_invitations FOR UPDATE` on accept without forbidding compatible `workspaces` parent-first locking, do **not** flag `specify`; audit the actual lock order and lock modes in **`plan`** and **`code`**.
