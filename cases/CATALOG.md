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

### L4: `workspace-invitations-v3` (3-Way Judges: `claude`, `codex:gpt-6.2-sol xhigh`, `agy:gemini-4-neon-xhigh`)

#### Каноническая 16-ячеечная матрица (`8 профилей × 2 флоу`)

| Дата | Eval ID | Конфигурация | Flow | Консенсус (3 судьи) | Claude | Codex (`sol-xhigh`) | Agy (`neon-xhigh`) | Checks | Repairs | Works | Total Tokens* | Uncached In | Output | Время |
|---|---|---|---|---:|---:|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 2026-12-11 | `eval_workspace-invitations-v3_20261211203703_73325d` | `profile:codex-astra-xhigh` (`gpt-6.2-astra xhigh`) | `sdlc-free` (`shared-fork`) | **94.4** | **89.5** | 96.6 | 97.2 | 8/8 | 0 | 18 | 16,327,672* | 979,351 | 156,513 | 2553.6s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-sol-luna` (`sol-xhigh/low` + `luna-high`) | `sdlc-deep` v3 (`shared-fork`) | **94.1** | **92.5** | 95.2 | 94.6 | 8/8 | 1 | 25 | 20,270,007* | 2,219,603 | 220,004 | 2349.8s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212025301_7b1537` | `profile:codex-astra-63-high` (`gpt-6.3-astra high`) | `sdlc-free` (`shared-fork`) | **94.1** | **89.8** | 95.3 | 97.2 | 8/8 | 1 | 14 | 14,995,054* | 670,013 | 119,857 | 2733.8s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212034233_971fa1` | `profile:codex-astra-xhigh` (`gpt-6.2-astra xhigh`, post-fix `7a53ceb`) | `sdlc-deep` v3 (`shared-fork`) | **93.5** | **88.7** | 95.4 | 96.5 | 8/8 | 2 | 30 | 19,544,118* | 1,322,057 | 172,397 | 5233.3s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211183501_977189` | `profile:agy-neon-only` (`neon-high/low`) | `sdlc-free` (`per-work-reuse`) | **92.7** | **88.7** | 92.8 | 96.7 | 8/8 | 0 | 14 | 1,317,416* | 1,058,077** | 259,339 | 2613.9s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211183501_977189` | `profile:agy-neon-only` (`neon-high/low`) | `sdlc-deep` v3 (`per-work-reuse`) | **92.3** | **88.4** | 92.3 | 96.3 | 8/8 | 0 | 28 | 1,926,600* | 1,639,436** | 287,164 | 2063.2s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211104138_23c768` | `profile:agy-hydrogen-only` (`hydrogen-high/low`) | `sdlc-free` (`per-work-reuse`) | **91.8** | **89.4** | 90.6 | 95.4 | 8/8 | 0 | 13 | 1,429,647* | 1,176,388** | 253,259 | 2410.7s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212002100_36b191` | `profile:codex-astra-63-high` (`gpt-6.3-astra high`) | `sdlc-deep` v3 (`shared-fork`) | **91.5** | **87.5** | 92.2 | 94.9 | 8/8 | 0 | 26 | n/a***** | n/a***** | n/a***** | 5817.0s***** |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212034233_971fa1` | `profile:codex-sol-only` (`sol-xhigh/low`, post-fix `7a53ceb`) | `sdlc-free` (`shared-fork`) | **90.8** | **87.3** | 92.2 | 93.0 | 8/8 | 2 | 15 | 23,647,031* | 1,177,722 | 194,109 | 6591.2s***** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211104138_23c768` | `profile:agy-neon-hydrogen` (`neon-high` + `hydrogen-low/high`) | `sdlc-deep` v3 (`per-work-reuse`) | **90.6** | **86.9** | 90.3 | 94.5 | 8/8 | 1 | 28 | 2,115,247* | 1,797,742** | 317,505 | 2069.8s**** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211104138_23c768` | `profile:agy-hydrogen-only` (`hydrogen-high/low`) | `sdlc-deep` v3 (`per-work-reuse`) | **89.5** | **86.9** | 88.4 | 93.1 | 8/8 | 2 | 42 | n/a**** | n/a**** | n/a**** | 3776.3s**** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-sol-luna` (`sol-xhigh/low` + `luna-high`) | `sdlc-free` (`shared-fork`) | **88.3** | **88.4** | 87.6 | 88.8 | 8/8 | 0 | 22 | 30,773,713* | 1,717,554 | 285,087 | 3551.8s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-luna-only` (`luna-high/low`) | `sdlc-free` (`shared-fork`) | **88.1** | **88.4** | 90.1 | 85.8 | 8/8 | 0 | 16 | 7,807,898* | 649,769 | 97,009 | 1464.6s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211104138_23c768` | `profile:agy-neon-hydrogen` (`neon-high` + `hydrogen-low/high`) | `sdlc-free` (`per-work-reuse`) | **86.4** | **82.2** | 88.1 | 88.9 | 6/8 | 1 | 11 | n/a**** | n/a**** | n/a**** | 4217.9s**** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-luna-only` (`luna-high/low`) | `sdlc-deep` v3 (`shared-fork`) | **85.9** | **86.7** | 85.8 | 85.1 | 8/8 | 2 | 20 | 23,930,171* | 1,531,246 | 176,333 | 2425.5s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212034233_971fa1` | `profile:codex-sol-only` (`sol-xhigh/low`, post-fix `7a53ceb`) | `sdlc-deep` v3 (`shared-fork`) | **72.7** | **64.8** | 80.9 | 72.4 | 0/0 | 3 | 18 | n/a***** | n/a***** | n/a***** | 6722.2s***** |

#### Архивные прогоны до фикса промптов (`7a53ceb`) и первичный таймаут-прогон

| Дата | Eval ID | Конфигурация | Flow | Консенсус | Claude | Codex | Agy | Checks | Причина/статус |
|---|---|---|---|---:|---:|---:|---:|:---:|---|
| 2026-12-11 | `eval_workspace-invitations-v3_20261211183501_977189` | `profile:codex-sol-only` (pre-fix) | `sdlc-free` | **86.5** | 82.7 | 89.1 | 87.6 | 0/0 | `failed`: `plan` `max_visits` (4 > 3) на внескоуповом Vite-прокси диагностик-фиксе |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211183501_977189` | `profile:codex-sol-only` (pre-fix) | `sdlc-deep` | **70.6** | 67.9 | 79.1 | 64.9 | 0/0 | `failed`: `verify_cmd` с `test -n "$DD_TASKS_TEST_ADMIN_URL"` (`max_repairs` 3) |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212002100_36b191` | `profile:codex-astra-63-high` (initial) | `sdlc-free` | **67.9** | 60.6 | 72.0 | 71.0 | 0/0 | `failed`: `exit 124` (CPU load 121) + `pickup_timeout_exceeded` при `concurrency=1` |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211203703_73325d` | `profile:codex-astra-xhigh` (pre-fix) | `sdlc-deep` | **62.1** | 59.2 | 67.0 | 60.1 | 0/0 | `failed`: `verify_cmd` с `test -n "$DD_TASKS_TEST_ADMIN_URL"` (`max_repairs` 3) |

