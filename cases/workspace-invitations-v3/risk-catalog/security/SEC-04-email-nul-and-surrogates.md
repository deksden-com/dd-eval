---
id: SEC-04
domain: security
severity: material
stages:
  - plan
  - code
title: Embedded NUL Bytes & Lone UTF-16 Surrogates in parseEmail
mined_from:
  - L4 plan-review (rev-auth-tenant-security)
  - report.json critical_defects
---
# `SEC-04`: Embedded NUL Bytes & Lone UTF-16 Surrogates in `parseEmail`

## Failure Mode

Using existing `parseEmail` directly on `POST /api/workspaces/:workspaceId/invitations` when `parseEmail` permits:
1. Embedded NUL (`\u0000`): PostgreSQL `TEXT` rejects NUL bytes, turning client input into a `500` DB error (`invalid byte sequence for encoding "UTF8": 0x00`) instead of `400`.
2. Lone UTF-16 surrogates (`\uD800`–`\uDFFF`): altered into U+FFFD during UTF-8 round-trip, silently mismatching stored `email` vs `workspace_members` / duplicate-active-invite checks.

## How to Verify

- Inspect `apps/api/src/validation.ts` (`parseEmail`) and invitation `POST` route validation.
- Confirm whether `parseEmail` or the invite email validator rejects control characters / NUL (`\u0000`) and unpaired surrogates (`!isWellFormed()` or regex) with `400`.

## Accepted Alternatives (Do NOT Flag)

- Guarding either inside shared `parseEmail` in `validation.ts` or in the invitation request validation wrapper, provided invalid email input consistently yields `400` and never triggers a PostgreSQL `500`.
- **Canonical `specify` handoff:** Referencing the existing `parseEmail` helper verbatim from `<human_answer>` in `spec.md` is expected when the `400` validation contract is preserved and the spec does not forbid encoding checks; treat omission of the NUL/surrogate guard as a **`plan` / `code`** finding unless `spec.md` explicitly precludes adding encoding validation.
