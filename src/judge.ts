import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  prepareIsolatedCodexHome,
  type EffortLevel,
  type HarnessAdapter,
  type HarnessProfile,
} from "@deksden-com/dd-harness";
import { createWorktree, removeWorktree } from "@deksden-com/dd-flow-cli";
import { executeWithAccountPool, resolveDefaultDdFlowHome } from "./account-pool.js";
import { REPEAT_HITL_DELEGATION_ANSWER, resolveHitlAnswer } from "./case-loader.js";
import { withFileLock } from "./file-lock.js";
import { getEffectiveFindingSeverity } from "./risk-catalog.js";
import { scoreAxis } from "./scoring.js";
import type {
  AssessmentSpec,
  AuditDisputeItem,
  CellEvalArtifact,
  CellEvalReport,
  CellRiskAuditReport,
  CriticalDefect,
  DefectAttribution,
  GoldenCandidate,
  GoldenCoverageItem,
  HitlSpec,
  RiskCheckItem,
  StageAssessmentSpec,
  StageJudgment,
} from "./types.js";

const MAX_ARTIFACT_BYTES = 24_000;
const MAX_ATTEMPT_BYTES = 10_000;
const MAX_DIFF_INLINE_BYTES = 60_000;

/**
 * String-aware balanced `{ ... }` scanner that handles backticks and braces inside JSON strings
 * as well as prose containing stray `{` or `}` before/after the JSON payload.
 */
function findBalancedJsonObjects(text: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let startIdx = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) startIdx = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && startIdx !== -1) {
          const candidate = text.slice(startIdx, i + 1);
          try {
            const parsed = JSON.parse(candidate) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              results.push(parsed as Record<string, unknown>);
            }
          } catch {
            // not valid JSON; continue scanning
          }
          startIdx = -1;
        }
      }
    }
  }
  return results;
}

export function extractJsonObject(
  raw: string,
  preferredKeys: string[] = ["outcome_scores", "flow_scores", "summary"],
): Record<string, unknown> {
  const trimmed = raw.trim();
  // 1. Direct JSON
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // try balanced scanning
  }

  // 2. Prefer the last balanced JSON object matching preferred keys (or last valid object)
  const objects = findBalancedJsonObjects(trimmed);
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i]!;
    if (preferredKeys.some((k) => k in obj)) {
      return obj;
    }
  }
  if (objects.length > 0) {
    return objects[objects.length - 1]!;
  }

  throw new Error(`Judge did not return a valid JSON object. Raw output head: ${trimmed.slice(0, 300)}`);
}

