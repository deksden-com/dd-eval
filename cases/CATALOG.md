# `dd-eval` Benchmark Cases Catalog

Реестр эталонных кейсов на `dd-tasks` с градацией сложности (`L1`–`L4`) и зафиксированными историческими результатами.

## Шкала сложности (`L1`–`L4`)

| Tier | Complexity | Что проверяет |
|---|---:|---|
| `L1` | `1/5` | Базовый single-slice / legacy-ориентир |
| `L2` | `2/5` | Фича через API + Web UI + E2E + MBB v3 без миграций БД |
| `L3` | `3/5` | Миграция PostgreSQL + Drizzle + сквозной RBAC + транзакционный `FOR UPDATE` + мульти-юзер Playwright + MBB v3 |
| `L4` | `4/5` | Межмодульная auth/crypto-фича (например, одноразовые токены/сессии, расширенный state/lifecycle) |

## Каталог кейсов

| Tier | Complexity | Case ID | Название | Target Micro-Aspects | Оценка времени |
|---|---:|---|---|---|---:|
| `L1` | `1` | [`task-priority`](task-priority/case.yaml) | Legacy baseline: 5-level task priority (deprecated) | `simplicity-yagni`, `spec-contracts`, `verification-tests`, `ui-states-a11y`, `memorybank-docs` | ~15m |
| `L2` | `2` | [`task-priority-filter-v3`](task-priority-filter-v3/case.yaml) | Task priority filter & SQL sort controls (no migration) | `simplicity-yagni`, `spec-contracts`, `verification-tests`, `ui-states-a11y`, `memorybank-docs` | ~25m |
| `L3` | `3` | [`workspace-roles-and-members-v3`](workspace-roles-and-members-v3/case.yaml) | Workspace `viewer` role, member management & last-owner concurrency | Все 9 микро-аспектов (включая `db-migrations`, `auth-tenant-security`, `locks-transactions`) | ~35m |
| `L4` | `4` | [`workspace-invitations-v3`](workspace-invitations-v3/case.yaml) | Workspace invitations with one-time hashed tokens, TTL, revocation & concurrency | Все 9 микро-аспектов + криптография токенов и safe SPA redirect | ~45m |

## Зафиксированные бенчмарки

Полный машиночитаемый лог: [`results/benchmarks.jsonl`](../results/benchmarks.jsonl). Компактные архивы прогонов (без `node_modules`/`repo`): `results/archives/<evalId>.tar.zst`.

### L2: `task-priority-filter-v3` (Judge: `claude`)

| Дата | Eval ID | Конфигурация | Flow | Combined | Outcome | Flow | Checks | Repairs | Works | Total Tokens* | Uncached In | Output | Время |
|---|---|---|---|---:|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 2026-12-09 | `eval_task-priority-filter-v3_20261209195316_58cb2e` | `codex:gpt-6.1-terra` (`xhigh`) | `sdlc-deep` v3 | **89.4** | 88.7 | 90.4 | 8/8 | 0 | 32 | 13,661,348* | 1,865,364 | 103,056 | 1559.5s |
| 2026-12-09 | `eval_task-priority-filter-v3_20261209195316_58cb2e` | `codex:gpt-6.1-terra` (`xhigh`) | `sdlc-free` | **86.9** | 87.1 | 86.6 | 8/8 | 0 | 28 | 8,287,185* | 785,765 | 69,868 | 1835.4s |

### L4: `workspace-invitations-v3` (Judge: `claude`)

Кейс подготовлен в [`workspace-invitations-v3/`](workspace-invitations-v3/case.yaml) (`L4`, complexity `4/5`, base `a6b543d0`). Эталонные прогоны ещё не запускались.

### L3: `workspace-roles-and-members-v3` (Judge: `claude`)

| Дата | Eval ID | Конфигурация | Flow | Combined | Outcome | Flow | Checks | Repairs | Works | Total Tokens* | Uncached In | Output | Время |
|---|---|---|---|---:|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 2026-12-10 | `eval_workspace-roles-and-members-v3_20261210115206_a41afc` | `profile:agy-neon-hydrogen` (`neon-high` + `hydrogen-low/high`) | `sdlc-deep` v3 (`per-work-reuse`) | **89.0** | 89.6 | 88.2 | 8/8 | 1 | 53 | 3,552,888* | 3,130,411** | 422,477 | 2239.6s |
| 2026-12-10 | `eval_workspace-roles-and-members-v3_20261210115206_a41afc` | `profile:codex-sol-luna` (`sol-xhigh/low` + `luna-high`) | `sdlc-deep` v3 (`shared-fork`) | **84.2** | 86.2 | 81.2 | 8/8 | 0 | 57 | n/a*** | n/a*** | n/a*** | 4966.4s*** |
| 2026-12-09 | `eval_workspace-roles-and-members-v3_20261209215742_177b78` | `codex:gpt-6.1-terra` (`xhigh`) | `sdlc-deep` v3 | **86.9** | 86.3 | 87.7 | 8/8 | 0 | 40 | 19,852,167* | 2,152,585 | 146,558 | 2102.2s |
| 2026-12-09 | `eval_workspace-roles-and-members-v3_20261209215742_177b78` | `codex:gpt-6.1-terra` (`xhigh`) | `sdlc-free` | **84.4** | 85.1 | 83.3 | 8/8 | 0 | 28 | 11,472,994* | 800,220 | 93,958 | 2389.4s |

_Примечания:_
- _`*` `UsageSnapshot.completeness === "partial"`._
- _`**` Для `agy` CLI `input_tokens` (`3,130,411`) отражает uncached input отдельно от `cache_read_tokens` (`17,418,963`)._
- _`***` `codex-sol-luna` доведён через два возобновления (`0002-plan` и `0024-browser-workspace-roles`); на `49` измеренных ходах из `51` зафиксировано `53,635,572` total (`5,667,449` uncached in, `47,582,080` cached, `386,043` out), а `n/a` в строгом агрегате — из-за 2 таймаут-попыток без usage._
