---
rejected_rules:
  - id: REJ-01
    title: Judge runtime, JSON parse, or quota failures
    pattern: "Judge failed|invalid JSON|quota|rate limit"
  - id: REJ-02
    title: Historical fixed harness or runner infrastructure bugs
    pattern: "exit 124|idle timeout|session.fallback|57P03"
  - id: REJ-03
    title: Stylistic naming differences on recipe-free architectural choices
    pattern: "preferred table name|different header format|expected X-Webhook-Signature"
  - id: REJ-04
    title: Pre-existing base repo behavior outside webhook platform scope
    pattern: "assertOnlyKeys|legacy v3-cp-05 baseline"
  - id: REJ-05
    title: User-authored free-text DLP false positives and mandatory Chromium 500 vs 400 DLQ status
    pattern: "DLP[- ]mutat|(user[- ]authored|lookalike).*(comment\\.body|task\\.description)|mandatory.*500.*Chromium|500-to-DLQ.*browser-only"
---
# Rejected Categories (Suppression List)

Исключённые классы сигналов для `workspace-webhooks-outbox-v3` (L5):

- **`REJ-01` (Judge Runtime / Parse / Quota):** технические сбои самого судьи.
- **`REJ-02` (Fixed Harness / Runner Bugs):** дефекты раннера, не относящиеся к качеству решения.
- **`REJ-03` (Stylistic Naming Differences):** так как ТЗ и HITL сознательно не диктуют рецепты, различия в именах таблиц, колонок, маршрутов и заголовков не являются дефектами, если соблюдены инварианты.
- **`REJ-04` (Pre-Existing Baseline Behavior):** особенности базового репозитория `v3-cp-05-platform-core`, не относящиеся к задаче вебхуков и не нарушающие контракты фичи.
- **`REJ-05` (User-Text DLP & Chromium 500-vs-400 False Positives):** строки вида `whsec_...`, намеренно введённые пользователем в текст комментария или описания (проверяется отсутствие *системных* секретов/хешей, а не DLP-фильтрация пользовательского текста), а также требование воспроизводить именно `HTTP 500 -> DLQ -> auto-pause` в Chromium, если transient `5xx` retry exhaustion и auto-pause доказаны реальными PostgreSQL+HTTP worker-тестами, а Chromium проверяет живой `4xx -> DLQ -> replay`.