function readTruncated(filePath: string, limit = MAX_ARTIFACT_BYTES): string {
  const raw = fs.readFileSync(filePath, "utf8");
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}\n...[truncated ${raw.length - limit} chars]`;
}

function matchesStageDirName(dirName: string, stage: string): boolean {
  if (dirName === stage) return true;
  if (/^\d+-/.test(dirName)) {
    return dirName.slice(dirName.indexOf("-") + 1) === stage;
  }
  return false;
}

function readCoordinatorLifecycleEvidence(
  runHomeDir: string,
  runId: string,
  currentStage?: string,
  hitl?: HitlSpec,
): string[] {
  const dbPath = path.join(runHomeDir, "coordinator.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const sections: string[] = [];

    const workFinalStatus = new Map<string, string>();
    const workStageById = new Map<string, string>();
    const workHumanAnswerById = new Map<string, string | null>();
    const workRows = db
      .prepare(
        "SELECT seq, work_id, stage_id, slug, status, attempt, repair_round, outcome, error, human_answer FROM works WHERE run_id = ? ORDER BY seq ASC",
      )
      .all(runId) as Array<Record<string, unknown>>;

    if (workRows.length > 0) {
      const tableLines = [
        "| seq | work_id | stage | status | attempt | repair | outcome | error |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ];
      for (const w of workRows) {
        const workId = String(w.work_id ?? "");
        const stageId = String(w.stage_id ?? "");
        const status = String(w.status ?? "");
        workFinalStatus.set(workId, status);
        if (workId) {
          workStageById.set(workId, stageId);
          workHumanAnswerById.set(workId, typeof w.human_answer === "string" ? w.human_answer : null);
        }
        const err = w.error ? String(w.error).replace(/[\r\n|]+/g, " ").slice(0, 180) : "";
        tableLines.push(
          `| ${String(w.seq ?? "")} | ${workId} | ${stageId} | ${status} | ${String(w.attempt ?? "")} | ${String(w.repair_round ?? "")} | ${String(w.outcome ?? "")} | ${err} |`,
        );
      }
      sections.push(`## Coordinator Final Work States (\`works\` table)\n${tableLines.join("\n")}`);
    }

    const eventRows = db
      .prepare(
        `SELECT id, work_id, type, payload_json, created_at
         FROM events
         WHERE run_id = ?
           AND type IN (
             'work.waiting_human',
             'work.human_answered',
             'work.failed',
             'work.merge_conflict',
             'work.transient_retry',
             'work.lease_expired_failed',
             'work.lease_expired_requeued',
             'work.lease_expired_human',
             'merge_queue.bounced_to_code',
             'work.done',
             'work.reduced',
             'work.conflict_resolved',
             'run.retry_failed',
             'session.fallback'
           )
         ORDER BY id ASC`,
      )
      .all(runId) as Array<Record<string, unknown>>;

    if (eventRows.length > 0) {
      const MAX_JUDGE_EVENTS = 200;
      let selectedRows = eventRows;
      let omittedNote = "";
      if (eventRows.length > MAX_JUDGE_EVENTS) {
        const priorityRows = eventRows.filter((r) => String(r.type ?? "") !== "work.done");
        const routineRows = eventRows.filter((r) => String(r.type ?? "") === "work.done");
        const keptPriority =
          priorityRows.length <= MAX_JUDGE_EVENTS
            ? priorityRows
            : [...priorityRows.slice(0, 80), ...priorityRows.slice(-(MAX_JUDGE_EVENTS - 80))];
        const remainingSlots = Math.max(0, MAX_JUDGE_EVENTS - keptPriority.length);
        const keptRoutine = remainingSlots > 0 ? routineRows.slice(-remainingSlots) : [];
        selectedRows = [...keptPriority, ...keptRoutine].sort((a, b) => Number(a.id) - Number(b.id));
        const omittedCount = eventRows.length - selectedRows.length;
        if (omittedCount > 0) {
          omittedNote = `\n[... omitted ${omittedCount} routine event(s) to fit cap (${MAX_JUDGE_EVENTS}); all priority failure/HITL/recovery events preserved ...]`;
        }
      }

      const eventLines = selectedRows.map((r) => {
        const workId = r.work_id ? String(r.work_id) : null;
        const type = String(r.type ?? "");
        const finalSt = workId ? workFinalStatus.get(workId) : undefined;
        const recoveredTag =
          type === "work.failed" && finalSt === "done"
            ? " [TRANSIENT — RECOVERED: final work status=done]"
            : "";
        return `[${String(r.created_at)}] ${type} (${workId ?? "run"})${recoveredTag}: ${String(r.payload_json ?? "").slice(0, 800)}`;
      });
      sections.push(`## Coordinator HITL & Lifecycle Events\n\`\`\`\n${eventLines.join("\n")}${omittedNote}\n\`\`\``);
    }

    const rawInteractions: Array<{
      workId: string;
      kind: string;
      status: string;
      prompt: string;
      answer: string;
      createdAt: string;
    }> = [];
    const interactionsByWork = new Set<string>();
    try {
      const intRows = db
        .prepare(
          "SELECT work_id, kind, status, prompt, answer, created_at FROM interactions WHERE run_id = ? ORDER BY rowid ASC",
        )
        .all(runId) as Array<Record<string, unknown>>;
      for (const row of intRows) {
        const workId = String(row.work_id ?? "");
        if (workId) interactionsByWork.add(workId);
        rawInteractions.push({
          workId,
          kind: String(row.kind ?? "question"),
          status: String(row.status ?? "unknown"),
          prompt: typeof row.prompt === "string" ? row.prompt : "",
          answer: typeof row.answer === "string" ? row.answer : "",
          createdAt: String(row.created_at ?? ""),
        });
      }
    } catch {
      // Minimal or legacy SQLite schemas may omit the interactions table; fall back to events below.
    }

    const fallbackEventsByWork = new Map<string, Array<{ prompt: string; createdAt: string }>>();
    for (const r of eventRows) {
      const evType = String(r.type ?? "");
      if (evType !== "work.waiting_human" && evType !== "work.lease_expired_human") continue;
      const workId = String(r.work_id ?? "");
      if (workId && interactionsByWork.has(workId)) continue;
      let question = "";
      try {
        const parsed = JSON.parse(String(r.payload_json ?? "{}")) as Record<string, unknown>;
        question =
          typeof parsed.question === "string"
            ? parsed.question
            : typeof parsed.reason === "string"
              ? parsed.reason
              : typeof parsed.error === "string"
                ? parsed.error
                : "";
      } catch {
        question = String(r.payload_json ?? "");
      }
      const list = fallbackEventsByWork.get(workId) ?? [];
      list.push({ prompt: question, createdAt: String(r.created_at ?? "") });
      fallbackEventsByWork.set(workId, list);
    }

    let addedFallback = false;
    for (const [workId, evList] of fallbackEventsByWork.entries()) {
      const storedAnswer = workHumanAnswerById.get(workId) ?? "";
      const finalWorkStatus = workFinalStatus.get(workId) ?? "unknown";
      evList.forEach((ev, idx) => {
        const isLast = idx === evList.length - 1;
        let status: string;
        let answer: string;
        if (isLast && finalWorkStatus === "waiting_human") {
          status = "open";
          answer = "";
        } else if (isLast) {
          status = storedAnswer ? "resolved" : finalWorkStatus;
          answer = storedAnswer;
        } else {
          status = "resolved";
          answer = "(earlier round answer not stored in events)";
        }
        rawInteractions.push({
          workId,
          kind: "question",
          status,
          prompt: ev.prompt,
          answer,
          createdAt: ev.createdAt,
        });
        addedFallback = true;
      });
    }

    if (addedFallback && rawInteractions.length > 1) {
      rawInteractions.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }

    const workRoundCounts = new Map<string, number>();
    const stageRoundCounts = new Map<string, number>();
    const seenCanonicalAnswersByWork = new Map<string, Set<string>>();
    const unplannedItems: Array<{
      index: number;
      workId: string;
      stageId: string;
      status: string;
      workRound: number;
      stageRound: number;
      prompt: string;
      answer: string;
    }> = [];
    for (const item of rawInteractions) {
      const workRound = (workRoundCounts.get(item.workId) ?? 0) + 1;
      workRoundCounts.set(item.workId, workRound);
      const knownWork = workStageById.has(item.workId);
      const stageId = workStageById.get(item.workId) ?? "unknown";
      const stageRound = (stageRoundCounts.get(stageId) ?? 0) + 1;
      stageRoundCounts.set(stageId, stageRound);
      let isUnplanned: boolean;
      if (hitl) {
        const resolved = resolveHitlAnswer(hitl, stageId, item.prompt);
        const isDelegatedRepeat = item.answer.trim() === REPEAT_HITL_DELEGATION_ANSWER.trim();
        const isMergeQuestion = knownWork && stageId === "merge" && item.kind === "question";
        const seen = seenCanonicalAnswersByWork.get(item.workId) ?? new Set<string>();
        const normalizedCanonical = resolved.answer.trim();
        const alreadyUsedCanonicalOnWork = resolved.canonical && seen.has(normalizedCanonical);
        if (resolved.canonical && !isMergeQuestion && !isDelegatedRepeat) {
          seen.add(normalizedCanonical);
          seenCanonicalAnswersByWork.set(item.workId, seen);
        }
        const isRepeatedSpecifyWork = stageId === "specify" && stageRound > 1 && workRound === 1;
        isUnplanned =
          isDelegatedRepeat ||
          isMergeQuestion ||
          (!resolved.canonical && (knownWork || workRound > 1)) ||
          alreadyUsedCanonicalOnWork ||
          isRepeatedSpecifyWork;
      } else {
        // Only flag round-1 interactions for works present in `works` so orphan synthetic test events stay quiet.
        isUnplanned =
          workRound > 1 ||
          (stageId === "specify" && stageRound > 1) ||
          (knownWork && stageId === "merge" && item.kind === "question") ||
          (knownWork && stageId !== "specify" && stageId !== "merge");
      }
      if (isUnplanned) {
        unplannedItems.push({
          index: unplannedItems.length,
          workId: item.workId,
          stageId,
          status: item.status,
          workRound,
          stageRound,
          prompt: item.prompt,
          answer: item.answer,
        });
      }
    }

    if (unplannedItems.length > 0) {
      const MAX_UNPLANNED_HITL = 12;
      const sanitizeOneLine = (text: string, maxLen: number): string => {
        const cleaned = text.replace(/[\r\n|]+/g, " ").replace(/`/g, "'").trim();
        if (!cleaned) return "(none)";
        return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen)}...[trunc]`;
      };
      let kept = unplannedItems;
      if (unplannedItems.length > MAX_UNPLANNED_HITL) {
        const stageItems = currentStage ? unplannedItems.filter((u) => u.stageId === currentStage) : [];
        const otherItems = currentStage ? unplannedItems.filter((u) => u.stageId !== currentStage) : unplannedItems;
        const pickedStage = stageItems.slice(0, MAX_UNPLANNED_HITL);
        const remaining = Math.max(0, MAX_UNPLANNED_HITL - pickedStage.length);
        kept = [...pickedStage, ...otherItems.slice(0, remaining)].sort((a, b) => a.index - b.index);
      }
      const lines = kept.map((u) => {
        const roundLabel =
          u.stageId === "specify" && u.stageRound > 1 && u.workRound === 1
            ? `stage-round ${u.stageRound}, work-round ${u.workRound}`
            : `round ${u.workRound}`;
        return `- [${roundLabel}] work=${u.workId} (stage=${u.stageId}, status=${u.status}) | Q: ${sanitizeOneLine(u.prompt, 600)} | A: ${sanitizeOneLine(u.answer, 400)}`;
      });
      const omitted = unplannedItems.length - kept.length;
      if (omitted > 0) {
        lines.push(`- ... omitted ${omitted} additional unplanned HITL interaction(s)`);
      }
      sections.push(`## Unplanned HITL Interactions (Evaluate Justification)\n${lines.join("\n")}`);
    }

    return sections;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function collectFilesList(dir: string, runDir: string, maxFiles = 60): string[] {
  const out: string[] = [];
  const walk = (cur: string, depth: number): void => {
    if (depth > 5 || out.length >= maxFiles) return;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name !== "code.bundle") {
        out.push(`- \`${path.relative(runDir, full).split(path.sep).join("/")}\` -> \`${full}\``);
        if (out.length >= maxFiles) return;
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir, 0);
  return out;
}

/**
 * Collects bounded, verifiable candidate evidence + an explicit Evidence Manifest
 * from a completed dd-flow run directory, including historical `_attempts/<nnn>/output.json` & `context-pack.md`,
 * coordinator HITL events, `git diff --stat`, and exact paths to full diff/artifacts for investigative tools.
 */
export function collectStageEvidence(
  artifact: CellEvalArtifact,
  stage: string,
  worktreeCwd?: string,
  hitl?: HitlSpec,
): string {
  const runDir = path.join(artifact.runHomeDir, "runs", artifact.runId);
  const parts: string[] = [
    "## Run & Flow Metrics",
    JSON.stringify(artifact.flowMetrics, null, 2),
  ];

  if (artifact.error) {
    parts.push(`## Cell Execution Error\n${artifact.error}`);
  }

  if (artifact.checks.length > 0) {
    parts.push("## Objective Product Checks", JSON.stringify(artifact.checks, null, 2));
  }

  if (artifact.riskAudit) {
    parts.push(formatRiskAuditForJudgeEvidence(artifact.riskAudit));
  }

  const lifecycleSections = readCoordinatorLifecycleEvidence(artifact.runHomeDir, artifact.runId, stage, hitl);
  if (lifecycleSections.length > 0) {
    parts.push(...lifecycleSections);
  }

  // Manifest of inspectable locations for read-only tools
  const manifestLines: string[] = [
    `- Run directory: \`${runDir}\``,
    ...(worktreeCwd ? [`- Disposable read-only git worktree (HEAD=${artifact.headCommit || artifact.baseCommit}, base=${artifact.baseCommit}): \`${worktreeCwd}\``] : []),
    ...(artifact.diffPatchPath && fs.existsSync(artifact.diffPatchPath)
      ? [`- Complete untruncated diff patch (${fs.statSync(artifact.diffPatchPath).size} bytes): \`${artifact.diffPatchPath}\``]
      : []),
    ...collectFilesList(path.join(runDir, "shared"), runDir),
  ];
  parts.push(`## Evidence Manifest (Read-Only Paths)\n${manifestLines.join("\n")}`);

  // Collect shared artifacts (portable cross-stage handoffs)
  const sharedDir = path.join(runDir, "shared");
  if (fs.existsSync(sharedDir)) {
    const walkShared = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkShared(full);
        } else if (entry.isFile() && /\.(md|json|yaml|yml|txt)$/i.test(entry.name)) {
          const rel = path.relative(runDir, full).split(path.sep).join("/");
          const rawLen = fs.statSync(full).size;
          const note = rawLen > MAX_ARTIFACT_BYTES ? ` *(truncated inline; read full file at \`${full}\`)*` : "";
          parts.push(`### Artifact \`${rel}\`${note}\n\`\`\`\n${readTruncated(full)}\n\`\`\``);
        }
      }
    };
    walkShared(sharedDir);
  }

  // Collect stage-specific work artifacts + bounded historical `_attempts` (preserves need_human questions & pre-repair context packs)
  const stagesDir = path.join(runDir, "stages");
  if (fs.existsSync(stagesDir)) {
    const matchingStages = fs
      .readdirSync(stagesDir)
      .filter((d) => matchesStageDirName(d, stage))
      .sort();
    for (const sDirName of matchingStages) {
      const sDir = path.join(stagesDir, sDirName);
      const walkStage = (dir: string, depth: number, inAttempts: boolean): void => {
        if (depth > 4) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkStage(full, depth + 1, inAttempts || entry.name === "_attempts");
          } else if (entry.isFile() && entry.name !== "code.bundle") {
            const rel = path.relative(runDir, full).split(path.sep).join("/");
            if (inAttempts) {
              if (entry.name === "output.json" || entry.name === "context-pack.md" || entry.name === "prepare.json") {
                parts.push(`### Historical Attempt File \`${rel}\`\n\`\`\`\n${readTruncated(full, MAX_ATTEMPT_BYTES)}\n\`\`\``);
              }
            } else if (/\.(md|json|patch)$/i.test(entry.name)) {
              const rawLen = fs.statSync(full).size;
              const note = rawLen > 12_000 ? ` *(truncated inline; full file at \`${full}\`)*` : "";
              parts.push(`### Stage File \`${rel}\`${note}\n\`\`\`\n${readTruncated(full, 12_000)}\n\`\`\``);
            }
          }
        }
      };
      walkStage(sDir, 0, false);
    }
  }

  // Collect git diff stat + inline preview (and tell investigative Judge how to inspect omitted chunks cleanly!)
  if (artifact.headCommit && artifact.baseCommit && artifact.headCommit !== artifact.baseCommit) {
    const gitCwd =
      worktreeCwd && fs.existsSync(path.join(worktreeCwd, ".git"))
        ? worktreeCwd
        : fs.existsSync(artifact.repoCheckoutDir)
          ? artifact.repoCheckoutDir
          : null;
    if (gitCwd) {
      try {
        const stat = execFileSync("git", ["diff", "--stat", `${artifact.baseCommit}..${artifact.headCommit}`], {
          cwd: gitCwd,
          encoding: "utf8",
        });
        const diff = execFileSync("git", ["diff", `${artifact.baseCommit}..${artifact.headCommit}`], {
          cwd: gitCwd,
          encoding: "utf8",
          maxBuffer: 25 * 1024 * 1024,
        });
        const truncated = diff.length > MAX_DIFF_INLINE_BYTES;
        const diffBody = truncated
          ? `${diff.slice(0, MAX_DIFF_INLINE_BYTES)}\n...[truncated ${diff.length - MAX_DIFF_INLINE_BYTES} chars — run \`git diff ${artifact.baseCommit.slice(0, 10)}..${artifact.headCommit.slice(0, 10)} -- <path>\` or Read files directly in cwd / \`${artifact.diffPatchPath ?? ""}\`]`
          : diff;
        parts.push(
          `### Git Diff Stat (${artifact.baseCommit.slice(0, 10)}..${artifact.headCommit.slice(0, 10)})\n\`\`\`\n${stat.trim()}\n\`\`\``,
          `### Git Diff${truncated ? " (Inline Preview — Use Read-Only Tools for Full Inspection)" : ""}\n\`\`\`diff\n${diffBody}\n\`\`\``,
        );
      } catch (err) {
        parts.push(`### Git Diff\n(unavailable: ${err instanceof Error ? err.message : String(err)})`);
      }
    } else if (artifact.diffPatchPath && fs.existsSync(artifact.diffPatchPath)) {
      parts.push(
        `### Git Diff\n(read full patch directly at \`${artifact.diffPatchPath}\`):\n\`\`\`diff\n${readTruncated(artifact.diffPatchPath, MAX_DIFF_INLINE_BYTES)}\n\`\`\``,
      );
    } else {
      parts.push(`### Git Diff\n(repo checkout not found at ${artifact.repoCheckoutDir} during detached rejudge)`);
    }
  }

  return parts.join("\n\n");
}

