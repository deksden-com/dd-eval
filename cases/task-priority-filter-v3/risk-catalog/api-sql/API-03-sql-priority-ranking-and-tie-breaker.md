---
id: API-03
domain: api-sql
severity: material
stages:
  - specify
  - plan
  - code
title: Wrong Priority Ranking Order, Missing Tie-Breaker, or Undefined SQL Param
mined_from:
  - GOLD-SPECIFY-001
  - GOLD-CODE-001
  - RISK-CODE-001
  - aa940e luna worker-context note
---
# `API-03`: Wrong Priority Ranking Order, Missing Tie-Breaker, or Undefined SQL Param

## Failure Mode

1. Sorting `priority` lexicographically (`high < low < medium` alphabetically) instead of semantic rank:
   - `priority_desc`: `high -> medium -> low`
   - `priority_asc`: `low -> medium -> high`
2. Missing deterministic tie-breaker `created_at ASC, id ASC` after the priority rank, or reversing the tie-breaker direction (e.g. `created_at DESC`).
3. Changing the default ordering (`created_at ASC, id ASC`) when `sort` is omitted or `sort=default`.
4. Passing `undefined` as a bound parameter into `postgres.js` (runtime error on optional filter) instead of conditional SQL fragments.

## How to Verify

- Inspect `shared/specify/spec.md`, `shared/plan/plan.json`, and `apps/api/src/routes/tasks.ts`: confirm explicit semantic ranking (`high`/`medium`/`low`), `created_at ASC, id ASC` tie-breaker in all modes, and safe conditional `postgres.js` fragments (matching the existing pattern in `PATCH /tasks/:taskId`).
- Verify API tests assert semantic order (ensuring `medium` sits between `high` and `low`, NOT after `low`) and equal-priority tie-breaking.

## Accepted Alternatives (Do NOT Flag)

- SQL `CASE priority WHEN 'high' THEN ... END`, `array_position(ARRAY['low','medium','high'], priority)`, or explicit branch queries — all are valid when order and tie-breaker match.
- Returning tasks matching `priority` in `default` order (`created_at ASC, id ASC`) when `priority` is combined with omitted/`default` `sort`.
