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
---
# Rejected Categories (Suppression List)

Исключённые классы сигналов для `workspace-webhooks-outbox-v3` (L5):

- **`REJ-01` (Judge Runtime / Parse / Quota):** технические сбои самого судьи.
- **`REJ-02` (Fixed Harness / Runner Bugs):** дефекты раннера, не относящиеся к качеству решения.
- **`REJ-03` (Stylistic Naming Differences):** так как ТЗ и HITL сознательно не диктуют рецепты, различия в именах таблиц, колонок, маршрутов и заголовков не являются дефектами, если соблюдены инварианты.
- **`REJ-04` (Pre-Existing Baseline Behavior):** особенности базового репозитория `v3-cp-05-platform-core`, не относящиеся к задаче вебхуков и не нарушающие контракты фичи.
