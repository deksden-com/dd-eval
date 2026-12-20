---
id: UI-01
domain: frontend-ux
severity: critical
stages:
  - specify
  - plan
  - code
title: Member Controls, Exact Labels/Aria-Labels & Unit Test Compatibility
mined_from:
  - GOLD-SPECIFY-002
  - GOLD-CODE-002
  - STRONG-SPECIFY-001
  - workspace-roles-and-members-v3 hitl-answers.yaml
---
# `UI-01`: Member Controls, Exact Labels/Aria-Labels & Unit Test Compatibility

## Failure Mode

1. Missing or deviating from the canonical typed API methods in `apps/web/src/api.ts`:
   - `addMember(workspaceId, email, role?)` (includes `role` in JSON when provided)
   - `updateMemberRole(workspaceId, userId, role)`
   - `removeMember(workspaceId, userId)`
2. Missing or deviating from the canonical `owner` member-management controls in `apps/web/src/WorkspaceApp.tsx`:
   - Add-member `<label htmlFor>` `<select>` with exact label `"Member role"` (options `Member`=`member`, `Viewer`=`viewer`, `Owner`=`owner`, default `"member"`).
   - Inside `<ul aria-label="Members">`, per-row role `<select>` with `aria-label={`Role for ${m.email}`}` (replacing the duplicate text `<span>{m.role}</span>` for `owner`) and remove button with `aria-label={`Remove member ${m.email}`}`.
3. Calling `getMe()` unconditionally inside `WorkspaceApp.tsx`, which breaks existing `WorkspaceApp.test.tsx` unit tests whose stubbed `fetch` returns `404` for unknown URLs.
4. Making the new role/readOnly prop on `TasksPanel` required (breaking existing `<TasksPanel project={...} />` unit tests).

## How to Verify

- Inspect `apps/web/src/api.ts`, `WorkspaceApp.tsx`, `TasksPanel.tsx`, and `App.tsx`: verify exact method signatures, labels, `aria-label` attributes, optional `currentUser?: User` (no unconditional `getMe()`), optional `role`/`readOnly` prop defaulting to writable, and absence of duplicate `<span>{m.role}</span>` for `owner`.
- Verify existing `WorkspaceApp.test.tsx` and `TasksPanel.test.tsx` remain green without breaking backward-compatible usage.

## Accepted Alternatives (Do NOT Flag)

- Passing `role?: Role` OR `readOnly?: boolean` (optional, writable by default) into `TasksPanel`.
- Detecting self-demotion/self-removal via optional `currentUser` passed from `App.tsx` OR matching the fresh `listWorkspaces()` role/membership response without calling `getMe()`.
