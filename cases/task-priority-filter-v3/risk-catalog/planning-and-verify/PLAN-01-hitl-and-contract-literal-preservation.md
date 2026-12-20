---
id: PLAN-01
domain: planning-and-verify
severity: material
stages:
  - specify
  - plan
title: HITL Clarification, Contract Literal Preservation & covers_ac Accuracy
mined_from:
  - RISK-SPECIFY-002
  - aa940e luna plan defect
---
# `PLAN-01`: HITL Clarification, Contract Literal Preservation & `covers_ac` Accuracy

## Failure Mode

1. Skipping `status: "need_human"` in `specify` and silently guessing query parameter names, validation status codes, sort directions, or UI labels.
2. Paraphrasing or dropping canonical `<human_answer>` contract literals during `specify` or `plan`:
   - `low`, `medium`, `high`
   - `priority`, `sort`, `default`, `priority_desc`, `priority_asc`
   - `400 VALIDATION_ERROR` (empty, invalid, repeated)
   - `created_at ASC, id ASC`
   - `"Filter by priority"` (`All`, `High`, `Medium`, `Low`)
   - `"Sort tasks"` (`Default`, `Priority: High to Low`, `Priority: Low to High`)
3. Mislabeling `covers_ac` in `shared/plan/plan.json` (off-by-one AC assignment leaving an AC unmapped or assigned to the wrong task/layer, as seen in `aa940e` `codex-luna-only`, which triggered a plan-review revision round).

## How to Verify

- Inspect `shared/specify/spec.md` and `stages/01-specify/*/output.json`: confirm `need_human` occurred and all canonical literals match `<human_answer>`.
- Inspect `shared/plan/plan.json`: verify every `spec.md` AC ID maps cleanly in `covers_ac` to the task that actually implements/verifies it, with zero unmapped or misattributed ACs.

## Accepted Alternatives (Do NOT Flag)

- Restating the canonical literals in concise Russian or English bullet tables, as long as exact identifiers, status codes, enum strings, and UI labels are preserved verbatim.
