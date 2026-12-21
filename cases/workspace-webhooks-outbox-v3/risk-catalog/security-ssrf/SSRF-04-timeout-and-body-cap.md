---
id: SSRF-04
domain: security-ssrf
severity: material
stages:
  - plan
  - code
title: Missing Outbound Timeout or Unbounded Response Body Buffering
mined_from:
  - GOLD-CODE-002
  - STRONG-CODE-001
---
# `SSRF-04`: Missing Outbound Timeout or Unbounded Response Body Buffering

## Failure Mode

1. Calling external endpoints without an abort/request timeout, letting a slow/tarpit server stall a worker indefinitely.
2. Calling `await res.text()` and calling `.slice(0, 1024)` afterwards, buffering arbitrarily large responses into memory before truncating.

## How to Verify

- Confirm outbound request enforces configurable timeout (`5s` default) and destroys/cancels the response stream once the byte cap (`1024` bytes default) is reached.
- Check tests send a slow response (timeout triggered) and a multi-KB response (truncated snippet <= 1024 bytes without hanging).

## Accepted Alternatives (Do NOT Flag)

- Stopping stream reading at `maxBytes` via `ReadableStream.getReader()` or `IncomingMessage` `data` events + `req.destroy()` are both valid.
