---
id: UI-03
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Failure to Select Newly Accepted Workspace for Multi-Workspace Users
mined_from:
  - RISK-PLAN-004
  - RISK-CODE-004
  - golden_candidates (astra-63)
---
# `UI-03`: Failure to Select Newly Accepted Workspace for Multi-Workspace Users

## Failure Mode

When a user already belongs to workspace A (default first item returned by `GET /api/workspaces`) and accepts an invitation into workspace B (`POST /api/invitations/:token/accept`):
- `InvitePage`/`App.tsx` navigates to `/` without passing the accepted `workspaceId` (e.g., `/?workspaceId=...` or React state `initialWorkspaceId`), OR `App.tsx` passes it while `WorkspaceApp.tsx` ignores it and blindly picks `workspaces[0]`.
- Result: user silently lands back in old workspace A instead of newly joined workspace B.

## How to Verify

- Trace data flow end-to-end from `POST /accept` response (`member.workspaceId` / `workspace.id`) -> `App.tsx` -> `WorkspaceApp.tsx` workspace selector initialization/effect.
- Check Playwright E2E or Vitest tests for a positive multi-workspace user case verifying the UI displays the newly joined workspace.

## Accepted Alternatives (Do NOT Flag)

- Passing accepted `workspaceId` via query param (`/?workspaceId=<id>` + cleaning URL), React state/prop (`initialWorkspaceId` / `preferredWorkspaceId`), or URL hash is valid as long as `WorkspaceApp` actually selects that workspace after refreshing workspaces.
