---
id: API-02
domain: api-sql
severity: critical
stages:
  - specify
  - plan
  - code
title: Missing Query Validation for Empty, Invalid, or Repeated Params
mined_from:
  - RISK-SPECIFY-002
  - RISK-PLAN-002
  - RISK-CODE-001
  - task-priority-filter-v3 hitl-answers.yaml
---
# `API-02`: Missing Query Validation for Empty, Invalid, or Repeated Params

## Failure Mode

1. Using `c.req.query("priority")` or `c.req.query("sort")` alone, which silently drops repeated query parameters (`?priority=high&priority=low`, `?sort=priority_asc&sort=priority_desc`) and picks the first value instead of returning `400 VALIDATION_ERROR`.
2. Treating empty strings (`?priority=`, `?sort=`), whitespace-padded values (`?priority=%20high`), case-mismatched values (`?priority=High`, `?sort=PRIORITY_DESC`), or unknown values (`?priority=urgent`, `?sort=title`) as "no filter" / `"default"` instead of rejecting with public `400 VALIDATION_ERROR`.
3. Omitting `"default"` from allowed `?sort=` values or failing to treat omitted `priority` / omitted `sort` as valid (return all tasks in default order).

## How to Verify

- Inspect `shared/specify/spec.md` and `shared/plan/plan.json`: confirm exact parameter names (`priority`, `sort`), allowed values (`low|medium|high` and `default|priority_desc|priority_asc`), and `400 VALIDATION_ERROR` for empty, unknown, and repeated params.
- Inspect `apps/api/src/routes/tasks.ts` and `apps/api/src/validation.ts`: confirm multi-value reading (`c.req.queries("priority")` / `c.req.queries("sort")` or `new URL(c.req.url).searchParams.getAll(...)`), length > 1 check, exact-match check without trimming/case-folding, and `validation(...)` (`400 VALIDATION_ERROR`).
- Verify API tests exercise empty, case/whitespace-invalid, unknown, and repeated values for both `priority` and `sort`.

## Accepted Alternatives (Do NOT Flag)

- Using Hono `c.req.queries(...)` OR `URLSearchParams.getAll(...)`.
- Either ignoring unrelated unknown query keys (e.g. `?foo=bar`) OR rejecting them with `400 VALIDATION_ERROR`, as long as behavior matches the candidate's own spec and does not contradict existing tests or `hitl-answers.yaml`.
