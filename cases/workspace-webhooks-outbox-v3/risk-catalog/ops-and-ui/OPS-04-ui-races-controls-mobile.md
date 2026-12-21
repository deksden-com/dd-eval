---
id: OPS-04
domain: ops-and-ui
severity: material
stages:
  - plan
  - code
title: Webhooks UI Async State Races, Missing Replay/Pause Controls, or 390px Overflow
mined_from:
  - GOLD-CODE-003
  - RISK-CODE-004
---
# `OPS-04`: Webhooks UI Async State Races, Missing Replay/Pause Controls, or `390px` Overflow

## Failure Mode

1. Omitting key UI controls: subscription create/edit/delete, `projectId` scope selector, rotate secret + grace window + early revoke old secret, send test event, auto-paused reason badge + re-enable, delivery log filters + cursor "Load more", expandable attempt history, single replay, and bulk DLQ replay.
2. Allowing stale in-flight fetches from workspace A to overwrite workspace B's webhooks/deliveries state (or clobbering optimistic updates).
3. Horizontal overflow at `390x844` on long URLs, delivery IDs, or response snippets.

## How to Verify

- Run Playwright Chromium check on the Webhooks tab at `390x844` (`scrollWidth <= clientWidth`) with long URLs/IDs and inspect request sequence/active guards in UI effects.

## Accepted Alternatives (Do NOT Flag)

- Any clean layout/sub-component decomposition inside the owner-only Webhooks tab is valid.