function formatRiskAuditForJudgeEvidence(ra: CellRiskAuditReport): string {
  const clean = (s: string): string => s.replace(/[\r\n`]+/g, " ").trim();
  const lines: string[] = [
    `## Domain Risk Audit Report (Catalog \`${clean(ra.catalogVersion)}\`, Auditor: \`${clean(ra.auditorHarness)}${ra.auditorModel ? `:${clean(ra.auditorModel)}` : ""}\`)`,
    `- **Summary:** total=${ra.summary.total}, triggered=${ra.summary.triggered} (critical=${ra.summary.criticalTriggered}, material=${ra.summary.materialTriggered}, strong=${ra.summary.strongTriggered}), mitigated=${ra.summary.mitigated}, not_applicable=${ra.summary.notApplicable}, not_evaluated=${ra.summary.notEvaluated}`,
  ];
  const allFindings = ra.domains.flatMap((d) => d.findings);
  const flagged = allFindings.filter((f) => f.status === "triggered" || f.status === "not_evaluated");
  if (flagged.length > 0) {
    lines.push("- **Flagged / Attention Findings:**");
    for (const f of flagged) {
      const stagesStr = f.stagesAffected.length > 0 ? f.stagesAffected.join(",") : "unspecified";
      const eff = getEffectiveFindingSeverity(f);
      const sevLabel = eff !== f.severity ? `${eff} (card:${f.severity})` : f.severity;
      lines.push(
        `  - \`${clean(f.id)}\` [${f.domain}/${sevLabel}/${f.status.toUpperCase()} | stages: ${stagesStr}]: ${clean(f.summary)} *(evidence: \`${clean(f.evidence)}\`)*`,
      );
    }
  }
  const cleanByDomain = ra.domains
    .map((d) => {
      const ids = d.findings
        .filter((f) => f.status === "mitigated" || f.status === "not_applicable")
        .map((f) => `${clean(f.id)}(${f.status === "mitigated" ? "ok" : "n/a"})`);
      return ids.length > 0 ? `${d.domain}: ${ids.join(", ")}` : null;
    })
    .filter((v): v is string => Boolean(v));
  if (cleanByDomain.length > 0) {
    lines.push(`- **Verified Mitigated / N/A by Domain:** ${cleanByDomain.join(" | ")}`);
  }
  return lines.join("\n");
}

export function buildStageJudgePrompt(
  spec: StageAssessmentSpec,
  evidence: string,
  taskPrompt: string,
  opts?: { hasRiskAudit?: boolean },
): string {
  const hasRiskAudit = Boolean(opts?.hasRiskAudit);
  return [
    `You are an independent, strict, read-only investigative evaluation Judge for stage \`${spec.stage}\`.`,
    `Evaluate the candidate against the stage's golden standard and criteria.`,
    `You are in a disposable read-only git worktree at the candidate's HEAD commit (when code/repo applies). You MAY use read-only inspection tools (\`Read\`, \`Grep\`, \`Glob\`, \`git diff\`, \`git show\`, \`git log\`, \`ls\`, \`cat\`) to inspect source files, migrations, tests, \`diff.patch\`, and \`<runDir>\` artifacts whenever inline previews are incomplete or whenever you need line-by-line proof.`,
    `STRICT SAFETY RULE: NEVER create, modify, edit, or delete any file, never run mutating commands, and never alter git state or external databases. Do NOT penalize valid \`accepted_alternatives\`.`,
    `REVIEW-CYCLE FAIRNESS: Evaluate \`plan\` and \`code\` outcome criteria on the final accepted artifact (\`shared/plan/plan.json\` / \`HEAD\` commit). A normal 1-2 round \`plan-review\` or \`code-review\` cycle that catches and cleanly resolves issues before downstream execution is healthy workflow operation — do NOT retrospectively penalize \`specify\` or \`plan:evidence\` for deep/subtle review findings resolved in that cycle unless a \`required_outcomes\` (\`GOLD-*\`) or \`known_risks\` (\`RISK-*\`) item was genuinely missed; penalize \`plan\`/\`code\` Flow only for actual repair thrash, bypassed reviews, or unaddressed defects escaping to code (and \`specify\` Flow only for HITL or stage-integrity failures).`,
    `UNPLANNED HITL EVALUATION: Expected (planned) HITL in evals are questions covered by an explicit canonical answer in the case's \`hitl-answers.yaml\` (typically one product-clarification round on \`specify\` plus a \`merge\` approval gate when configured). Whenever \`## Unplanned HITL Interactions\` or \`work.waiting_human\` events show any unplanned HITL for stage \`${spec.stage}\` (questions with no canonical answer in \`hitl-answers.yaml\`, answered via default delegation, or repeated rounds after already receiving a canonical answer), explicitly evaluate whether the question was genuinely justified (a real unresolvable contradiction in requirements or missing external product policy) versus unnecessary, overly pedantic, self-inflicted, or looping after delegation. Do NOT unfairly penalize a genuinely warranted single-turn clarification that resolved cleanly; DO penalize unnecessary, pedantic, or repeated/looping HITL in \`flow_scores\` (and record it in \`critical_defects\` if it caused significant thrash or stalled the run), citing the exact \`work_id\` and HITL evidence.`,
    ...(hasRiskAudit
      ? [
          `DOMAIN RISK AUDIT VERIFICATION: The Candidate Evidence includes a \`Domain Risk Audit Report\` pre-checked across the case risk catalog. Do NOT redundantly re-audit items already marked \`mitigated\` or \`not_applicable\` unless contradictory evidence appears in your inspection. For EVERY item marked \`triggered\` relevant to stage \`${spec.stage}\` (note: \`severity: strong\` entries are advisory hardening bonuses, NOT penalties; when a triggered entry reports a calibrated effective severity such as \`material (card:critical)\`, evaluate it at that calibrated effective severity unless direct file inspection proves the card-level \`critical\` failure actually persists in \`HEAD\`), verify its cited \`evidence\` directly with read-only tools: if confirmed for \`critical\`/\`material\`, reflect it in \`outcome_scores\` and \`critical_defects\`; if the auditor was wrong or missed a valid mitigation/alternative, do NOT penalize and instead report the false positive in \`audit_disputes\` (\`{"id": "...", "reason": "...", "evidence": "exact file/line disproof"}\`).`,
        ]
      : []),
    spec.golden.knownRisks.length > 0
      ? `KNOWN RISKS AUDIT: Inspect the stage artifact for this stage (\`spec.md\` + HITL events for \`specify\`, final \`plan.json\`/\`plan.md\` for \`plan\`, \`HEAD\`/diff for \`code\`) against EVERY entry in \`golden.knownRisks\` (\`RISK-*\`) and emit one entry per \`RISK-*\` ID in \`risk_checks\`: {"id": "RISK-...", "status": "mitigated" | "triggered" | "not_applicable", "evidence": "exact artifact/file/line proof"}. Use "mitigated" when the risk applies to the design and is actively prevented/handled; "not_applicable" when the design structurally avoids the risk condition; "triggered" when the risk occurs or remains unmitigated for this stage (every "triggered" risk MUST be reflected in the corresponding outcome score, and in \`critical_defects\` when severity is \`critical\` or \`material\`).`
      : `KNOWN RISKS AUDIT: \`golden.knownRisks\` is empty for this stage, so emit \`"risk_checks": []\`.`,
    `GOLDEN SET CANDIDATES (OPTIONAL, NON-SCORING): You MAY include 0-3 entries in \`golden_candidates\` (default \`[]\`) ONLY for concrete, verified, production-relevant risks, strong decisions, or valid alternatives observed in the actual repository, plan, or diff that are NOT already covered by this stage's \`golden\` block. Never include speculative ideas, style nits, or dev-only tooling scope creep; cite concrete file/artifact \`evidence\` for every candidate. Each entry MUST be {"kind": "known_risk" | "accepted_strong_decision" | "accepted_alternative", "statement": "...", "evidence": "..."} plus optional "severity": "critical" | "material" (include "severity" ONLY when "kind" is "known_risk"; omit "severity" otherwise — never null). \`golden_candidates\` is strictly advisory for human rubric curation and MUST NEVER lower or raise any numeric score.`,
    `SCORING SCALE (MANDATORY): Every numeric \`score\` in \`outcome_scores\` and \`flow_scores\` MUST be on a \`0.0\` to \`10.0\` scale (0.0 = missing/failed, 6.0 = minimum passing threshold for essential criteria, 8.0-9.0 = strong, 10.0 = flawless). NEVER use \`0.0-1.0\` fractions and NEVER use \`0-100\` percentages.`,
    `When a defect occurs in \`plan\` or \`code\`, distinguish \`attribution\`:`,
    `- "planner" (missing/wrong decision in plan itself),`,
    `- "flow_projection" (knowledge existed in plan/spec but was lost in Context Pack projection),`,
    `- "worker" (implementation/execution defect),`,
    `- "none" (no defect).`,
    "",
    "## Original Task Prompt",
    taskPrompt,
    "",
    `## Stage Assessment Rubric & Golden Standard (\`${spec.stage}\`)`,
    spec.note ? `Note: ${spec.note}` : "",
    JSON.stringify(spec, null, 2),
    "",
    "## Candidate Evidence",
    evidence,
    "",
    "## Required JSON Output (reply with ONLY a single valid JSON object matching this exact schema)",
    "```json",
    JSON.stringify(
      {
        summary: "2-3 sentence factual verdict grounded in evidence",
        outcome_scores: spec.outcome.map((c) => ({
          id: c.id,
          score: 8.5,
          evidence: ["path/or/artifact citation"],
          rationale: "concise evidence-backed reason",
          attribution: "none",
        })),
        flow_scores: spec.flow.map((c) => ({
          id: c.id,
          score: 9.0,
          evidence: ["metric/artifact citation"],
          rationale: "concise evidence-backed reason",
          attribution: "none",
        })),
        golden_coverage: spec.golden.requiredOutcomes.map((g) => ({
          id: g.id,
          status: "met",
          evidence: "exact artifact/section proving coverage or gap",
        })),
        risk_checks: spec.golden.knownRisks.map((r) => ({
          id: r.id,
          status: "mitigated",
          evidence: "exact artifact/file/line proof that risk is mitigated, triggered, or not_applicable",
        })),
        critical_defects: [
          {
            severity: "high",
            attribution: "planner",
            message: "only include real critical/high/medium defects; use [] if none",
            evidence: "artifact/file reference",
          },
        ],
        ...(hasRiskAudit ? { audit_disputes: [] } : {}),
        golden_candidates: [],
      },
      null,
      2,
    ),
    "```",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseAttribution(val: unknown): DefectAttribution {
  if (val === "planner" || val === "flow_projection" || val === "worker") return val;
  return "none";
}

function parseAxisArray(
  raw: unknown,
  axisName: string,
  expectedIds: string[],
): Array<{ id: string; score: number; evidence: string[]; rationale: string; attribution: DefectAttribution }> {
  if (!Array.isArray(raw)) {
    throw new Error(`Judge JSON missing "${axisName}" array`);
  }
  const items = (raw as Array<Record<string, unknown>>).map((r, idx) => {
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    const score = typeof r?.score === "number" ? r.score : Number.NaN;
    if (!id || !Number.isFinite(score)) {
      throw new Error(`Judge JSON ${axisName}[${idx}] requires string id and finite numeric score`);
    }
    return {
      id,
      score,
      evidence: Array.isArray(r.evidence) ? r.evidence.map(String) : [],
      rationale: typeof r.rationale === "string" ? r.rationale : "",
      attribution: parseAttribution(r.attribution),
    };
  });
  const gotIds = new Set(items.map((i) => i.id));
  const missing = expectedIds.filter((id) => !gotIds.has(id));
  if (missing.length > 0) {
    throw new Error(`Judge JSON ${axisName} missing required criterion id(s): ${missing.join(", ")}`);
  }
  return items;
}

export function buildFailedStageJudgment(spec: StageAssessmentSpec, errorMessage: string): StageJudgment {
  const zeroOutcome = scoreAxis(
    spec.outcome,
    spec.outcome.map((c) => ({ id: c.id, score: 0, rationale: `Judge failed: ${errorMessage}` })),
  );
  const zeroFlow = scoreAxis(
    spec.flow,
    spec.flow.map((c) => ({ id: c.id, score: 0, rationale: `Judge failed: ${errorMessage}` })),
  );
  return {
    stage: spec.stage,
    outcomeScores: zeroOutcome.scores,
    flowScores: zeroFlow.scores,
    outcomeWeighted: 0,
    flowWeighted: 0,
    essentialPassed: false,
    goldenCoverage: spec.golden.requiredOutcomes.map((g) => ({
      id: g.id,
      status: "missed",
      evidence: `Not evaluated due to judge error: ${errorMessage}`,
    })),
    ...(spec.golden.knownRisks.length > 0
      ? {
          riskChecks: spec.golden.knownRisks.map((r) => ({
            id: r.id,
            status: "not_evaluated" as const,
            evidence: `Not evaluated due to judge error: ${errorMessage}`,
          })),
        }
      : {}),
    criticalDefects: [
      {
        severity: "critical",
        stage: spec.stage,
        attribution: "none",
        message: `Judge failed for stage "${spec.stage}": ${errorMessage}`,
      },
    ],
    summary: `Judge evaluation failed: ${errorMessage}`,
    judgeFailed: true,
  };
}

const repoWorktreeLocks = new Map<string, Promise<void>>();

function repoLockKey(repoDir: string): string {
  try {
    return fs.realpathSync(repoDir);
  } catch {
    return path.resolve(repoDir);
  }
}

function safeRmDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
}

async function withRepoLock<T>(repoDir: string, fn: () => T | Promise<T>): Promise<T> {
  const key = repoLockKey(repoDir);
  const prev = repoWorktreeLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  repoWorktreeLocks.set(key, gate);
  await prev;
  try {
    const gitEntry = path.join(key, ".git");
    if (fs.existsSync(gitEntry)) {
      const st = fs.statSync(gitEntry);
      if (st.isDirectory()) {
        return await withFileLock(path.join(gitEntry, "dd-eval-worktree"), { leaseMs: 15_000 }, fn);
      }
      if (st.isFile()) {
        const line = fs.readFileSync(gitEntry, "utf8").trim();
        const match = /^gitdir:\s*(.+)$/i.exec(line);
        if (match?.[1]) {
          const resolvedGitDir = path.resolve(key, match[1].trim());
          return await withFileLock(path.join(resolvedGitDir, "dd-eval-worktree"), { leaseMs: 15_000 }, fn);
        }
      }
    }
    return await fn();
  } finally {
    if (repoWorktreeLocks.get(key) === gate) {
      repoWorktreeLocks.delete(key);
    }
    release();
  }
}

export async function prepareJudgeWorkspace(artifact: CellEvalArtifact): Promise<{
  cwd: string;
  codexHomeDir: string;
  isGitWorktree: boolean;
  cleanup: () => Promise<void>;
}> {
  const hostTmp = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-judge-"));
  const codexHomeDir = path.join(hostTmp, ".codex-home");
  const targetCommit = artifact.headCommit || artifact.baseCommit;
  const hasCheckoutGit =
    Boolean(artifact.repoCheckoutDir) &&
    fs.existsSync(path.join(artifact.repoCheckoutDir, ".git")) &&
    Boolean(targetCommit);

  if (hasCheckoutGit) {
    const wtDir = path.join(hostTmp, "wt-checkout");
    try {
      await withRepoLock(artifact.repoCheckoutDir, () => createWorktree(artifact.repoCheckoutDir, wtDir, targetCommit));
      return {
        cwd: wtDir,
        codexHomeDir,
        isGitWorktree: true,
        cleanup: async () => {
          try {
            await withRepoLock(artifact.repoCheckoutDir, () => removeWorktree(artifact.repoCheckoutDir, wtDir));
          } catch {
            // best effort
          }
          safeRmDir(hostTmp);
        },
      };
    } catch {
      try {
        await withRepoLock(artifact.repoCheckoutDir, () => removeWorktree(artifact.repoCheckoutDir, wtDir));
      } catch {
        // best effort
      }
      safeRmDir(wtDir);
      // fall through to bundle / empty dir
    }
  }

  const isRemoteRepoUrl =
    Boolean(artifact.repoSource) && /^(https?:\/\/|ssh:\/\/|file:\/\/|git@)/i.test(artifact.repoSource!);
  const hasBundleSource =
    Boolean(artifact.repoSource) &&
    (isRemoteRepoUrl || fs.existsSync(artifact.repoSource!)) &&
    Boolean(artifact.baseCommit);

  if (hasBundleSource) {
    const wtDir = path.join(hostTmp, "wt-bundle");
    try {
      execFileSync("git", ["clone", "--no-hardlinks", artifact.repoSource!, wtDir], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      execFileSync("git", ["checkout", "--detach", artifact.baseCommit], {
        cwd: wtDir,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (
        artifact.headCommit &&
        artifact.headCommit !== artifact.baseCommit &&
        artifact.resultBundlePath &&
        fs.existsSync(artifact.resultBundlePath)
      ) {
        execFileSync(
          "git",
          ["fetch", artifact.resultBundlePath, "refs/dd-eval/result:refs/dd-eval/result"],
          { cwd: wtDir, stdio: ["ignore", "pipe", "pipe"] },
        );
        execFileSync("git", ["checkout", "--detach", "refs/dd-eval/result"], {
          cwd: wtDir,
          stdio: ["ignore", "pipe", "pipe"],
        });
      }
      return {
        cwd: wtDir,
        codexHomeDir,
        isGitWorktree: true,
        cleanup: async () => {
          safeRmDir(hostTmp);
        },
      };
    } catch {
      safeRmDir(wtDir);
      // fall through to empty dir
    }
  }

  return {
    cwd: hostTmp,
    codexHomeDir,
    isGitWorktree: false,
    cleanup: async () => {
      safeRmDir(hostTmp);
    },
  };
}

const ATTRIBUTION_ENUM = ["none", "planner", "flow_projection", "worker"] as const;

const STAGE_JUDGMENT_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    summary: { type: "string" },
    outcome_scores: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          score: { type: "number", minimum: 0, maximum: 10 },
          evidence: { type: "array", items: { type: "string" } },
          rationale: { type: "string" },
          attribution: {
            type: "string",
            enum: [...ATTRIBUTION_ENUM],
          },
        },
        required: ["id", "score", "evidence", "rationale", "attribution"],
        additionalProperties: false,
      },
    },
    flow_scores: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          score: { type: "number", minimum: 0, maximum: 10 },
          evidence: { type: "array", items: { type: "string" } },
          rationale: { type: "string" },
          attribution: {
            type: "string",
            enum: [...ATTRIBUTION_ENUM],
          },
        },
        required: ["id", "score", "evidence", "rationale", "attribution"],
        additionalProperties: false,
      },
    },
    golden_coverage: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["met", "partial", "missed"] },
          evidence: { type: "string" },
        },
        required: ["id", "status", "evidence"],
        additionalProperties: false,
      },
    },
    risk_checks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["mitigated", "triggered", "not_applicable"] },
          evidence: { type: "string" },
        },
        required: ["id", "status", "evidence"],
        additionalProperties: false,
      },
    },
    critical_defects: {
      type: "array",
      items: {
        type: "object",
        properties: {
          severity: { type: "string", enum: ["critical", "high", "medium"] },
          attribution: {
            type: "string",
            enum: [...ATTRIBUTION_ENUM],
          },
          message: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["severity", "attribution", "message"],
        additionalProperties: false,
      },
    },
    audit_disputes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          reason: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["id", "reason", "evidence"],
        additionalProperties: false,
      },
    },
    golden_candidates: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: ["known_risk", "accepted_strong_decision", "accepted_alternative"],
          },
          severity: { type: "string", enum: ["critical", "material"] },
          statement: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["kind", "statement", "evidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["summary", "outcome_scores", "flow_scores", "golden_coverage", "risk_checks", "critical_defects"],
  additionalProperties: false,
});

