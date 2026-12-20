---
id: UI-04
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Client Async State Races (GET vs Mutation, A->B->A, Refresh Suppression)
mined_from:
  - a41afc sol-luna code-review FIND-001
  - a41afc sol-luna code-review FIND-006
  - a41afc sol-luna code-review FIND-007
  - a41afc sol-luna code-review FIND-016
  - a41afc sol-luna code-review FIND-017
  - 044e42 codex code defect #3
---
# `UI-04`: Client Async State Races (`GET` vs Mutation, `A->B->A`, Refresh Suppression)

## Failure Mode

1. **Stale `GET /members` or `GET /projects` overwriting confirmed mutations:** Initial load resolves *after* a `POST 201` (erasing or duplicating the new row), *after* a `POST 201 -> DELETE 204` sequence (resurrecting the deleted member), or across a workspace switch `A -> B -> A` (overwriting refreshed members with an older pre-mutation snapshot).
2. **Stale `listWorkspaces()` restoring `owner` controls:** An earlier `listWorkspaces()` started before a confirmed self-demotion finishes *after* the self-demotion refresh and silently restores `role: "owner"` controls in the UI.
3. **Cross-workspace mutation error leakage:** A delayed `409 CONFLICT` from `PATCH`/`DELETE` in workspace `A` writes its alert into workspace `B` (or into a fresh revisit of `A` after `A -> B -> A`) because error publication checked only `workspaceId` (or nothing) instead of an operation/selection generation token.
4. **Permanent role-refresh suppression after unrelated `404`:** Setting a sticky "already refreshed for this workspace" flag on an unrelated `404` (e.g. adding an unregistered email), preventing subsequent genuine `403`/`404` permission revocations from triggering `listWorkspaces()`.

## How to Verify

- Inspect `apps/web/src/WorkspaceApp.tsx`: trace generation/request-counter guards on `listMembers`, `listProjects`, `listWorkspaces`, and mutation error handlers (`catch` blocks), plus how confirmed `POST`/`PATCH`/`DELETE` results reconcile with in-flight loads.
- Verify no sticky per-workspace flag blocks future `403` role refreshes after a completed `404`.
- Confirm component tests cover delayed responses only where actually asserted (see `PLAN-05`).

## Accepted Alternatives (Do NOT Flag)

- Disabling member-mutation forms while initial `GET /members` is loading (prevents `GET` vs `POST` races cleanly) OR reconciling confirmed `POST`/`PATCH`/`DELETE` mutations by `userId` with request-generation guards — both are valid.
- Note: Do NOT penalize minor theoretical race windows when the component uses clean request-generation/epoch guards and disables conflicting controls during `busy`; trigger `UI-04` strictly for concrete, demonstrable stale-overwrite or leak paths visible in `WorkspaceApp.tsx`.
- **Stage scoping:** Do NOT flag `plan` for omitting internal ref/generation-token names unless the plan omits stale-response protection altogether or prescribes a sticky per-workspace refresh lock.
