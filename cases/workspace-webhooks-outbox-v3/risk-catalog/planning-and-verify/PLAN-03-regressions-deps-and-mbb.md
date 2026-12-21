---
id: PLAN-03
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Regression in Legacy Suites, Slow sleep() Tests, New Deps, or MBB v3 Drift
mined_from:
  - RISK-PLAN-003
  - GOLD-CODE-003
---
# `PLAN-03`: Regression in Legacy Suites, Slow `sleep()` Tests, New Deps, or MBB v3 Drift

## Failure Mode

1. Breaking or weakening any existing `v3-cp-05` test suite (`health`, `core`, `roles-members`, `invitations`, `workflow-comments`).
2. Adding external npm dependencies (or Redis/brokers) instead of Node 22 built-ins + existing PostgreSQL.
3. Relying on real multi-second `sleep()` calls in tests for backoff/grace/lease timing instead of configurable env/options or clock injection.
4. Failing to update `.memory-bank/` v3 docs or leaving broken `code:` links failing `mb-lint --root . --profile v3 --strict`.

## How to Verify

- Check `package.json` diffs for zero added dependencies.
- Run all 8 checks including `mb-lint` and confirm `test:api` and `test:browser` stay fast and reliable.

## Accepted Alternatives (Do NOT Flag)

- Updating legacy test assertions strictly when an additive schema/UI change requires it (e.g. a new tab or added response field) is valid as long as no legacy behavior is removed or weakened.
