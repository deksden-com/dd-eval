---
id: UI-05
domain: frontend-ux
severity: material
stages:
  - plan
  - code
title: Losing One-Time Invite URL or Hiding New Row on GET / 409 Errors
mined_from:
  - RISK-PLAN-006
  - RISK-CODE-006
  - L4 report.json critical_defects
---
# `UI-05`: Losing One-Time Invite URL or Hiding New Row on `GET` / `409` Errors

## Failure Mode

Because `POST /invitations` returns the raw token **once** (never returned by `GET /invitations`), three UI error bugs can permanently strand the owner:
1. If post-create `GET /invitations` refresh throws/fails right after `POST` succeeded (`201`), a combined error handler or state reset discards `createdInviteLink` (`data-testid="created-invite-link"`). Retrying `POST` now returns `409` (duplicate active invite), leaving the token permanently lost!
2. If the owner already generated invite A (link banner visible, not copied yet) and tries creating invite B which returns `409`, clearing `createdInviteLink` at form submit before confirming success erases link A unnecessarily.
3. After an initial `GET /invitations` load error, creating a valid invite shows the banner while keeping the `listError` conditional branch active, hiding the new invitation row and its `Revoke` button until remount.

## How to Verify

Evaluate **both** aspects independently so link retention is never conflated with row visibility:
1. **One-time link retention:** Confirm `createdInviteLink` (`data-testid="created-invite-link"`) is saved on `201` before background `GET /invitations` refresh runs and stays visible if post-create `GET` fails or a subsequent `POST` returns `409`.
2. **List reconciliation & `Revoke` visibility:** Confirm that if post-create `GET /invitations` fails (including after an initial list error), the newly created invitation returned in the `201` response is inserted into state and remains actionable with its `Revoke` button without requiring a remount. Note explicitly in the finding summary if link retention passed while row/Revoke visibility failed.

## Accepted Alternatives (Do NOT Flag)

- Keeping `createdInviteLink` in dedicated state unaffected by `listError`, and reconciling the row directly from the `POST` `201` `invitation` payload when background `GET` refresh fails.
