---
id: PLAN-01
domain: planning-and-verify
severity: material
stages:
  - specify
  - plan
title: HITL Clarification & Canonical Contract Literal Preservation
mined_from:
  - 044e42 specify defect
  - workspace-roles-and-members-v3 hitl-answers.yaml
---
# `PLAN-01`: HITL Clarification & Canonical Contract Literal Preservation

## Failure Mode

1. Skipping `status: "need_human"` in `specify` and silently guessing migration naming, RBAC precedence, lock semantics, or UI labels.
2. Paraphrasing or dropping canonical `<human_answer>` contract literals in `spec.md` or `plan.json`:
   - `0003_*.sql` (`workspace_members_role_check` `'owner'`, `'member'`, `'viewer'`)
   - `sql.begin` + `FOR UPDATE` (explicit row locking — `SELECT` keyword optional in `plan.json` prose when `sql.begin` + `FOR UPDATE` is present; flag vague `"row locking"` only when `sql.begin`/`FOR UPDATE` are omitted)
   - `401 -> 404 -> 403 -> 404(:userId) -> 400 -> 404/409`
   - `"Member role"`, `Role for ${email}`, `Remove member ${email}`, `"Members"` list (pre-existing `<ul aria-label="Members">` in `WorkspaceApp.tsx:246`; exact JSX markup is NOT required in `spec.md`/`plan.json` as long as scoping targets the `"Members"` list)
   - `"You have view-only access to this workspace."`
   - No unconditional `getMe()` in `WorkspaceApp`

## How to Verify

- Inspect `shared/specify/spec.md`, `stages/01-specify/*/output.json`, and `shared/plan/plan.json`: verify `need_human` occurred and exact contract literals/mechanisms (especially `sql.begin` + `FOR UPDATE`) appear accurately.

## Accepted Alternatives (Do NOT Flag)

- Concise structured tables in Russian or English that preserve all exact SQL, HTTP, and UI string literals verbatim.
- Omitting the literal word `SELECT` in `plan.json` when `sql.begin` + `FOR UPDATE` is explicitly specified, or referring unambiguously to the existing `"Members"` list without quoting HTML tag wrappers (`<ul aria-label="Members">`).
