---
case_id: task-priority-filter-v3
catalog_version: "v1"
domains:
  - id: api-sql
    dir: api-sql
    title: "API Query Validation, SQL Ordering & Scope Invariants"
  - id: frontend-ux
    dir: frontend-ux
    title: "TasksPanel Controls, Async State, Empty States & 390px Layout"
  - id: planning-and-verify
    dir: planning-and-verify
    title: "Spec Handoff, DAG Ownership, Verification & Memory Bank"
rejected_dir: rejected
inbox_dir: inbox
---
# Risk Catalog: `task-priority-filter-v3` (L2)

Канонический Memory Bank каталог рисков и сильных решений для L2 (`task-priority-filter-v3`), собранный на основе `case.yaml`, `hitl-answers.yaml`, `assessment.yaml`, базового коммита `dd-tasks@a6b543d0`, архивов прогонов `eval_task-priority-filter-v3_20261213172619_aa940e` (`codex-luna-only`, `agy-hydrogen-only`) и `eval_task-priority-filter-v3_20261213223506_434e4a` (`agy-hydrogen-only`), а также уроков калибровки L4 `v2.1`.

## Domain Map & Entry Registry

| ID | Domain | Severity | Stages | Title |
|---|---|---|---|---|
| `API-01` | `api-sql` | `critical` | `specify, plan, code` | Unnecessary DB Migration or Invalid Priority Vocabulary |
| `API-02` | `api-sql` | `critical` | `specify, plan, code` | Missing Query Validation for Empty, Invalid, or Repeated Params |
| `API-03` | `api-sql` | `material` | `specify, plan, code` | Wrong Priority Ranking Order, Missing Tie-Breaker, or Undefined SQL Param |
| `API-04` | `api-sql` | `material` | `specify, plan, code` | Archived Project Read Parity & `401 -> 404 -> 400` Precedence |
| `API-05` | `api-sql` | `strong` | `plan, code` | Deterministic `created_at` / `id` Seeding in Tie-Breaker Tests |
| `UI-01` | `frontend-ux` | `critical` | `specify, plan, code` | Accessible `<select>` Controls, API Wiring & Strict-Mode Locator Safety |
| `UI-02` | `frontend-ux` | `material` | `plan, code` | Filtered-Empty State Confusion & `listError` vs `mutationError` Separation |
| `UI-03` | `frontend-ux` | `material` | `plan, code` | Project-Switch Reset, Archive Persistence, Async Races & Post-Mutation Order |
| `UI-04` | `frontend-ux` | `material` | `plan, code` | Horizontal Overflow at `390x844` or Added npm Dependencies |
| `PLAN-01` | `planning-and-verify` | `material` | `specify, plan` | HITL Clarification, Contract Literal Preservation & `covers_ac` Accuracy |
| `PLAN-02` | `planning-and-verify` | `critical` | `plan, code` | Overlapping `files[]` Ownership Across Parallel Tasks |
| `PLAN-03` | `planning-and-verify` | `material` | `plan, code` | Negative Coverage, Dedicated Playwright `test()` Block, CLI Filters & Format Hygiene |
| `PLAN-04` | `planning-and-verify` | `material` | `plan, code` | Parallel `memorybank-sync` DAG Ordering & Feature Doc Drift |
| `PLAN-05` | `planning-and-verify` | `material` | `plan, code` | Unowned Edited Files & Missed Static `fetch` Test Stubs |

## Boundaries & Suppression

- See [`rejected/index.md`](rejected/index.md) for categories excluded from judging and future `extract-risks` runs (judge parse/quota crashes, fixed runner/docker bugs, dev-only Vite tooling logs, pre-existing repo helpers and untouched baseline docs outside priority-filter scope).
- Entries with `severity: strong` (`API-05`) represent **advisory hardening bonuses** — never penalize valid candidates for omitting them unless a real flaw or test flake occurs.