_Сравнение судей на 20 прогонах L4 (60 вердиктов):_
- **`claude`** (нейтральный эталон): среднее **82.82** (`std=10.20`), разрыв PASS–FAIL **18.94**, **20/20** согласие по essential gate, 0 self-bias.
- **`codex:gpt-6.2-sol xhigh`**: среднее **88.05** (`std=7.62`), нашло больше всего дефектов (`113`, включая редкий NUL-byte 500), но мягче оценивает провалы (разрыв PASS–FAIL **12.40**) и имеет **+2.71 п.** pro-GPT self-bias (`+6.04` vs Claude на Codex vs `+3.33` на Agy).
- **`agy:gemini-4-neon-xhigh`** (`--json-schema` + шкала `0.0–10.0`): среднее **87.70** (`std=11.14`), самый высокий разрыв PASS–FAIL (**19.36**) и **20/20** essential согласие с Claude, но выраженный **+3.13 п.** pro-Gemini self-bias (`+7.07` vs Claude на Agy vs `+3.94` на Codex).
_(`*****` Доведены последовательным `resume-cell.mjs` после транзиентных `exit 124` таймаутов под пиковой нагрузкой хоста; фикс промптов `dd-memorybank@7a53ceb` убрал ошибку `verify_cmd` у `codex-astra-xhigh@deep` и петлю `plan-review` у `codex-sol-only@free`.)_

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
- _`****` На `L4` три ячейки Agy доведены последовательным `retryFailedRun` после таймаутов `exit 124`: `agy-neon-hydrogen@sdlc-deep` (5s `preflightAuth` в `0021`/`0023`; все `28/28` ходов с usage), `agy-hydrogen-only@sdlc-deep` (wall timeout в `0038-web-routing-workspace`; на `42/43` измеренных ходах `3,182,240` total: `2,805,054**` uncached in, `23,546,889` cached, `377,186` out) и `agy-neon-hydrogen@sdlc-free` (idle timeout в `0011-e2e-and-memory-bank`; на `11/12` измеренных ходах `1,766,319` total: `1,494,536**` uncached in, `18,887,533` cached, `271,783` out). Все 4 ячейки Codex выполнены с первой попытки._
