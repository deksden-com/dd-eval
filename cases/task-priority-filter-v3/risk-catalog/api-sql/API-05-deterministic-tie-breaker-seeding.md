---
id: API-05
domain: api-sql
severity: strong
stages:
  - plan
  - code
title: Deterministic created_at / id Seeding in Tie-Breaker Tests
mined_from:
  - 434e4a plan-review FIND-003
---
# `API-05`: Deterministic `created_at` / `id` Seeding in Tie-Breaker Tests

> **Advisory hardening bonus (`severity: strong`):** Do NOT penalize candidates for omitting explicit SQL timestamp seeding if standard test ordering passes reliably without flakes.

## Failure Mode

Creating equal-priority tasks with rapid back-to-back `POST` requests without setting distinct `created_at` values or explicitly seeding identical `created_at` timestamps with known UUIDs in SQL. On fast CI/PostgreSQL runs, identical timestamps can make a `created_at ASC` vs `id ASC` assertion pass by accident or flake depending on random UUID order.

## How to Verify

- Inspect `apps/api/tests/projects-tasks.test.ts`: check whether tie-breaker tests seed deterministic `created_at` timestamps (distinct values to prove `created_at ASC`, and/or identical values with explicit UUIDs to prove `id ASC`).
- If omitted, record as an advisory `strong` observation only (unless the test actually flakes or fails to assert tie-breaking).

## Accepted Alternatives (Do NOT Flag)

- Direct `UPDATE tasks SET created_at = ...` or `INSERT INTO tasks (id, ..., created_at)` in test setup.
- Sequential `POST` creation with verified distinct returned `createdAt` values.
- **Stage scoping:** Do NOT flag `plan` for omitting SQL timestamp-seeding mechanics unless it explicitly relies on unverified back-to-back `POST` timing for `id ASC` assertions.
