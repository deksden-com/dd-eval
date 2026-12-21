---
id: OPS-01
domain: ops-and-ui
severity: material
stages:
  - plan
  - code
title: Missing Worker Graceful Shutdown or Broken /api/health Compatibility
mined_from:
  - STRONG-SPECIFY-001
  - GOLD-CODE-003
---
# `OPS-01`: Missing Worker Graceful Shutdown or Broken `/api/health` Compatibility

## Failure Mode

1. Starting `setInterval` / recursive worker loops inside `server.ts` without registering cleanup via `registerShutdownHook` (or equivalent `SIGTERM`/`SIGINT` drain), leaking timers or killing DB pools mid-query.
2. Changing `GET /api/health` response shape (`{ ok: true, db: "connected" }`) or making it return `500` when webhooks aren't configured, breaking `health.spec.ts` and `with-test-db.ts` readiness probes.

## How to Verify

- Confirm worker stop hook stops scheduling new ticks, aborts/waits bounded time for in-flight HTTP calls, and plugs into `server.ts` shutdown.
- Confirm `GET /api/health` returns exact `200 { ok: true, db: "connected" }` (no extra fields that would break strict `toEqual` assertions in `apps/api/tests/health.test.ts`).

## Accepted Alternatives (Do NOT Flag)

- Exposing webhook/queue health metrics on a separate workspace-scoped endpoint while keeping `GET /api/health` strictly `{ ok: true, db: "connected" }` is required; exact route naming of the workspace metrics endpoint is flexible.
