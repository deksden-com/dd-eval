---
rejected_rules:
  - id: REJ-01
    title: Judge runtime, JSON parse, or quota failures
    pattern: "Judge failed|invalid JSON|quota|rate limit"
  - id: REJ-02
    title: Historical fixed harness or runner infrastructure bugs
    pattern: "exit 124|idle timeout|session.fallback|57P03|SIGTERM.*runBoundedVerificationChecks"
  - id: REJ-03
    title: Dev-only Vite tooling logging
    pattern: "vite:html-fallback|customLogger|vite.*proxy error log|percent-encoded.*vite"
  - id: REJ-04
    title: Pre-existing base repo behavior or baseline docs outside invitation scope
    pattern: "assertOnlyKeys|GET /workspaces/:workspaceId/members.*owner-only|a6b543d0"
---
# Rejected Categories (Suppression List)

Эти классы сигналов были проанализированы в 71 отчёте и 62 `plan-review` этапах и осознанно **исключены** из боевого каталога рисков. Экстрактор `dd-eval extract-risks` обязан автоматически отбрасывать совпадающие сигналы.

- **`REJ-01` (Judge Runtime / Parse / Quota):** технические сбои самого судьи (`Judge did not return a valid JSON object`, исчерпание 5-часовой квоты).
- **`REJ-02` (Fixed Harness / Runner Bugs):** старые дефекты раннера, оценщика или тестовой обвязки, не относящиеся к качеству решения модели (ложные idle-таймауты `exit 124`, прежний `session.fallback`, `57P03`/`SIGTERM` в одноразовых docker-скриптах при наличии рабочего `with-test-db.ts`).
- **`REJ-03` (Dev-Only Vite Tooling Logging):** требования редактировать внутренние dev-логи `vite:html-fallback` или `customLogger` в Vite dev-прокси (`apps/web/vite.config.ts`). Это dev-тулинг, не требуемый продовой задачей.
- **`REJ-04` (Pre-Existing Helpers / Baseline Docs Outside Feature Scope):** поведение уже существовавших хелперов репозитория (например, текст ошибки `assertOnlyKeys`) и устаревшие строки базового `.memory-bank/` про нетронутые роуты (например, фраза про `owner-only` для `GET /workspaces/:workspaceId/members` в `routes/workspaces.ts` из базового коммита `a6b543d0`), если они не ломают контракты фичи приглашений (в отличие от NUL/суррогатов в email или `500` от БД — это `SEC-04`).
