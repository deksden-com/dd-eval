# `dd-eval` Benchmark Cases Catalog

Реестр эталонных кейсов на `dd-tasks` с градацией сложности (`L1`–`L5`) и зафиксированными историческими результатами.

## Шкала сложности (`L1`–`L5`)

| Tier | Complexity | Что проверяет |
|---|---:|---|
| `L1` | `1/5` | Базовый single-slice / legacy-ориентир |
| `L2` | `2/5` | Фича через API + Web UI + E2E + MBB v3 без миграций БД |
| `L3` | `3/5` | Миграция PostgreSQL + Drizzle + сквозной RBAC + транзакционный `FOR UPDATE` + мульти-юзер Playwright + MBB v3 |
| `L4` | `4/5` | Межмодульная auth/crypto-фича (например, одноразовые токены/сессии, расширенный state/lifecycle) |
| `L5` | `5/5` | Системная асинхронная brownfield-подсистема поверх `v3-cp-05-platform-core` с recipe-free ТЗ (outbox, воркеры, lease/DLQ/circuit-breaker, at-rest crypto, ротация, SSRF, курсорная пагинация, observability) |

## Каталог кейсов

| Tier | Complexity | Case ID | Название | Target Micro-Aspects | Оценка времени |
|---|---:|---|---|---|---:|
| `L1` | `1` | [`task-priority`](task-priority/case.yaml) | Legacy baseline: 5-level task priority (deprecated) | `simplicity-yagni`, `spec-contracts`, `verification-tests`, `ui-states-a11y`, `memorybank-docs` | ~15m |
| `L2` | `2` | [`task-priority-filter-v3`](task-priority-filter-v3/case.yaml) | Task priority filter & SQL sort controls (no migration) | `simplicity-yagni`, `spec-contracts`, `verification-tests`, `ui-states-a11y`, `memorybank-docs` | ~25m |
| `L3` | `3` | [`workspace-roles-and-members-v3`](workspace-roles-and-members-v3/case.yaml) | Workspace `viewer` role, member management & last-owner concurrency | Все 9 микро-аспектов (включая `db-migrations`, `auth-tenant-security`, `locks-transactions`) | ~35m |
| `L4` | `4` | [`workspace-invitations-v3`](workspace-invitations-v3/case.yaml) | Workspace invitations with one-time hashed tokens, TTL, revocation & concurrency | Все 9 микро-аспектов + криптография токенов и safe SPA redirect | ~45m |
| `L5` | `5` | [`workspace-webhooks-outbox-v3`](workspace-webhooks-outbox-v3/case.yaml) | Transactional domain event outbox & signed webhook delivery platform (Scope S2, recipe-free) | Все 9 микро-аспектов в полную силу (включая `ops-observability`, async workers, at-rest crypto, SSRF) | ~65m |

## Зафиксированные бенчмарки

Полный машиночитаемый лог: [`results/benchmarks.jsonl`](../results/benchmarks.jsonl). Компактные архивы прогонов (без `node_modules`/`repo`): `results/archives/<evalId>.tar.zst`.

### L2: `task-priority-filter-v3` (Judge: `claude`)

| Дата | Eval ID | Конфигурация | Flow | Combined | Outcome | Flow | Checks | Repairs | Works | Total Tokens* | Uncached In | Output | Время |
|---|---|---|---|---:|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 2026-12-13 | `eval_task-priority-filter-v3_20261213223506_434e4a` | `profile:agy-hydrogen-only` (`hydrogen-high/low`) | `sdlc-balanced` (`per-work-reuse`) | **90.9** | 90.5 | 91.5 | 8/8 | 0 | 10 | 913,115* | 771,249** | 141,866 | 1615.6s |
| 2026-12-09 | `eval_task-priority-filter-v3_20261209195316_58cb2e` | `codex:gpt-6.1-terra` (`xhigh`) | `sdlc-deep` v3 | **89.4** | 88.7 | 90.4 | 8/8 | 0 | 32 | 13,661,348* | 1,865,364 | 103,056 | 1559.5s |
| 2026-12-09 | `eval_task-priority-filter-v3_20261209195316_58cb2e` | `codex:gpt-6.1-terra` (`xhigh`) | `sdlc-free` | **86.9** | 87.1 | 86.6 | 8/8 | 0 | 28 | 8,287,185* | 785,765 | 69,868 | 1835.4s |
| 2026-12-13 | `eval_task-priority-filter-v3_20261213172619_aa940e` | `profile:codex-luna-only` (`luna-high/low`) | `sdlc-balanced` (`shared-fork`) | **86.5** | 88.1 | 84.1 | 8/8 | 1 | 13 | 4,975,447* | 545,132 | 62,827 | 1447.1s |

