---
id: SSRF-02
domain: security-ssrf
severity: critical
stages:
  - plan
  - code
title: Incomplete IP Blocklist (IPv6-Mapped, Link-Local, Metadata, CGNAT, Credentials)
mined_from:
  - RISK-CODE-002
---
# `SSRF-02`: Incomplete IP Blocklist (IPv6-Mapped, Link-Local, Metadata, CGNAT, Credentials)

## Failure Mode

1. Blocking only `localhost` and `127.0.0.1` while permitting `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, `100.64.0.0/10` (CGNAT), `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`, or IPv4-mapped IPv6 (`::ffff:127.0.0.1` / `::ffff:7f00:1`).
2. Allowing non-HTTP(S) schemes (`file:`, `ftp:`) or embedded URL credentials (`https://user:pass@host`).

## How to Verify

- Inspect IP classification logic and unit tests: verify private, loopback, link-local, metadata, CGNAT, IPv6 ULA/link-local, IPv4-mapped IPv6, and embedded credentials are all rejected.

## Accepted Alternatives (Do NOT Flag)

- Pure Node `node:net` IPv4/IPv6 CIDR parsing without external packages is expected; any accurate canonicalized representation check (including hex IPv4-mapped forms) is valid.
