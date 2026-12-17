---
id: UI-07
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Horizontal Overflow at 390px for Long Emails / 100-Char Workspace Names
mined_from:
  - L4 report.json critical_defects
---
# `UI-07`: Horizontal Overflow at `390px` for Long Emails / 100-Char Workspace Names

## Failure Mode

At mobile width (`390px` viewport):
1. Invitations list rows in `WorkspaceApp` render a long unbroken email local part (e.g., `very.long.unbroken.address.without.spaces@example.com`) alongside the role badge and `Revoke` button in a flex/grid row lacking `min-w-0`, `flex-wrap`, or `overflow-wrap: anywhere` / `break-all` — pushing `Revoke` past `390px` and failing `documentElement.scrollWidth <= clientWidth`.
2. `/invite/:token` card (`InvitePage.tsx`) renders a 100-character unbroken workspace name without `break-words` / `overflow-wrap: anywhere`, causing horizontal overflow on `390px`.

## How to Verify

- Inspect CSS/classes on `WorkspaceApp` invitation list items, one-time invite link banner (`created-invite-link` contains long token URLs!), and `InvitePage` workspace title at `390px` (`min-w-0`, `break-all` / `overflow-wrap: anywhere` / `flex-wrap`).
- Inspect Playwright `390px` test: verify it checks `document.documentElement.scrollWidth <= document.documentElement.clientWidth` on both `/invite/:token` and owner Invitations UI (with pending row / banner visible).

## Accepted Alternatives (Do NOT Flag)

- Inline styles (`overflowWrap: "anywhere"`, `wordBreak: "break-word"`), Tailwind/CSS classes (`break-all`, `min-w-0`), or vertical stacking on mobile viewports.
