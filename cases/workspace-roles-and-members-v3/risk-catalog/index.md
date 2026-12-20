---
case_id: workspace-roles-and-members-v3
catalog_version: "v1"
domains:
  - id: rbac-migration
    dir: rbac-migration
    title: "DB Migration 0003, Viewer RBAC Matrix & HTTP Error Precedence"
  - id: concurrency
    dir: concurrency
    title: "PostgreSQL FOR UPDATE Locking, Last-Owner Invariant & Race Proofs"
  - id: frontend-ux
    dir: frontend-ux
    title: "Member Management UI, Self-Demotion/Removal, Viewer Read-Only & 390px"
  - id: planning-and-verify
    dir: planning-and-verify
    title: "Spec Handoff, DAG Ownership, Verification Commands & Memory Bank"
rejected_dir: rejected
inbox_dir: inbox
---
# Risk Catalog: `workspace-roles-and-members-v3` (L3)

Канонический Memory Bank каталог рисков и сильных решений для L3 (`workspace-roles-and-members-v3`), собранный на основе `case.yaml`, `hitl-answers.yaml`, `assessment.yaml`, базового коммита `dd-tasks@a6b543d0`, архивов прогонов `eval_workspace-roles-and-members-v3_20261210115206_a41afc` (`codex-sol-luna`, `agy-neon-hydrogen`) и `eval_workspace-roles-and-members-v3_20261215060212_044e42` (`codex-terra-only`), а также уроков калибровки L4 `v2.1`.

## Domain Map & Entry Registry

| ID | Domain | Severity | Stages | Title |
|---|---|---|---|---|
| `RBAC-01` | `rbac-migration` | `critical` | `specify, plan, code` | Missing Migration `0003` or Unsynced Role Enum Types |
| `RBAC-02` | `rbac-migration` | `critical` | `specify, plan, code` | Incomplete `viewer` or `member` RBAC Mutation Matrix |
| `RBAC-03` | `rbac-migration` | `critical` | `specify, plan, code` | Reversed HTTP Error Precedence (`403` vs `404(:userId)` vs `400` vs `409`) |
| `RBAC-04` | `rbac-migration` | `material` | `specify, plan, code` | Member Endpoints Contract & Immediate Revocation (`404`) |
| `RBAC-05` | `rbac-migration` | `material` | `plan, code` | Vacuous Task Revocation & Missing Archived Precedence Tests |
| `RBAC-06` | `rbac-migration` | `strong` | `plan, code` | Fail-Closed Allowlist Write Guards (`canWrite` / `owner, member`) |
| `CONC-01` | `concurrency` | `critical` | `specify, plan, code` | Missing `sql.begin` + `FOR UPDATE` Last-Owner Protection |
| `CONC-02` | `concurrency` | `material` | `plan, code` | Missing Post-Lock Caller Re-Authorization & Lock Scope Hygiene |
| `CONC-03` | `concurrency` | `material` | `plan, code` | `postgres.js` `COUNT(*)` `bigint` String Comparison Bug |
| `CONC-04` | `concurrency` | `material` | `plan, code` | Missing or Order-Brittle `Promise.all` Last-Owner Race Proof |
| `UI-01` | `frontend-ux` | `critical` | `specify, plan, code` | Member Controls, Exact Labels/Aria-Labels & Unit Test Compatibility |
| `UI-02` | `frontend-ux` | `critical` | `specify, plan, code` | `viewer` Read-Only Hiding, Exact Banner & `ARCHIVED_BANNER` Preservation |
| `UI-03` | `frontend-ux` | `material` | `plan, code` | Self-Demotion/Removal Refresh, Impure Updaters & Post-Write Recovery |
| `UI-04` | `frontend-ux` | `material` | `plan, code` | Client Async State Races (`GET` vs Mutation, `A->B->A`, Refresh Suppression) |
| `UI-05` | `frontend-ux` | `material` | `plan, code` | `390x844` Overflow, Locator Scoping & E2E `PATCH` Synchronization |
| `PLAN-01` | `planning-and-verify` | `material` | `specify, plan` | HITL Clarification & Canonical Contract Literal Preservation |
| `PLAN-02` | `planning-and-verify` | `critical` | `plan, code` | Overlapping `files[]` Ownership Across Parallel Tasks |
| `PLAN-03` | `planning-and-verify` | `material` | `plan` | Leaf `verify_cmd` Missing DB Proofs or Broken `--` Path Filters |
| `PLAN-04` | `planning-and-verify` | `material` | `plan, code` | Parallel `memorybank-sync` DAG Ordering & Role Documentation Drift |
| `PLAN-05` | `planning-and-verify` | `material` | `plan, code` | Fresh & Upgrade Migration Tests, Non-Vacuous `act()` Proofs & Vitest Timeouts |
| `PLAN-06` | `planning-and-verify` | `material` | `plan, code` | Unowned Edited Existing Test Suites |

## Boundaries & Suppression

- See [`rejected/index.md`](rejected/index.md) for categories excluded from judging and future `extract-risks` runs (judge parse/quota crashes, fixed runner/docker bugs, dev-only Vite tooling logs, pre-existing unrelated helpers, and multi-node rolling-deploy cutover runbooks not applicable to single-node `dd-tasks`).
- Entries with `severity: strong` (`RBAC-06`) represent **advisory hardening bonuses** — never penalize valid candidates for using explicit `role === "viewer"` checks when PostgreSQL `CHECK` and TypeScript `Role` union enforce the closed set.
