---
case_id: workspace-invitations-v3
catalog_version: "v1"
domains:
  - id: security
    dir: security
    title: "Security, Tokens, Redirects & Input Validation"
  - id: concurrency
    dir: concurrency
    title: "PostgreSQL Locking, Transactions & TTL Clock Semantics"
  - id: frontend-ux
    dir: frontend-ux
    title: "SPA Routing, Navigation, Async UI Races & 390px Layout"
  - id: planning-and-verify
    dir: planning-and-verify
    title: "Spec Handoff, DAG Ownership, Verification & Memory Bank"
rejected_dir: rejected
inbox_dir: inbox
---
# Risk Catalog: `workspace-invitations-v3` (L4)

Канонический Memory Bank каталог рисков и сильных решений для L4 (`workspace-invitations-v3`), собранный из 71 `report.json` (452 оценки стадий, 492 не-сбойных `critical_defects`, 55 `golden_candidates`) и 62 этапов `plan-review` из 19 архивов `.tar.zst`.

## Domain Map & Entry Registry

| ID | Domain | Severity | Stages | Title |
|---|---|---|---|---|
| `SEC-01` | `security` | `critical` | `specify, plan, code` | Raw Token Storage & Public Email Disclosure |
| `SEC-02` | `security` | `critical` | `specify, plan, code` | Open Redirect & Post-Parse Normalization Bypass in `?next=` |
| `SEC-03` | `security` | `material` | `specify, plan, code` | Status Probing Before Email Binding (`409` vs `403` Precedence) |
| `SEC-04` | `security` | `material` | `specify, plan, code` | Embedded NUL Bytes & Lone UTF-16 Surrogates in `parseEmail` |
| `SEC-05` | `security` | `strong` | `plan, code` | Hono Empty `:token` Segment Auth Bypass (`POST /invitations//accept`) |
| `SEC-06` | `security` | `strong` | `plan, code` | Token Leakage in Same-Origin `Referer` (`Referrer-Policy: strict-origin`) |
| `CONC-01` | `concurrency` | `critical` | `specify, plan, code` | Missing `sql.begin` + `FOR UPDATE` & `Promise.all` DB Proofs |
| `CONC-02` | `concurrency` | `material` | `specify, plan, code` | Workspace-vs-Invitation Lock-Order Inversion / FK Deadlock |
| `CONC-03` | `concurrency` | `material` | `specify, plan, code` | Stale Transaction-Start `now()` vs Post-Lock `clock_timestamp()` |
| `CONC-04` | `concurrency` | `material` | `plan, code` | TTL Anchor Skew (`DEFAULT NOW()`) & JS `Date` Sub-Millisecond Truncation |
| `CONC-05` | `concurrency` | `material` | `specify, plan, code` | Direct `Add member` vs `POST /accept` Composite-PK Race & Role Overwrite |
| `CONC-06` | `concurrency` | `material` | `specify, plan, code` | Non-Atomic Expired Supersede & Partial Index Contention |
| `UI-01` | `frontend-ux` | `material` | `plan, code` | Anonymous `/` Redirect Regression, Search-Blind `navigate()`, & Blank Screens |
| `UI-02` | `frontend-ux` | `material` | `plan, code` | Auto Auth Redirect Using `pushState` Instead of `replaceState` (Back Loop) |
| `UI-03` | `frontend-ux` | `material` | `plan, code` | Failure to Select Newly Accepted Workspace for Multi-Workspace Users |
| `UI-04` | `frontend-ux` | `material` | `plan, code` | Coupling `GET /invitations` in Shared `Promise.all` (Breaking Legacy 404/Lists) |
| `UI-05` | `frontend-ux` | `material` | `plan, code` | Losing One-Time Invite URL or Hiding New Row on `GET` / `409` Errors |
| `UI-06` | `frontend-ux` | `material` | `plan, code` | Client Async State Races (Stale `GET` vs `Revoke`, Initial Load, Switch/Unmount) |
| `UI-07` | `frontend-ux` | `material` | `plan, code` | Horizontal Overflow at `390px` for Long Emails / 100-Char Workspace Names |
| `PLAN-01` | `planning-and-verify` | `material` | `specify, plan` | Paraphrasing or Dropping Canonical `<human_answer>` Contract Literals |
| `PLAN-02` | `planning-and-verify` | `critical` | `plan, code` | Overlapping `files[]` Ownership & Cross-Wave Contract Gaps |
| `PLAN-03` | `planning-and-verify` | `material` | `plan` | Unsatisfiable `verify_cmd` Env Guards or DB-Free Test Skipping |
| `PLAN-04` | `planning-and-verify` | `material` | `plan, code` | Parallel `memorybank-sync` vs `e2e-browser` & Base Architecture Doc Drift |
| `PLAN-05` | `planning-and-verify` | `material` | `plan, code` | Missing Boundary/Invariant Coverage & Monolithic Vitest `5000ms` Timeouts |
| `PLAN-06` | `planning-and-verify` | `material` | `plan` | Oversized Monolithic Tasks Exceeding Worker Timeouts |

## Boundaries & Suppression

- See [`rejected/index.md`](rejected/index.md) for categories excluded from judging and future `extract-risks` runs (judge parse/quota crashes, fixed runner/docker bugs, dev-only Vite tooling logs, pre-existing repo helpers outside feature scope).
- Entries with `severity: strong` (`SEC-05`, `SEC-06`) represent **advisory hardening bonuses** — never penalize valid candidates for omitting them unless explicit defects (like an unauthenticated security hole) occur.
