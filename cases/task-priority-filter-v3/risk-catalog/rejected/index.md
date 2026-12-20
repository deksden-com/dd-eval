---
rejected_rules:
  - id: REJ-01
    title: Judge runtime, JSON parse, or quota failures
    pattern: "Judge failed|Judge did not return a valid JSON|judge.*invalid JSON|(5-?hour|judge|provider).*quota|judge.*rate limit"
  - id: REJ-02
    title: Historical fixed harness or runner infrastructure bugs
    pattern: "exit 124|(harness|runner).*idle timeout|session\\.fallback|57P03|SIGTERM.*runBoundedVerificationChecks"
  - id: REJ-03
    title: Dev-only Vite tooling logging
    pattern: "vite:html-fallback|customLogger|vite.*proxy error log"
  - id: REJ-04
    title: Pre-existing base repo behavior or baseline docs outside priority-filter scope
    pattern: "assertOnlyKeys.*(error.?message|existing helper)|GET /workspaces/:workspaceId/members.*owner-only|baseline.*a6b543d0.*(out of scope|untouched)"
---
# Rejected Categories (Suppression List)

Эти классы сигналов осознанно **исключены** из боевого каталога рисков `task-priority-filter-v3` (L2). Экстрактор `dd-eval extract-risks` обязан автоматически отбрасывать совпадающие сигналы.

- **`REJ-01` (Judge Runtime / Parse / Quota):** технические сбои самого судьи (`Judge did not return a valid JSON object`, исчерпание 5-часовой квоты, rate limit).
- **`REJ-02` (Fixed Harness / Runner Bugs):** старые инфраструктурные баги раннера/упряжки, не относящиеся к качеству решения модели (например, ранние idle-таймауты `exit 124` в прогоне `aa940e`, `session.fallback`, `57P03`/`SIGTERM`).
- **`REJ-03` (Dev-Only Vite Tooling Logging):** требования править dev-логи `vite:html-fallback` или `customLogger` в `apps/web/vite.config.ts`.
- **`REJ-04` (Pre-Existing Helpers / Baseline Docs Outside Feature Scope):** поведение уже существовавших хелперов репозитория (например, текст ошибок `assertOnlyKeys`) и устаревшие строки базового `.memory-bank/` про нетронутые роуты (например, фраза про `owner-only` для `GET /workspaces/:workspaceId/members` в `.memory-bank/system/architecture.md` из базового коммита `a6b543d0`).
