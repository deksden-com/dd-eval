---
id: CONC-03
domain: concurrency
severity: material
stages:
  - plan
  - code
title: postgres.js COUNT(*) bigint String Comparison Bug
mined_from:
  - a41afc neon-hydrogen plan-review FIND-003
---
# `CONC-03`: `postgres.js` `COUNT(*)` `bigint` String Comparison Bug

## Failure Mode

In `postgres.js`, PostgreSQL `COUNT(*)` returns `int8` (`bigint`), which is decoded as a JavaScript **string** (e.g. `"1"`) at runtime unless cast. Writing strict numeric checks like `row.count === 1` or `row.count <= 1` silently evaluates `"1" === 1` as `false` (bypassing last-owner protection!) even though TypeScript accepts `{ count: number }` annotations.

## How to Verify

- Inspect `apps/api/src/routes/workspaces.ts` inside `PATCH`/`DELETE /members/:userId`: verify owner count uses `COUNT(*)::int`, `Number(row.count)`, or `lockedOwners.length` — never an uncast `COUNT(*)` compared with `===` / `!==`.

## Accepted Alternatives (Do NOT Flag)

- `SELECT COUNT(*)::int AS count`, `Number(row.count)`, OR fetching matching `owner` rows with `SELECT user_id FROM workspace_members ... FOR UPDATE` and checking `owners.length <= 1` (preferred because it avoids `COUNT(*)` entirely).
- **Stage scoping:** Do NOT flag `plan` for omitting `::int` / `Number(...)` casting syntax unless it prescribes an uncast `COUNT(*)` strict equality comparison (`row.count === 1`).