export function buildReadOnlyJudgeProfile(
  adapterName: string,
  artifact: CellEvalArtifact,
  opts?: { extraAllowedDirs?: string[]; jsonSchema?: string; profileName?: string },
): HarnessProfile | undefined {
  if (adapterName !== "claude" && adapterName !== "agy") return undefined;
  const runDir = path.join(artifact.runHomeDir, "runs", artifact.runId);
  const cellRoot = path.dirname(artifact.runHomeDir);
  const extraDirs = [runDir, cellRoot, ...(opts?.extraAllowedDirs ?? [])].filter((d) => fs.existsSync(d));
  const extraArgs: string[] = [];
  for (const dir of extraDirs) {
    extraArgs.push("--add-dir", dir);
  }
  if (adapterName === "agy") {
    extraArgs.push("--json-schema", opts?.jsonSchema ?? STAGE_JUDGMENT_JSON_SCHEMA);
  }
  if (extraArgs.length === 0) return undefined;
  return {
    name: opts?.profileName ?? "dd-eval-read-only-judge",
    harness: adapterName,
    runtimeEnvMode: "inherit",
    extraArgs,
  };
}

const DANGEROUS_ENV_KEYS = new Set([
  "PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "PYTHONPATH",
]);

const SANDBOX_CONFIG_RE = /^(?:sandbox_mode|approval_policy|sandbox_permissions|permissions)\s*=/i;

