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
    title: Unrelated baseline helpers and multi-node rolling-deploy cutover runbooks
    pattern: "assertOnlyKeys.*(error.?message|existing helper)|parseEmail.*surrogate|rolling.?deploy|blue.?green|mixed.?version.*cutover"
---
# Rejected Categories (Suppression List)

Эти классы сигналов осознанно **исключены** из боевого каталога рисков `workspace-roles-and-members-v3` (L3). Экстрактор `dd-eval extract-risks` обязан автоматически отбрасывать совпадающие сигналы.

- **`REJ-01` (Judge Runtime / Parse / Quota):** технические сбои самого судьи (`Judge did not return a valid JSON object`, исчерпание 5-часовой квоты, rate limit).
- **`REJ-02` (Fixed Harness / Runner Bugs):** исторические баги раннера/упряжки, не относящиеся к качеству решения модели (ложные idle-таймауты `exit 124`, `session.fallback`, `57P03`/`SIGTERM`).
- **`REJ-03` (Dev-Only Vite Tooling Logging):** требования править dev-логи `vite:html-fallback` или `customLogger` в `apps/web/vite.config.ts`.
- **`REJ-04` (Unrelated Baseline Helpers & Multi-Node Rolling-Deploy Cutover):** поведение нетронутых базовых хелперов (`assertOnlyKeys`, `parseEmail`) и требования писать multi-node rolling-deploy / blue-green / mixed-version drain runbooks для одноузлового `dd-tasks` (встречалось как ложный `high` в `a41afc` `sol-luna` `plan-review`). _Примечание: в отличие от L2/L4, в L3 строка `GET /workspaces/:workspaceId/members` в `.memory-bank/system/architecture.md` **входит в скоуп фичи** и проверяется через `PLAN-04`._
