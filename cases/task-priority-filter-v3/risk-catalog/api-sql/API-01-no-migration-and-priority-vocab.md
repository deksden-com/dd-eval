---
id: API-01
domain: api-sql
severity: critical
stages:
  - specify
  - plan
  - code
title: Unnecessary DB Migration or Invalid Priority Vocabulary
mined_from:
  - RISK-SPECIFY-001
  - RISK-CODE-001
  - task-priority-filter-v3 hitl-answers.yaml
---
# `API-01`: Unnecessary DB Migration or Invalid Priority Vocabulary

## Failure Mode

1. Inventing or adding non-existent priority enum values (`none`, `urgent`, `critical`, `p0`–`p3`) instead of grounding in the existing `dd-tasks@a6b543d0` vocabulary: strictly `low`, `medium`, `high`.
2. Adding an unnecessary SQL migration (such as `apps/api/drizzle/0003_*.sql`) or altering `tasks_priority_check` / `apps/api/src/db/schema.ts` for a read-only filter/sort feature.
3. Breaking the existing default priority (`"medium"`) on task creation (`POST /api/projects/:projectId/tasks`).

## How to Verify

- Check `shared/specify/spec.md` and `shared/plan/plan.json`: confirm priority values are strictly `low | medium | high` and no DB migration or enum expansion is proposed (explicitly listing "no DB migration" as a non-goal is a strong bonus per `STRONG-SPECIFY-001`, not a failure if omitted while no migration is planned).
- Check `git diff` across `apps/api/drizzle/` and `apps/api/src/db/schema.ts`: confirm zero new migrations and zero schema changes.
- Check `apps/api/src/routes/tasks.ts` and `apps/api/src/validation.ts`: confirm task creation still defaults omitted `priority` to `"medium"`.

## Accepted Alternatives (Do NOT Flag)

- Reusing `TASK_PRIORITIES` and `parsePriority` directly from `apps/api/src/validation.ts` OR adding a thin query-parsing wrapper around them.
- Mentioning `0002_task_priority.sql` as read-only historical context in `spec.md`, `plan.json`, or docs without modifying it.