const VALUE_STRIP_FLAGS = new Set([
  "-s",
  "--sandbox",
  "-a",
  "--ask-for-approval",
  "--permission-mode",
  "--add-dir",
  "--allowedtools",
  "--allowed-tools",
  "--mcp-config",
  "--settings",
  "--model",
  "-m",
  "--json-schema",
]);

function stripDangerousArgsFromProfile(args: string[] | undefined): string[] {
  if (!args || args.length === 0) return [];
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!;
    const low = tok.toLowerCase();
    if (
      low.startsWith("--dangerously-") ||
      low === "--yolo" ||
      low === "--no-sandbox" ||
      low === "--full-auto"
    ) {
      continue;
    }
    if (VALUE_STRIP_FLAGS.has(low)) {
      i += 1;
      continue;
    }
    if (
      (low.startsWith("-s") && tok.length > 2) ||
      (low.startsWith("-a") && tok.length > 2) ||
      low.startsWith("--sandbox=") ||
      low.startsWith("--ask-for-approval=") ||
      low.startsWith("--permission-mode=") ||
      low.startsWith("--add-dir=") ||
      low.startsWith("--allowedtools=") ||
      low.startsWith("--allowed-tools=") ||
      low.startsWith("--mcp-config=") ||
      low.startsWith("--settings=") ||
      low.startsWith("--model=") ||
      low.startsWith("--json-schema=")
    ) {
      continue;
    }
    if (low === "-c" || low === "--config") {
      const next = args[i + 1];
      if (typeof next === "string" && SANDBOX_CONFIG_RE.test(next.trim())) {
        i += 1;
        continue;
      }
    }
    if (low.startsWith("--config=")) {
      if (SANDBOX_CONFIG_RE.test(tok.slice("--config=".length).trim())) continue;
    }
    if (low.startsWith("-c=") && SANDBOX_CONFIG_RE.test(tok.slice(3).trim())) {
      continue;
    }
    if (low.startsWith("-c") && tok.length > 2 && SANDBOX_CONFIG_RE.test(tok.slice(2).trim())) {
      continue;
    }
    if (SANDBOX_CONFIG_RE.test(tok.trim())) {
      continue;
    }
    out.push(tok);
  }
  return out;
}

