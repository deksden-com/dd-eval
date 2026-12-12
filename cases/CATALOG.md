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
| 2026-12-12 | `eval_workspace-invitations-v3_20261212034233_971fa1` | `profile:codex-astra-xhigh` (`gpt-6.2-astra xhigh`) | `sdlc-deep` v3 (`shared-fork`) | **93.5** | **88.7** | 95.4 | 96.5 | 8/8 | 2 | 30 | 19,544,118* | 1,322,057 | 172,397 | 5233.3s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212130823_a8c0b9` | `profile:codex-astra-63-high` (`gpt-6.3-astra high`, `dc8f84d`) | `sdlc-deep` v3 (`shared-fork`) | **93.3** | **88.3** | 93.9 | 97.8 | 8/8 | 1 | 30 | 23,544,997* | 1,434,299 | 159,722 | 3242.0s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212213307_2c41d8` | `profile:codex-sol-only` (`sol-xhigh/low`, `4354fe0`/`fce7b14`) | `sdlc-deep` v3 (`shared-fork`) | **92.9** | **88.8** | 93.6 | 96.4 | 8/8 | 0 | 23 | 20,811,065* | 1,427,266 | 197,751 | 4286.5s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211183501_977189` | `profile:agy-neon-only` (`neon-high/low`) | `sdlc-free` (`per-work-reuse`) | **92.7** | **88.7** | 92.8 | 96.7 | 8/8 | 0 | 14 | 1,317,416* | 1,058,077** | 259,339 | 2613.9s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211183501_977189` | `profile:agy-neon-only` (`neon-high/low`) | `sdlc-deep` v3 (`per-work-reuse`) | **92.3** | **88.4** | 92.3 | 96.3 | 8/8 | 0 | 28 | 1,926,600* | 1,639,436** | 287,164 | 2063.2s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211104138_23c768` | `profile:agy-hydrogen-only` (`hydrogen-high/low`) | `sdlc-free` (`per-work-reuse`) | **91.8** | **89.4** | 90.6 | 95.4 | 8/8 | 0 | 13 | 1,429,647* | 1,176,388** | 253,259 | 2410.7s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212113429_bf8eca` | `profile:agy-neon-hydrogen` (`neon-high` + `hydrogen-low/high`, `dc8f84d`) | `sdlc-free` (`per-work-reuse`) | **91.5** | **88.3** | 90.5 | 95.6 | 8/8 | 0 | 13 | 1,784,761* | 1,500,076** | 284,685 | 4039.5s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212034233_971fa1` | `profile:codex-sol-only` (`sol-xhigh/low`) | `sdlc-free` (`shared-fork`) | **90.8** | **87.3** | 92.2 | 93.0 | 8/8 | 2 | 15 | 23,647,031* | 1,177,722 | 194,109 | 6591.2s***** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211104138_23c768` | `profile:agy-neon-hydrogen` (`neon-high` + `hydrogen-low/high`) | `sdlc-deep` v3 (`per-work-reuse`) | **90.6** | **86.9** | 90.3 | 94.5 | 8/8 | 1 | 28 | 2,115,247* | 1,797,742** | 317,505 | 2069.8s**** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-sol-luna` (`sol-xhigh/low` + `luna-high`) | `sdlc-free` (`shared-fork`) | **88.3** | **88.4** | 87.6 | 88.8 | 8/8 | 0 | 22 | 30,773,713* | 1,717,554 | 285,087 | 3551.8s |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-luna-only` (`luna-high/low`) | `sdlc-free` (`shared-fork`) | **88.1** | **88.4** | 90.1 | 85.8 | 8/8 | 0 | 16 | 7,807,898* | 649,769 | 97,009 | 1464.6s |
| 2026-12-12 | `eval_workspace-invitations-v3_20261212113429_bf8eca` | `profile:agy-hydrogen-only` (`hydrogen-high/low`, `dc8f84d`) | `sdlc-deep` v3 (`per-work-reuse`) | **88.1** | **87.5** | 85.3 | 91.5 | 8/8 | 0 | 28 | n/a***** | 1,991,485† | 290,387† | 2896.1s***** |
| 2026-12-11 | `eval_workspace-invitations-v3_20261211133501_b90f1f` | `profile:codex-luna-only` (`luna-high/low`) | `sdlc-deep` v3 (`shared-fork`) | **85.9** | **86.7** | 85.8 | 85.1 | 8/8 | 2 | 20 | 23,930,171* | 1,531,246 | 176,333 | 2425.5s |

_Примечания к чистой L4-матрице (`16/16` PASS `8/8`):_
- _Прогоны с пометкой `dc8f84d` выполнены после обновления тестовой стратегии и баланса таймаутов в `dd-memorybank@dc8f84d` (`sdlc-deep` только; `sdlc-free` не изменялся). Перепрогон `profile:codex-sol-only@sdlc-deep` (Wave 8, `4354fe0`/`fce7b14`) выполнен после внедрения адаптивных таймаутов, продления по живости дочерних процессов и жёсткого ограничения объёма `plan.json`-задач (предыдущий прогон Wave 7b `a8c0b9` упал по `exit 124` и перенесён в историческую стресс-выборку). Подтверждённые ранние технические прогоны (`pre-fix` `verify_cmd` до `7a53ceb` и волна `6a` при пиковой нагрузке CPU 121) также исключены из таблицы сравнения моделей и перенесены в архив._
- _Значения с `†` — точный замер по завершённым ходам в `coordinator.sqlite` (`27/29` ходов у `agy-hydrogen-only@deep`), где прерванные по `exit 124` попытки обнуляют строгий агрегат `tokensTotal` в `report.json`._

_Сравнение судей на чистых 16 канонических ячейках (48 вердиктов; в скобках стресс-выборка `23` с 7 историческими FAIL-кейсами):_
- **`claude`** (нейтральный эталон): среднее **88.60** (`std=1.32`; на `23`: **82.40**, разрыв PASS–FAIL **20.37**), `40` (`76`) дефектов, **16/16** (**23/23** с Agy) согласие по essential gate, 0 self-bias.
- **`codex:gpt-6.2-sol xhigh`**: среднее **91.72** (`std=3.29`; на `23`: **87.59**, разрыв PASS–FAIL **13.56**), глубже всех ищет дефекты (`94` / `131`, в т.ч. NUL-байт 500 и race-регрессии), `+1.63` (`+3.67`) self-bias к Codex относительно Claude и `22/23` по essential (1 ложный `PASS` на раннем `6/8`-прогоне).
- **`agy:gemini-4-neon-xhigh`** (`--json-schema` + шкала `0.0–10.0`): среднее **93.90** (`std=3.91`; на `23`: **87.50**, разрыв PASS–FAIL **21.04**), `31` (`58`) дефектов, **16/16** (**23/23**) essential согласие с Claude, но выраженный **+2.40** (на `23`: **+2.43**) pro-Gemini self-bias (`+6.80` vs Claude на Agy против `+4.40` на Codex).
_(`*****` Доведены последовательным `resume-cell.mjs` после транзиентных `exit 124` таймаутов харнесса.)_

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
- _`****` `agy-neon-hydrogen@sdlc-deep` доведён после 5s `preflightAuth`-таймаута в `0021`/`0023` (`28/28` ходов с полным usage)._
