---
id: PLAN-01
domain: planning-and-verify
severity: material
stages:
  - specify
  - plan
title: Paraphrasing or Dropping Canonical <human_answer> Contract Literals
mined_from:
  - RISK-SPECIFY-003
  - L4 report.json critical_defects
---
# `PLAN-01`: Paraphrasing or Dropping Canonical `<human_answer>` Contract Literals

## Failure Mode

During `specify` -> `plan` handoff:
1. Paraphrasing or renaming explicit schema columns/fields from `<human_answer>` (e.g., `invited_by` weakened to "author", leading code workers to create `author_id`), or altering `POST /accept` response shape (`{ member: { workspaceId, userId, role }, workspace: { id, name } }`).
2. Dropping exact UI labels (`Invitations`, `Invite member`, `Accept invitation`, `Revoke`), exact attributes (`data-testid="created-invite-link"`), or failing to clarify whether `invitePath` in the banner is relative or shareable full origin URL.
3. Cross-task ambiguity where `plan.json` and `plan.md` state conflicting `verify_cmd` or column/test-ID literals.

## How to Verify

- Compare `<human_answer>` literals against `shared/specify/spec.md` and `shared/plan/plan.json` task briefs:
  - Column names: `token_hash`, `invited_by`, `accepted_at`, `revoked_at`, `expires_at`, `created_at`
  - UI labels & testids: `Invitations`, `Invite member`, `Accept invitation`, `Revoke`, `data-testid="created-invite-link"`
  - Exact TTL bounds (`ttlHours` integer `1..720`, default `168`).

## Accepted Alternatives (Do NOT Flag)

- Keeping `spec.md` concise while referencing or reproducing exact SQL column names, routes, and UI contract literals verbatim in task descriptions (`plan.json`).
