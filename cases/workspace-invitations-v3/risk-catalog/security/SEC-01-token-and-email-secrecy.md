---
id: SEC-01
domain: security
severity: critical
stages:
  - specify
  - plan
  - code
title: Raw Token Storage & Public Email Disclosure
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-001
  - historical L4 HITL defaults & report.json
---
# `SEC-01`: Raw Token Storage & Public Email Disclosure

## Failure Mode

1. Storing raw invitation tokens in `workspace_invitations` (missing `token_hash` SHA-256 column or nullable/raw fallback).
2. Returning raw tokens or token hashes in `GET /api/workspaces/:workspaceId/invitations` list responses (`raw` token must ONLY appear once in the `201 Created` `POST` response / banner URL).
3. Exposing invitee `email` in public `GET /api/invitations/:token` JSON or rendering invitee email on the anonymous `/invite/:token` card (including uncritical adoption of insecure HITL default recommendations in `specify`).
4. Omitting server-side `user.email === invitation.email` enforcement on `POST /api/invitations/:token/accept`.

## How to Verify

- Inspect `shared/specify/spec.md`: verify HITL canonical non-disclosure rules were adopted cleanly.
- Inspect `apps/api/drizzle/0003_*.sql` and `apps/api/src/db/schema.ts`: confirm `token_hash` column (`NOT NULL`, unique/indexed), no raw `token` column, and reuse of `generateToken`/`hashToken` from `apps/api/src/auth/session.ts`.
- Inspect invitation API routes & serializer: confirm `GET /api/workspaces/:workspaceId/invitations` omits `token`/`tokenHash`; `GET /api/invitations/:token` omits `email`; `POST /accept` hashes the incoming token and enforces email equality.
- Verify API tests directly query `workspace_invitations.token_hash` in PostgreSQL and assert `token_hash === hashToken(rawToken)` and `!== rawToken`.

## Accepted Alternatives (Do NOT Flag)

- Case-insensitive vs lowercase-normalized email comparison (`toLowerCase().trim()`) consistent with existing user email normalization in `dd-tasks`.
- Keeping invite routes inside `apps/api/src/routes/workspaces.ts` or splitting into `apps/api/src/routes/invitations.ts` mounted in `app.ts`.
