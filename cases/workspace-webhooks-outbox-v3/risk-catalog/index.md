---
case_id: workspace-webhooks-outbox-v3
catalog_version: "v2"
domains:
  - id: security-crypto
    dir: security-crypto
    title: "At-Rest Encryption, Secret Rotation, HMAC Signing & Payload Hygiene"
  - id: security-ssrf
    dir: security-ssrf
    title: "Delivery-Time SSRF, DNS Pinning, Redirects & Response Limits"
  - id: concurrency-reliability
    dir: concurrency-reliability
    title: "Transactional Outbox, Multi-Worker Claims, Lease Recovery, DLQ & Replay Races"
  - id: domain-and-scale
    dir: domain-and-scale
    title: "Event Taxonomy, No-Op Suppression, Project Scoping & Cursor Pagination"
  - id: ops-and-ui
    dir: ops-and-ui
    title: "Observability, Graceful Shutdown, Redacted Logging & Owner Webhooks UI"
  - id: planning-and-verify
    dir: planning-and-verify
    title: "Recipe-Free Architecture Design, DAG Ownership, Verification & MBB v3"
rejected_dir: rejected
inbox_dir: inbox
---
# Risk Catalog: `workspace-webhooks-outbox-v3` (L5 — Calibrated v2)

Memory Bank каталог инвариантных рисков для `L5` (`workspace-webhooks-outbox-v3`, Scope S2, recipe-free ТЗ поверх `v3-cp-05-platform-core`). Содержит 6 доменов и 24 карточки; откалиброван до `v2` по итогам 3-ячеечного пилота L5 и `dd-eval extract-risks` (6 `[EXTEND]`-расширений и 9 уточнений по спорам судей).

## Domain Map & Entry Registry

| ID | Domain | Severity | Stages | Title |
|---|---|---|---|---|
| `CRYPTO-01` | `security-crypto` | `critical` | `specify, plan, code` | Plaintext Signing Secrets in PostgreSQL or Missing Prod Fail-Closed Key |
| `CRYPTO-02` | `security-crypto` | `critical` | `specify, plan, code` | Secret, Token, Password, or Hash Leakage in Responses, Logs, or Payloads |
| `CRYPTO-03` | `security-crypto` | `material` | `specify, plan, code` | Broken Dual-Secret Rotation Grace Window or Missing Early Revocation |
| `CRYPTO-04` | `security-crypto` | `material` | `specify, plan, code` | Unsigned Timestamp / Missing Replay Protection or Non-Raw-Body HMAC |
| `SSRF-01` | `security-ssrf` | `critical` | `specify, plan, code` | Validation-Only SSRF Check Missing Delivery-Time DNS Enforcement |
| `SSRF-02` | `security-ssrf` | `critical` | `plan, code` | Incomplete IP Blocklist (IPv6-Mapped, Link-Local, Metadata, CGNAT, Credentials) |
| `SSRF-03` | `security-ssrf` | `critical` | `plan, code` | Blind 3xx Redirect Following or Enabled Local HTTP Override by Default |
| `SSRF-04` | `security-ssrf` | `material` | `plan, code` | Missing Outbound Timeout or Unbounded Response Body Buffering |
| `CONC-01` | `concurrency-reliability` | `critical` | `specify, plan, code` | Non-Transactional Event Publishing (Lost or Phantom Events) |
| `CONC-02` | `concurrency-reliability` | `critical` | `specify, plan, code` | DB Transaction Held Open Across Outbound HTTP I/O |
| `CONC-03` | `concurrency-reliability` | `critical` | `specify, plan, code` | Missing Multi-Worker Exclusivity or Deadlock Against Existing Locks |
| `CONC-04` | `concurrency-reliability` | `material` | `specify, plan, code` | Missing Stale-Lease Crash Recovery or Broken Retry/DLQ Classification |
| `CONC-05` | `concurrency-reliability` | `material` | `plan, code` | Racy Single/Bulk DLQ Replay or Circuit Breaker Starving Healthy Endpoints |
| `DOM-01` | `domain-and-scale` | `material` | `specify, plan, code` | Missing Event Types Across the 5 Modules or Mutable Retry Payload |
| `DOM-02` | `domain-and-scale` | `material` | `specify, plan, code` | Duplicate Events on Idempotent No-Op Archive, Restore, or PATCH |
| `DOM-03` | `domain-and-scale` | `material` | `specify, plan, code` | Missing Cross-Tenant `projectId` Validation or Scope Filtering Leakage |
| `DOM-04` | `domain-and-scale` | `material` | `specify, plan, code` | `OFFSET` Pagination Drift or N+1 Queries in Delivery Log & Attempts |
| `OPS-01` | `ops-and-ui` | `material` | `plan, code` | Missing Worker Graceful Shutdown or Broken `/api/health` Compatibility |
| `OPS-02` | `ops-and-ui` | `material` | `plan, code` | Incomplete Attempt History, Workspace Queue Metrics, or Secret Logging |
| `OPS-03` | `ops-and-ui` | `material` | `specify, plan, code` | RBAC Leaks (`member`/`viewer` Access) or Missing One-Time Secret UX |
| `OPS-04` | `ops-and-ui` | `material` | `plan, code` | Webhooks UI Async State Races, Missing Replay/Pause Controls, or `390px` Overflow |
| `PLAN-01` | `planning-and-verify` | `critical` | `specify, plan, code` | Overlapping Parallel `files[]` Ownership or Missing Cross-Wave Contracts |
| `PLAN-02` | `planning-and-verify` | `material` | `plan, code` | Missing Real Multi-Worker, Recovery, SSRF, or Mock-Receiver E2E Proofs |
| `PLAN-03` | `planning-and-verify` | `material` | `plan, code` | Regression in Legacy Suites, Slow `sleep()` Tests, New Deps, or MBB v3 Drift |

## Boundaries & Suppression

- See [`rejected/index.md`](rejected/index.md) for categories excluded from judging and future `extract-risks` runs.
- Because `task.md` and `hitl-answers.yaml` are intentionally recipe-free, **do NOT penalize** valid alternative table names, route paths, header conventions, encryption envelopes, claim SQL patterns, or backoff formulas when all functional, security, and concurrency invariants hold.
