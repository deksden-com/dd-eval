---
id: PLAN-05
domain: planning-and-verify
severity: material
stages:
  - plan
  - code
title: Fresh & Upgrade Migration Tests, Non-Vacuous act() Proofs & Vitest Timeouts
mined_from:
  - a41afc neon-hydrogen plan-review FIND-004
  - a41afc sol-luna code-review FIND-004
  - a41afc sol-luna code-review FIND-013
---
# `PLAN-05`: Fresh & Upgrade Migration Tests, Non-Vacuous `act()` Proofs & Vitest Timeouts

## Failure Mode

1. **Incomplete DB migration testing:** Failing to verify `workspace_members_role_check` (all three valid roles `'owner'`, `'member'`, `'viewer'`; PG `23514` on invalid role; `NOT NULL` / `23502` on `NULL` or omitted role), `runMigrations` idempotency (`[]` on second run), and preservation of pre-existing `'owner'`/`'member'` rows on **upgrade from `0002 -> 0003`**. Combined fresh + upgrade coverage satisfies the 3-role acceptance requirement — do NOT require re-inserting `'owner'`/`'member'` directly on a fresh DB when the upgrade test already proves all three roles succeed under the `0003` constraint and fresh DB proves `'viewer'`, `23514`, `23502`, and idempotency.
2. **Vacuous deferred-mock Web tests:** Asserting absence of a stale row or error *before* resolving the deferred mock response (without `await act(async () => ...)` or a `waitFor(...)` strictly gated on post-resolution state/fetch count) — so the test passes vacuously even if resolving the deferred promise later corrupts UI state (observed in `a41afc` `sol-luna` `FIND-013`).
3. **Oversized Vitest `it()` blocks hitting `5000ms` default timeout:** Bundling full DB migration + multi-endpoint RBAC matrix + race tests inside a single `it(...)` without explicit timeout headroom or split test cases.

## How to Verify

- Inspect `apps/api/tests/`: confirm direct SQL checks across fresh + upgrade tests cover valid 3 roles (`'owner'`, `'member'`, `'viewer'`), PG `23514` invalid role, `NOT NULL`, `runMigrations` idempotency, and `0002 -> 0003` row preservation, with safe timeouts / focused `it()` blocks.
- Inspect `apps/web/src/WorkspaceApp.test.tsx`: verify async race tests assert target invariants strictly *after* deferred promises resolve (via `await act(async () => ...)` or `waitFor(...)` keyed on a post-resolution call count / observable DOM change).

## Accepted Alternatives (Do NOT Flag)

- Putting fresh and upgrade migration tests in `workspaces.test.ts` OR a dedicated `workspace-role-migration.test.ts` file, and proving `'owner'`/`'member'` preservation + `'viewer'` insert in the upgrade test rather than repeating `'owner'`/`'member'` direct inserts on the fresh schema.
- Splitting heavy API tests into focused `it()` blocks OR passing explicit `{ timeout: 15000 }` / `{ timeout: 30000 }`.
- Using `waitFor(...)` gated on a post-resolution fetch count / observable state change instead of `await act(...)`.
- **Stage scoping:** Do NOT flag `plan` for omitting `act()` / `waitFor` syntax unless it skips fresh/upgrade migration tests or packs unsplit heavy DB scenarios without timeout headroom.