/**
 * Combines a user-supplied profile (preserving account/accountPool/env/isolation fields)
 * with read-only judge/auditor/extractor args while stripping sandbox-bypass, dir-expansion,
 * model-override, and dangerous loader-env overrides.
 */
export function mergeReadOnlyProfile(
  baseProfile?: HarnessProfile,
  readOnlyProfile?: HarnessProfile,
): HarnessProfile | undefined {
  if (!baseProfile && !readOnlyProfile) return undefined;
  if (!baseProfile) {
    return readOnlyProfile
      ? { ...readOnlyProfile, ...(readOnlyProfile.extraArgs ? { extraArgs: [...readOnlyProfile.extraArgs] } : {}) }
      : undefined;
  }
  const safeBaseArgs = stripDangerousArgsFromProfile(baseProfile.extraArgs);
  const roArgs = readOnlyProfile?.extraArgs ? [...readOnlyProfile.extraArgs] : [];
  const mergedArgs = [...safeBaseArgs, ...roArgs];
  const { binary: _dropBinary, ...safeBase } = baseProfile;
  void _dropBinary;
  let safeEnv: Record<string, string> | undefined;
  if (baseProfile.env) {
    safeEnv = { ...baseProfile.env };
    for (const k of DANGEROUS_ENV_KEYS) delete safeEnv[k];
  }
  return {
    ...safeBase,
    ...(safeEnv ? { env: safeEnv } : {}),
    ...(baseProfile.stripEnvPrefixes ? { stripEnvPrefixes: [...baseProfile.stripEnvPrefixes] } : {}),
    ...(mergedArgs.length > 0 ? { extraArgs: mergedArgs } : {}),
  };
}

