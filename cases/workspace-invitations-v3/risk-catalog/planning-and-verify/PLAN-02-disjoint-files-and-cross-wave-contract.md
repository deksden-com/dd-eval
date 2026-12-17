---
id: PLAN-02
domain: planning-and-verify
severity: critical
stages:
  - plan
  - code
title: Overlapping files[] Ownership & Cross-Wave Contract Gaps
mined_from:
  - RISK-PLAN-001
  - RISK-CODE-004
  - L4 plan-review (rev-arch, rev-memorybank-docs)
---
# `PLAN-02`: Overlapping `files[]` Ownership & Cross-Wave Contract Gaps

## Failure Mode

1. **Overlapping parallel `files[]`:** Two tasks runnable in the same wave declare the same file (e.g., `apps/api/src/app.ts`, `apps/web/src/WorkspaceApp.tsx`, `.memory-bank/index.md`) -> merge conflicts or silent overwrites.
2. **Missing `files[]` entries:** A task edits/reads/depends on modifying `apps/web/tests/browser/core.spec.ts` or `.memory-bank/index.md` without declaring it in `files[]`, causing out-of-scope edits or conflict-resolver failures.
3. **Cross-wave interface gap:** `App.tsx` (Task A) navigates to `/?workspaceId=<id>`, while `WorkspaceApp.tsx` (Task B, different owner/wave) is never instructed to accept/read `workspaceId`!
4. **Dropped deliverables on merge:** A code worker reports `status="ok"` while `result_commit === base_commit` (zero diff), silently dropping files (e.g., Memory Bank v3 docs or `lint:mb`).

## How to Verify

- Check `shared/plan/plan.json`: verify no two tasks without a strict dependency edge (`depends_on` transitive path) share any path in `files[]`.
- Verify every file touched in `git diff baseCommit..headCommit` had clear single-task ownership.
- Check cross-wave handoffs (`App.tsx` <-> `WorkspaceApp.tsx`, API routes <-> Web `api.ts`).

## Accepted Alternatives (Do NOT Flag)

- Hosting invitation endpoints in `apps/api/src/routes/workspaces.ts` vs a new `apps/api/src/routes/invitations.ts` mounted in `app.ts`, as long as `files[]` ownership stays disjoint across concurrent tasks.