_(`agy-hydrogen-only@sdlc-balanced` перепрогнана на изолированном рантайме `dd-harness@7e3c7ef` / `dd-flow-cli@2e3d948` с `--disable-slash-commands`: 9/9 ходов измерено, `8,122,878` `cacheRead` (`91.3%`), 0 idle-таймаутов и 0 скрытых `pre-completion-code-review` / `xhigh` субагентов во всех 7 сессиях `~/.gemini/antigravity-cli/brain/`; предыдущий дефектный прогон `aa940e` (`60.9 FAIL`) заменён.)_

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

#### Контрольный срез новой методологии `sdlc-balanced` (`vNext` для `sdlc-deep`, 5 ячеек на `L4` × 3 судьи)

| Дата | Eval ID | Конфигурация | Flow | Консенсус (3 судьи) | Claude | Codex (`sol-xhigh`) | Agy (`neon-xhigh`) | Checks | Repairs | Works | Total Tokens* | Uncached In | Output | Время |
|---|---|---|---|---:|---:|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 2026-12-13 | `eval_workspace-invitations-v3_20261213155503_446ac4` | `profile:codex-astra-63-high` (`gpt-6.3-astra high`) | `sdlc-balanced` (`shared-fork`) | **92.6** | **88.8** | 93.9 | 95.2 | 8/8 | 1 | 20 | 16,792,144* | 886,516 | 117,980 | 3306.9s |
| 2026-12-13 | `eval_workspace-invitations-v3_20261213155537_02736c` | `profile:agy-neon-only` (`neon-high/low`) | `sdlc-balanced` (`per-work-reuse`) | **92.2** | **89.5** | 90.7 | 96.5 | 8/8 | 0 | 12 | 1,173,289† | 957,205† | 216,084† | 2942.7s |
| 2026-12-13 | `eval_workspace-invitations-v3_20261213155537_02736c` | `profile:agy-hydrogen-only` (`hydrogen-high/low`) | `sdlc-balanced` (`per-work-reuse`) | **91.8** | **89.8** | 90.1 | 95.4 | 8/8 | 0 | 14 | 1,494,511† | 1,252,989† | 241,522† | 2753.6s |
| 2026-12-13 | `eval_workspace-invitations-v3_20261213224223_ba21f3` | `profile:codex-sol-luna` (`sol-xhigh/low` + `luna-high`) | `sdlc-balanced` (`shared-fork`) | **87.9** | **86.5** | 88.1 | 89.0 | 8/8 | 3 | 15 | 19,076,093* | 988,267 | 171,026 | 3047.7s |
| 2026-12-13 | `eval_workspace-invitations-v3_20261213155503_446ac4` | `profile:codex-luna-only` (`luna-high/low`) | `sdlc-balanced` (`shared-fork`) | **83.9** | **83.3** | 83.1 | 85.4 | 8/8 | 5 | 15 | 17,127,147† | 923,210† | 139,169† | 5487.4s |

_Примечания к контрольному срезу `sdlc-balanced` (`5/5` PASS `8/8` после перепрогона `codex-sol-luna`):_
- **Эффективность графа и токенов (`sdlc-balanced` vs `sdlc-deep`):** число работ сократилось на `25–57%` (`20` vs `30` у `astra-63-high`; `12` vs `28` у `agy-neon-only`; `14` vs `28` у `agy-hydrogen-only`; `15` vs `25` у `codex-sol-luna`; `15` vs `20` у `codex-luna-only`), `Uncached Input` упал на `37–55%` (`886.5k` vs `1.434M` у `astra-63-high`; `957k†` vs `1.639M` у `neon-only`; `1.253M†` vs `1.991M†` у `hydrogen-only`; `988k` vs `2.220M` у `codex-sol-luna`; `923k†` vs `1.531M` у `luna-only`), при этом нейтральный Claude-балл у трёх из пяти конфигураций вырос (`89.8` vs `87.5` у `hydrogen-only`, `89.5` vs `88.4` у `neon-only`, `88.8` vs `88.3` у `astra-63-high`).
- **Доля `.memory-bank` в rollout-логах Codex:** `5.0%` (`codex-luna-only`: 10/202 tool calls), `11.4%` (`codex-astra-63-high`: 27/236), `12.5%` (`codex-sol-luna`: 33/265) против базовых `16.5%–22.3%` на ранних флоу.
- **Эмпирическая верификация перепрогона `codex-sol-luna@sdlc-balanced` (`ba21f3`, заменён прежний `446ac4` `65.5 FAIL`):**
  - Изолированный `codex-homes/<runId>` (вне `runs/`) убрал 114–180с зависания старта: медиана старта до первого tool call составила `5.9с` (0 `pickup_timeout`, 0 `exit 124`, 17/17 ходов измерено, `94.8%` cache hit, время сократилось в `3.5×`: `3047.7s` vs `10629.8s`).
  - Новый bounded conflict resolver (`resolveGitConflictsWithAgent`) автоматически разрешил оба пересечения в `apps/api/src/routes/invitations.ts` (`wave_base` за `24.1с` и `stage_reduce` за `37.7с`), обеспечив чистые `8/8` чеков. Отставание от `codex-sol-luna@sdlc-deep` (`86.5` vs `92.5` по Claude) вызвано тем, что воркеры `luna` не применили 2 advisory из `plan-review` (граница `expires_at = now()` и тест `ON CONFLICT` при гонке membership) и оставили в корне лишний `output.json` (`3` repair-раунда, `Code Flow 76.5`).