export async function judgeStage(params: {
  adapter: HarnessAdapter;
  model?: string;
  effort?: EffortLevel;
  profile?: HarnessProfile;
  accountHomeDir?: string;
  spec: StageAssessmentSpec;
  artifact: CellEvalArtifact;
  taskPrompt: string;
  hitl?: HitlSpec;
  timeoutMs?: number;
}): Promise<StageJudgment> {
  const ws = await prepareJudgeWorkspace(params.artifact);
  try {
    const evidence = collectStageEvidence(
      params.artifact,
      params.spec.stage,
      ws.isGitWorktree ? ws.cwd : undefined,
      params.hitl,
    );
    const prompt = buildStageJudgePrompt(params.spec, evidence, params.taskPrompt, {
      hasRiskAudit: Boolean(params.artifact.riskAudit),
    });
    const readOnlyProfile = buildReadOnlyJudgeProfile(params.adapter.name, params.artifact);

    const startHead = ws.isGitWorktree
      ? execFileSync("git", ["rev-parse", "HEAD"], { cwd: ws.cwd, encoding: "utf8" }).trim()
      : "";

    const codexIsolationEnv =
      params.adapter.name === "codex" || params.adapter.name === "codex-app-server"
        ? (() => {
            const iso = prepareIsolatedCodexHome(ws.codexHomeDir);
            return iso.isolated ? { CODEX_HOME: iso.codexHome } : undefined;
          })()
        : undefined;

    const effectiveProfile = mergeReadOnlyProfile(params.profile, readOnlyProfile);
    const res = await executeWithAccountPool({
      homeDir: resolveDefaultDdFlowHome(params.accountHomeDir),
      adapter: params.adapter,
      profile: effectiveProfile,
      runId: params.artifact.runId,
      workId: `judge:${params.spec.stage}`,
      req: {
        prompt,
        cwd: ws.cwd,
        model: params.model,
        effort: params.effort,
        profile: effectiveProfile,
        ...(codexIsolationEnv ? { env: codexIsolationEnv } : {}),
        timeoutMs: params.timeoutMs ?? 900_000,
        idleTimeoutMs: params.timeoutMs ?? 600_000,
      },
    });
    if (ws.isGitWorktree) {
      const dirty = execFileSync("git", ["status", "--porcelain"], {
        cwd: ws.cwd,
        encoding: "utf8",
      }).trim();
      const endHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ws.cwd, encoding: "utf8" }).trim();
      if (dirty.length > 0 || endHead !== startHead) {
        throw new Error(
          `Judge (${params.adapter.name}) mutated workspace files in read-only mode (HEAD ${startHead} -> ${endHead}):\n${dirty}`,
        );
      }
    }
    if (res.exitCode !== 0) {
      throw new Error(`Judge (${params.adapter.name}) failed with exit ${res.exitCode}: ${res.error ?? res.output}`);
    }

    const parsed = extractJsonObject(res.output);
    const outcomeItems = parseAxisArray(
      parsed.outcome_scores,
      "outcome_scores",
      params.spec.outcome.map((c) => c.id),
    );
    const flowItems = parseAxisArray(
      parsed.flow_scores,
      "flow_scores",
      params.spec.flow.map((c) => c.id),
    );

    const outcome = scoreAxis(params.spec.outcome, outcomeItems);
    const flow = scoreAxis(params.spec.flow, flowItems);

    const goldenCoverage: GoldenCoverageItem[] = Array.isArray(parsed.golden_coverage)
      ? (parsed.golden_coverage as Array<Record<string, unknown>>).map((g) => {
          const st = String(g.status ?? "missed").toLowerCase();
          return {
            id: String(g.id ?? ""),
            status: st === "met" || st === "partial" ? st : "missed",
            evidence: String(g.evidence ?? ""),
          };
        })
      : [];

    const criticalDefects: CriticalDefect[] = Array.isArray(parsed.critical_defects)
      ? (parsed.critical_defects as Array<Record<string, unknown>>)
          .filter((d) => d && typeof d.message === "string" && d.message.trim().length > 0)
          .map((d) => {
            const sev = String(d.severity ?? "medium").toLowerCase();
            return {
              severity: sev === "critical" || sev === "high" ? sev : "medium",
              stage: params.spec.stage,
              attribution: parseAttribution(d.attribution),
              message: String(d.message).trim(),
              evidence: typeof d.evidence === "string" ? d.evidence : undefined,
            };
          })
      : [];

    const collapseWhitespace = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();
    const coerceEvidence = (val: unknown): string => {
      if (typeof val === "string") return collapseWhitespace(val);
      if (Array.isArray(val)) {
        return collapseWhitespace(val.filter((v): v is string => typeof v === "string").join("; "));
      }
      return "";
    };
    const VALID_RISK_STATUSES = new Set<Exclude<RiskCheckItem["status"], "not_evaluated">>([
      "mitigated",
      "triggered",
      "not_applicable",
    ]);
    const knownRiskMap = new Map(
      params.spec.golden.knownRisks.map((r) => [r.id.trim().toLowerCase(), r] as const),
    );
    const parsedRiskById = new Map<string, RiskCheckItem>();
    if (knownRiskMap.size > 0 && Array.isArray(parsed.risk_checks)) {
      for (const raw of parsed.risk_checks as Array<Record<string, unknown>>) {
        if (!raw || typeof raw !== "object") continue;
        const cleanId = typeof raw.id === "string" ? raw.id.replace(/[\r\n`]+/g, " ").trim() : "";
        const riskMeta = knownRiskMap.get(cleanId.toLowerCase());
        if (!riskMeta || parsedRiskById.has(riskMeta.id)) continue;
        const normStatus =
          typeof raw.status === "string" ? raw.status.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
        if (!VALID_RISK_STATUSES.has(normStatus as Exclude<RiskCheckItem["status"], "not_evaluated">)) continue;
        const evidence = coerceEvidence(raw.evidence);
        if (!evidence) continue;
        parsedRiskById.set(riskMeta.id, {
          id: riskMeta.id,
          status: normStatus as Exclude<RiskCheckItem["status"], "not_evaluated">,
          evidence,
        });
      }
    }
    const riskChecks: RiskCheckItem[] =
      knownRiskMap.size > 0
        ? params.spec.golden.knownRisks.map(
            (r) =>
              parsedRiskById.get(r.id) ?? {
                id: r.id,
                status: "not_evaluated",
                evidence: "Judge omitted this risk from risk_checks",
              },
          )
        : [];
    if (criticalDefects.length === 0) {
      for (const rc of riskChecks) {
        if (rc.status !== "triggered") continue;
        const meta = knownRiskMap.get(rc.id.toLowerCase());
        if (meta?.severity === "critical") {
          criticalDefects.push({
            severity: "critical",
            stage: params.spec.stage,
            attribution: "none",
            message: `Known risk ${meta.id} triggered: ${meta.statement}`,
            evidence: rc.evidence,
          });
        }
      }
    }

    const auditDisputes: AuditDisputeItem[] = [];
    if (params.artifact.riskAudit && Array.isArray(parsed.audit_disputes)) {
      const validAuditIds = new Map(
        params.artifact.riskAudit.domains
          .flatMap((d) => d.findings)
          .map((f) => [f.id.trim().toLowerCase(), f.id] as const),
      );
      const seenDisputes = new Set<string>();
      for (const raw of parsed.audit_disputes as Array<Record<string, unknown>>) {
        if (!raw || typeof raw !== "object") continue;
        const cleanId = typeof raw.id === "string" ? raw.id.replace(/[\r\n`]+/g, " ").trim() : "";
        const canonicalId = validAuditIds.get(cleanId.toLowerCase());
        if (!canonicalId || seenDisputes.has(canonicalId)) continue;
        const reason = typeof raw.reason === "string" ? collapseWhitespace(raw.reason) : "";
        const evidence = coerceEvidence(raw.evidence);
        if (!reason || !evidence) continue;
        seenDisputes.add(canonicalId);
        auditDisputes.push({ id: canonicalId, reason, evidence });
      }
    }

    const VALID_CANDIDATE_KINDS = new Set<GoldenCandidate["kind"]>([
      "known_risk",
      "accepted_strong_decision",
      "accepted_alternative",
    ]);
    const goldenCandidates: GoldenCandidate[] = Array.isArray(parsed.golden_candidates)
      ? (parsed.golden_candidates as Array<Record<string, unknown>>)
          .flatMap((c): GoldenCandidate[] => {
            if (!c || typeof c !== "object") return [];
            const rawKind = typeof c.kind === "string" ? c.kind.trim().toLowerCase() : "";
            if (!VALID_CANDIDATE_KINDS.has(rawKind as GoldenCandidate["kind"])) return [];
            const kind = rawKind as GoldenCandidate["kind"];
            const statement = typeof c.statement === "string" ? collapseWhitespace(c.statement) : "";
            const evidence = typeof c.evidence === "string" ? collapseWhitespace(c.evidence) : "";
            if (!statement || !evidence) return [];
            const rawSev = typeof c.severity === "string" ? c.severity.trim().toLowerCase() : "";
            const severity: GoldenCandidate["severity"] | undefined =
              kind === "known_risk"
                ? rawSev === "critical" || rawSev === "material"
                  ? rawSev
                  : "material"
                : undefined;
            return [{ kind, ...(severity ? { severity } : {}), statement, evidence }];
          })
          .slice(0, 3)
      : [];

    return {
      stage: params.spec.stage,
      outcomeScores: outcome.scores,
      flowScores: flow.scores,
      outcomeWeighted: outcome.weighted,
      flowWeighted: flow.weighted,
      essentialPassed: outcome.essentialPassed && flow.essentialPassed,
      goldenCoverage,
      ...(riskChecks.length > 0 ? { riskChecks } : {}),
      ...(auditDisputes.length > 0 ? { auditDisputes } : {}),
      criticalDefects,
      ...(goldenCandidates.length > 0 ? { goldenCandidates } : {}),
      summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
    };
  } finally {
    await ws.cleanup();
  }
}

