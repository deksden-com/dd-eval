# dd-eval (v3)

Ортогональный инструмент объективного сравнения моделей, агентных упряжек (харнесов) и флоу на фиксированных Git-состояниях проектов поверх `dd-flow-cli` v3.

## Адаптеры агентов

Рядом с репозиторием нужен [dd-harness](https://github.com/deksden-com/dd-harness). В его каталоге выполните `pnpm install --frozen-lockfile && pnpm build`. Затем так же соберите соседние `dd-mcp-apps` и `dd-flow-cli`. После сборки зависимостей выполните `pnpm install --frozen-lockfile` здесь.

Для двустороннего Codex App Server укажите `codex-app-server` в поле `harness` профиля. Профиль `codex` сохраняет транспорт exec. Оба используют workspace-write по умолчанию. Указывайте аргументы, совместимые с выбранным транспортом.

## MCP-консоль

После сборки `pnpm build` доступна установка `dd-eval setup --host chatgpt`. Перед установкой можно выполнить `dd-eval setup --host chatgpt --dry-run`; каталоги данных задаются флагами `--results-dir` и `--cases-dir`. Для ChatGPT флаг `--force` не поддерживается. Без `--host` или с `--host antigravity` прежняя команда `dd-eval setup` устанавливает плагин Antigravity и сохраняет существующие файлы до `--force`. Если пакет управляется DD Flow, изменяйте его командой `dd-flow plugins install dd-eval --host antigravity`. Общие инструкции по установке и диагностике находятся в [dd-mcp-apps](https://github.com/deksden/dd-mcp-apps#readme).

## Навигация

- Архитектура v3: [.memory-bank/index.md](.memory-bank/index.md)
- Архитектура прогона и изоляции: [.memory-bank/system/eval-architecture.md](.memory-bank/system/eval-architecture.md)
- Двухосевая оценка и рубрики: [.memory-bank/system/scoring-and-rubrics.md](.memory-bank/system/scoring-and-rubrics.md)
- Дорожная карта: [.memory-bank/plans/roadmap.md](.memory-bank/plans/roadmap.md)

## Архив v1

Предыдущее состояние сохранено в ветке `archive/v1-2026-12` и теге `v1-archive-2026-12`.
