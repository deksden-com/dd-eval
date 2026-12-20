---
id: UI-03
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Self-Demotion/Removal Refresh, Impure Updaters & Post-Write Recovery
mined_from:
  - a41afc neon-hydrogen code-review FIND-001
  - a41afc neon-hydrogen code-review FIND-002
  - a41afc sol-luna code-review FIND-002
  - 044e42 codex code defects #1 & #2
---
# `UI-03`: Self-Demotion/Removal Refresh, Impure Updaters & Post-Write Recovery

## Failure Mode

1. Failing to refresh `workspaces` via `listWorkspaces()` after self-demotion (`owner -> member|viewer`) or self-removal (`DELETE` self), leaving stale `owner` controls visible or keeping the removed workspace selected.
2. Calling `setWorkspaceId(...)` inside a `setWorkspaces((prev) => ...)` state updater (impure updater double-invoked under React StrictMode, prematurely triggering `[workspaceId]` effects while `listWorkspaces()` is still in flight).
3. **Fallback workspace desync:** On self-removal, selecting a newly discovered fallback workspace ID returned by `listWorkspaces()` without adding it to local `workspaces` state — causing the UI to render `"Create your first workspace"` even though the user still belongs to another workspace; OR dropping selection to `null` while `listWorkspaces()` is pending or fails even though another local workspace already exists.
4. **Permanent session lockout after failed follow-up refresh:** If a membership write succeeds (`200`/`204`) and a follow-up `listWorkspaces()`/`listMembers()` read fails, locking all workspace/member/project/task controls permanently until full page reload even for an `owner` who still has full rights.

## How to Verify

- Inspect `apps/web/src/WorkspaceApp.tsx`: trace `onUpdateMemberRole` and `onRemoveMember` (success path, self-demotion, self-removal, workspace fallback selection, and follow-up `listWorkspaces()`/`listMembers()` rejection path).
- Confirm pure React state updates (no `setWorkspaceId` inside `setWorkspaces`), synced `workspaces` + `workspaceId` on fallback selection, and recoverable error state (no permanent deadlock of UI controls on transient refresh failure).

## Accepted Alternatives (Do NOT Flag)

- Skipping optimistic workspace mutation and applying `setWorkspaces(next)` + `setWorkspaceId(...)` directly once `listWorkspaces()` resolves, OR updating local list cleanly while keeping a valid local fallback on refresh error.
- **Stage scoping:** Do NOT flag `plan` for omitting `code`-only React updater/lock syntax unless the plan prescribes calling `setWorkspaceId` inside a `setWorkspaces` updater or omits self-demotion/self-removal workspace refresh.
