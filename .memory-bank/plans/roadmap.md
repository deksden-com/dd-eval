---
summary: "Активная дорожная карта реализации dd-eval v3."
kind: plan
status: active
---

# Дорожная карта `dd-eval` v3

## Этап 1. Архитектура v3 (выполнен)
- Зафиксированы ортогональный контракт с `dd-flow-cli`, формат `EvalCase` и 2-осевая система критериев оценки.

## Этап 2. Компактный матричный раннер (`dd-eval` CLI) (выполнен)
- Инициализирован Node/TypeScript проект (`@deksden-com/dd-eval` поверх `@deksden-com/dd-flow-cli` + `yaml`).
- Реализован загрузчик `EvalCase`, изоляция чекаута по `baseRef`, матричный запуск поверх `FlowEngine` и сбор метрик Оси 1 (`FlowMetrics`).

## Этап 3. Проверки продукта, структурированный Judge и отчёты (выполнен)
- Реализован запуск `checks[]`, read-only LLM Judge по `scopes.<stage>.golden` + `worker_contexts`, `rejudge` без перезапуска флоу, Grand Judge и генератор сравнительных отчётов (`report.md` + `report.json`).

## Этап 4. Первые эталонные кейсы на `dd-tasks` (выполнен)
- Перенесён эталонный кейс `cases/task-priority/` на `dd-tasks` с `hitl-answers.yaml` и поэтапным `assessment.yaml`, выполнен живой матричный прогон на упряжках Волны 1.

## Этап 5. Конкурентное судейство и безопасная запись разделяемых ресурсов (запланирован)
- Межпроцессный лок с TTL-лизом (`withFileLock`) для `recordBenchmarkEntries` (`benchmarks.jsonl`) и разделяемых архивов; изоляция `--out` без мутации входных артефактов; мульти-судейский фан-аут (`--judges`) и пакетное конкурентное судейство внутри одного типа судьи (`--concurrency`). Подробнее: [План доработки](concurrent-judging-and-shared-writes.md).
