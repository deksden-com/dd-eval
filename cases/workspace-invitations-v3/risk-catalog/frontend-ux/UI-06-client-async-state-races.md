---
id: UI-06
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Client Async State Races (Stale GET vs Revoke, Initial Load, Switch/Unmount)
mined_from:
  - RISK-PLAN-006
  - RISK-CODE-006
  - L4 report.json critical_defects
---
# `UI-06`: Client Async State Races (Stale `GET` vs `Revoke`, Initial Load, Switch/Unmount)

## Failure Mode

Multiple React async race defects observed in L4 `WorkspaceApp.tsx` and `InvitePage.tsx`:
1. **Delayed `GET` vs `Revoke`:** A post-create or pre-revoke `GET /invitations` resolves *after* `DELETE .../revoke` succeeded, restoring `"pending"` status and leaving `Revoke` clickable.
2. **Slow initial `WorkspaceApp` load vs Create project / Add member:** Initial `listMembers`/`listProjects` resolves *after* a user submits Create project or Add member, overwriting the newly created item with the pre-mutation snapshot.
3. **Workspace / Token switch (`A -> B -> A`) & Unmount:** Switching workspace or changing token on `InvitePage` (including `A -> B -> A` while component stays mounted) applies a late response from request 1, or triggers navigation after the user left `/invite/:token`. Guarding only by current `token === capturedToken` fails on `A -> B -> A` without a request ID / `AbortController`.
4. **Reissue duplicate row in UI:** Prepending the newly reissued invitation without updating/removing the superseded expired row leaves two overlapping rows until full reload.
5. **Late `POST` clearing fresh draft:** Clearing email/role inputs blindly upon late `POST` resolve wipes text the owner already started typing for the next invitation.

## How to Verify

- Check request generation / `AbortController` / sequence IDs (`reqIdRef.current`) on workspace loads, invitation list fetches, `Revoke`, and `InvitePage` preview/accept requests.
- Verify stale responses cannot overwrite newer state or navigate after route change/unmount.

## Accepted Alternatives (Do NOT Flag)

- Either monotonic request sequence counters, `AbortController` cancellation, `key={workspace.id}` isolation (for cross-workspace switches), or disabling overlapping mutation controls until sequence completes are valid when stale snapshots cannot regress state.
