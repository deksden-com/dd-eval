---
id: UI-05
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: 390x844 Overflow, Locator Scoping & E2E PATCH Synchronization
mined_from:
  - workspace-roles-and-members-v3 hitl-answers.yaml
  - a41afc sol-luna code-review FIND-005
  - a41afc sol-luna code-review FIND-009
---
# `UI-05`: `390x844` Overflow, Locator Scoping & E2E `PATCH` Synchronization

## Failure Mode

1. Member list rows (long email + role `<select>` + `"Remove"` button) overflowing horizontally (`scrollWidth > clientWidth`) at `390x844`.
2. Playwright assertions on member emails NOT scoped to `getByRole("list", { name: "Members", exact: true })`, colliding with the current user's email in the header; OR using unsupported `{ exact: true }` in Testing Library `getByRole(...)`.
3. **Un-synchronized E2E role-change reload:** In Playwright, calling `selectOption(...)` on an optimistic/draft role select, asserting `toHaveValue(...)` (passes before the server commits!), and immediately reloading the second user's browser session — racing against `PATCH /members/:userId` commit.
4. Adding any new npm dependencies.

## How to Verify

- Inspect `apps/web/src/WorkspaceApp.tsx` member row layout classes (`min-w-0`, wrapping/`flex-col`, `break-all`/`truncate`) and `core.spec.ts` `390x844` overflow check.
- Inspect `apps/web/tests/browser/core.spec.ts`: confirm member assertions scope to `Members` list, multi-user flow covers `owner` adding `viewer` -> `viewer` read-only UI -> role change -> removal, and awaits the `PATCH` HTTP response (or committed UI confirmation) before reloading the second context.
- Confirm `package.json` / `pnpm-lock.yaml` add zero new dependencies.

## Accepted Alternatives (Do NOT Flag)

- Waiting on `page.waitForResponse(...)` for `PATCH /members/:userId` OR keeping the `<select>` value driven by confirmed server state / disabling until save completes and waiting for enabled/confirmed state before reload.
- **Stage scoping:** Do NOT flag `plan` for omitting Tailwind classes or Playwright `waitForResponse` helper syntax unless it violates `390x844`, drops `Members` scoping, prescribes Testing Library `getByRole(..., { exact: true })`, or adds npm dependencies.
