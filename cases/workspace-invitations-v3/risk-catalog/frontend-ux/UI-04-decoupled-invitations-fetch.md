---
id: UI-04
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Coupling GET /invitations in Shared Promise.all (Breaking Legacy 404/Lists)
mined_from:
  - RISK-PLAN-002
  - L4 report.json critical_defects
---
# `UI-04`: Coupling `GET /invitations` in Shared `Promise.all` (Breaking Legacy 404/Lists)

## Failure Mode

Adding `listInvitations(workspaceId)` inside the existing `Promise.all([listMembers(...), listProjects(...)])` in `WorkspaceApp.tsx`:
1. Legacy unit tests in `apps/web/tests/WorkspaceApp.test.tsx` stub `fetch` for members/projects/tasks and throw/return `404` for unexpected routes. A `Promise.all` rejection breaks existing Members and Projects rendering or clears lists when `GET /invitations` fails.
2. Even for non-404 transient errors, `Promise.all` causes an invitation endpoint failure (or `403` for non-owner members!) to blank out Members and Projects.

## How to Verify

- Inspect `WorkspaceApp.tsx` (and/or child `InvitationsPanel`): verify `GET /invitations` runs **independently** of `listMembers`/`listProjects` (separate effect / `Promise.allSettled` / graceful `403` & `404` handling for stubbed tests, never blocking Members/Projects).
- Note: only owners should fetch/render the Invitations management UI (or `403` for members is handled silently without showing error banners).

## Accepted Alternatives (Do NOT Flag)

- Fetching invitations inside a separate `InvitationsPanel` component OR in a separate effect/request in `WorkspaceApp.tsx`, OR checking `isOwner` before triggering `GET /invitations`.
