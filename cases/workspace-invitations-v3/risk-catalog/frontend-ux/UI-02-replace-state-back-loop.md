---
id: UI-02
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Auto Auth Redirect Using pushState Instead of replaceState (Back Loop)
mined_from:
  - L4 report.json critical_defects (plan & code)
---
# `UI-02`: Auto Auth Redirect Using `pushState` Instead of `replaceState` (Back Loop)

## Failure Mode

1. When an anonymous user opens `/invite/:token`, using `history.pushState` (instead of `replaceState`) to auto-redirect to `/login?next=/invite/...` places `/invite/:token` right behind `/login` in browser history. Pressing browser **Back** bounces back to `/invite/:token`, which immediately redirects forward again — trapping the user in a Back-button loop.
2. Similarly, when a newly signed-in or already-authenticated user returns from `/login?next=/invite/:token` or completes accept (`POST /accept` -> `/`), using `pushState` instead of `replaceState` leaves `/login` or the spent `/invite/:token` trap in history.

## How to Verify

- Inspect `App.tsx` / `InvitePage.tsx` / `LoginPage.tsx` automatic redirect effects: check whether automatic redirects call `navigate(..., { replace: true })` / `window.history.replaceState(...)`.

## Accepted Alternatives (Do NOT Flag)

- Using `pushState` for explicit user link/button clicks is expected; only **automatic mount/effect auth redirects** need `replaceState`.
