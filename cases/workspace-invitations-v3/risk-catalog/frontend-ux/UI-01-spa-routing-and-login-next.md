---
id: UI-01
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Anonymous / Redirect Regression, Search-Blind navigate(), & Blank Screens
mined_from:
  - RISK-PLAN-004
  - RISK-CODE-004
  - L4 report.json critical_defects
---
# `UI-01`: Anonymous `/` Redirect Regression, Search-Blind `navigate()`, & Blank Screens

## Failure Mode

1. Appending `?next=%2F` on anonymous `/` visits instead of navigating cleanly to `/login`, breaking pre-existing `apps/web/tests/browser/core.spec.ts` assertions.
2. Extending `App.tsx` to use query strings (`/login?next=...`, `/?workspaceId=...`) while `navigate(to)` still compares only `window.location.pathname !== to`, ignoring `window.location.search` and silently dropping navigation between query variants.
3. Rendering a blank main screen when an already-authenticated user opens `/login?next=/login` (effect strips query string while staying on `/login`) or an unsupported same-origin `next` path outside workspace/invite routes.

## How to Verify

- Inspect `apps/web/src/App.tsx` and `LoginPage.tsx`:
  - Anonymous `/` -> `/login` (NO `?next=%2F`); anonymous `/invite/:token` -> `/login?next=%2Finvite%2F...`.
  - Check navigation comparison uses `pathname + search`, and signed-in fallback on `/login` redirects safely to `/` (preventing `/login?next=/login` dead-ends).
  - Check `apps/web/tests/browser/core.spec.ts` remains green without breaking legacy expectations.

## Accepted Alternatives (Do NOT Flag)

- Supporting safe fallback to `/` when `next` resolves to `/login` or an unrecognized SPA path.
