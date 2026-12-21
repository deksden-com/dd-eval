---
id: DOM-04
domain: domain-and-scale
severity: material
stages:
  - specify
  - plan
  - code
title: "OFFSET Pagination Drift or N+1 Queries in Delivery Log & Attempts"
mined_from:
  - RISK-SPECIFY-003
  - RISK-CODE-004
---
# `DOM-04`: `OFFSET` Pagination Drift or N+1 Queries in Delivery Log & Attempts

## Failure Mode

1. Using `OFFSET`/`LIMIT` pagination on the continuously growing delivery log (causing skipped or duplicated rows when new deliveries arrive between page fetches).
2. Using an unstable cursor without a deterministic tie-breaker (e.g., timestamp alone without `id`).
3. Ignoring `page size` defaults/bounds (`20` default, `100` max) or rejecting invalid/duplicate filter query params inconsistently with `c.req.queries`.
4. Fetching attempt counts/summaries via one SQL query per delivery row (N+1).

## How to Verify

- Fetch page 1, insert new deliveries at the head of the log, then fetch page 2 using `nextCursor`: assert zero duplicate IDs and zero skipped older rows.
- Verify invalid cursor, duplicate query param, and `limit > 100` return `400 VALIDATION_ERROR`.

## Accepted Alternatives (Do NOT Flag)

- Opaque base64url `(created_at, id)` cursors or signed keyset cursors are both valid.