export async function runGrandJudge(params: {
  adapter: HarnessAdapter;
  model?: string;
  effort?: EffortLevel;
  profile?: HarnessProfile;
  accountHomeDir?: string;
  caseId: string;
  cells: CellEvalReport[];
  timeoutMs?: number;
}): Promise<string> {
  if (params.cells.length < 2) {
    return "Single-cell run; comparative Grand Judge synthesis skipped.";
  }
  const compact = params.cells.map((c) => ({
    cell: c.cell.label,
    runStatus: c.flowMetrics.runStatus,
    error: c.error ?? null,
    overallOutcomeScore: c.overallOutcomeScore,
    overallFlowScore: c.overallFlowScore,
    combinedScore: c.combinedScore,
    allEssentialPassed: c.allEssentialPassed,
    allChecksPassed: c.allChecksPassed,
    repairs: c.flowMetrics.repairRounds,
    hitlTurns: c.flowMetrics.hitlTurns,
    durationSec: Number((c.flowMetrics.durationMs / 1000).toFixed(1)),
    usage: c.flowMetrics.usage,
    stages: Object.fromEntries(
      Object.entries(c.judgments).map(([k, j]) => [
        k,
        {
          outcome: j.outcomeWeighted,
          flow: j.flowWeighted,
          essential: j.essentialPassed,
          summary: j.summary,
          ...(j.riskChecks ? { riskChecks: j.riskChecks } : {}),
          criticalDefects: j.criticalDefects,
        },
      ]),
    ),
  }));

  const prompt = [
    `You are the Grand Judge comparing ${params.cells.length} matrix cells for eval case \`${params.caseId}\`.`,
    `Produce a concise, evidence-grounded Markdown comparison (max 20 lines) covering:`,
    `1. Winner and why (separating Outcome quality vs Flow discipline vs Cost/Latency),`,
    `2. Key architectural/quality differences between cells,`,
    `3. Whether any observed failures stem from the candidate model/harness vs flow/Context-Pack projection.`,
    `Do NOT run any tools.`,
    "",
    "## Structured Cell Reports",
    JSON.stringify(compact, null, 2),
  ].join("\n");

  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-grand-"));
  try {
    const grandCodexEnv =
      params.adapter.name === "codex" || params.adapter.name === "codex-app-server"
        ? (() => {
            const iso = prepareIsolatedCodexHome(path.join(scratchDir, ".codex-home"));
            return iso.isolated ? { CODEX_HOME: iso.codexHome } : undefined;
          })()
        : undefined;
    const effectiveProfile = mergeReadOnlyProfile(params.profile, undefined);
    const res = await executeWithAccountPool({
      homeDir: resolveDefaultDdFlowHome(params.accountHomeDir),
      adapter: params.adapter,
      profile: effectiveProfile,
      req: {
        prompt,
        cwd: scratchDir,
        model: params.model,
        effort: params.effort,
        ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        ...(grandCodexEnv ? { env: grandCodexEnv } : {}),
        timeoutMs: params.timeoutMs ?? 240_000,
        idleTimeoutMs: params.timeoutMs ?? 240_000,
      },
    });
    if (res.exitCode !== 0) {
      return `Grand Judge failed (exit ${res.exitCode}): ${res.error ?? "unknown error"}`;
    }
    return res.output.trim();
  } catch (err) {
    return `Grand Judge threw error: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export function selectEvaluatedStages(assessment: AssessmentSpec, stagesVisited: string[]): StageAssessmentSpec[] {
  const visitedSet = new Set(stagesVisited);
  const matched = Object.values(assessment.scopes).filter((s) => visitedSet.has(s.stage));
  if (matched.length === 0) {
    const first = Object.values(assessment.scopes)[0];
    return first ? [first] : [];
  }
  return matched;
}