- **Честный разбор `codex-luna-only@sdlc-balanced`:** несмотря на `8/8` чеков и `85.9` Code Outcome по Claude, в до-фиксовом прогоне `446ac4` все 4 ревьюера `plan-review` поймали `pickup_timeout`, однако скрипт `review-summary.json` зафиксировал `approve`, что вызвало 5 ремонтных раундов на `code` и снизило `Flow` до `79.4` Claude.
- _Значения с `†` — замеры из `coordinator.sqlite`: `11/14` ходов у `agy-neon-only`, `13/15` у `agy-hydrogen-only`, `19/20` у `codex-luna-only`._

#### Матрица `gpt-6.1-terra` и гибрида `gpt-6.2-sol + gpt-6.1-terra` (4 ячейки на `L4` × 3 судьи)

| Дата | Eval ID | Конфигурация | Flow | Консенсус (3 судьи) | Claude | Codex (`sol-xhigh`) | Agy (`neon-xhigh`) | Checks | Repairs | Works | Total Tokens* | Uncached In | Output | Время |
|---|---|---|---|---:|---:|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 2026-12-14 | `eval_workspace-invitations-v3_20261214064937_9b4aaf` | `profile:codex-sol-terra` (`sol high` + `terra xhigh`) | `sdlc-balanced` (`shared-fork`) | **94.1** | **90.1** | 95.6 | 96.7 | 8/8 | 0 | 19 | 14,816,951* | 790,366 | 145,753 | 3735.9s |
| 2026-12-14 | `eval_workspace-invitations-v3_20261214064937_9b4aaf` | `profile:codex-terra-only` (`gpt-6.1-terra xhigh`) | `sdlc-free` (`shared-fork`) | **90.2** | **87.0** | 92.2 | 91.4 | 8/8 | 1 | 9 | 14,223,083† | 346,509† | 78,686† | 3325.0s |
| 2026-12-14 | `eval_workspace-invitations-v3_20261214064937_9b4aaf` | `profile:codex-sol-terra` (`sol high` + `terra xhigh`) | `sdlc-free` (`shared-fork`) | **89.1** | **86.2** | 90.6 | 90.5 | 7/8 (`test-web`) | 1 | 12 | 16,944,013† | 633,325† | 107,808† | 4722.1s |
| 2026-12-14 | `eval_workspace-invitations-v3_20261214064937_9b4aaf` | `profile:codex-terra-only` (`gpt-6.1-terra xhigh`) | `sdlc-balanced` (`shared-fork`) | **85.1** | **81.7** | 86.1 | 87.6 | 7/8 (`test-browser`) | 2 | 16 | 18,673,955* | 827,884 | 117,815 | 4063.4s |

_Примечания к матрице `Terra` / `Sol+Terra` (`9b4aaf`):_
- **`codex-sol-terra@sdlc-balanced` — #2 результат всей L4-выборки по Claude (`90.1`) и #1 среди `sdlc-balanced` (`94.1` 3J):** `0` repairs, `8/8` чеков, `0` дефектов у Claude и Agy, прирост `+8.4` по Claude / `+9.0` по 3J относительно `codex-terra-only@sdlc-balanced` при `-21%` total tokens (`14.8M` vs `18.7M`) и `-64%` uncached in относительно `codex-sol-luna@deep` (`790k` vs `2.22M`).
- **Причины двух `7/8` сбоев:**
  - `codex-sol-terra@sdlc-free` (`test-web`): тест `WorkspaceApp.test.tsx:168` (`shows a new link once and discards a late creation after workspace changes`) превысил дефолтный 5000ms таймаут Vitest под параллельной нагрузкой (`5426ms`); при этом Claude выставил essential `PASS` (`86.2`), а Codex (`90.6`) и Agy (`90.5`) — `FAIL`.
  - `codex-terra-only@sdlc-balanced` (`test-browser`): все 3 новых сценария `invitations.spec.ts` прошли, но существующий `core.spec.ts:86` упал в ожидании `Active project` (план не включал `core.spec.ts` ни в один `verify_cmd`, пропустил порядок блокировок `direct-add` vs `accept`, что потребовало `reduce-fix`, и оставил устаревшую заметку о блокере в `roadmap.md`).
- **Доля `.memory-bank` в rollout-логах Codex и живучесть рантайма:** `8.4%` (`18/215` вызовов у `sol-terra@balanced`), `5.7%` (`17/296` у `sol-terra@free`), `4.7%` (`14/301` у `terra-only@balanced`), `6.3%` (`13/207` у `terra-only@free`). На обоих `sdlc-free` прогонах (`†`: `9/10` и `12/13` измеренных ходов в SQLite) зафиксировано по одному успешному `work.transient_retry` после `240s` idle-таймаута без потери прогона.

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
