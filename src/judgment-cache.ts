import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { EffortLevel } from "@deksden-com/dd-harness";
import { atomicWriteJsonFile } from "./fs-utils.js";
import type { AssessmentSpec, CellEvalArtifact, CellRiskAuditReport, StageJudgment } from "./types.js";

export interface CachedCellJudgment {
  version: 1;
  evalId: string;
  cellId: string;
  runId: string;
  headCommit: string;
  runStatus: string;
  error: string | null;
  checksSignature: string[];
  stagesVisited: string[];
  taskPromptHash: string;
  assessmentHash: string;
  riskAuditHash?: string | null;
  judgeHarness: string;
  judgeModel: string | null;
  judgeEffort: EffortLevel | null;
  createdAt: string;
  judgments: Record<string, StageJudgment>;
}

function stableCanonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableCanonicalize);
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = stableCanonicalize(obj[key]);
    }
    return out;
  }
  return value;
}

export function computeAssessmentHash(assessment: AssessmentSpec): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(stableCanonicalize(assessment)))
    .digest("hex");
}

export function computeTaskPromptHash(taskPrompt: string): string {
  return crypto.createHash("sha256").update(taskPrompt).digest("hex");
}

export function computeRiskAuditHash(riskAudit?: CellRiskAuditReport): string | null {
  if (!riskAudit) return null;
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(stableCanonicalize(riskAudit)))
    .digest("hex");
}

function buildChecksSignature(artifact: CellEvalArtifact): string[] {
  return artifact.checks.map((c) => `${c.name}:${c.ok ? "ok" : `fail(${c.exitCode})`}`);
}

export function judgmentCachePath(evalDir: string, judgeSlug: string, cellId: string): string {
  return path.join(path.resolve(evalDir), "judgments", judgeSlug, `${cellId}.json`);
}

export function isStageJudgmentFailed(j: StageJudgment | null | undefined): boolean {
  if (!j) return false;
  return (
    j.judgeFailed === true ||
    (typeof j.summary === "string" && j.summary.startsWith("Judge evaluation failed:"))
  );
}

export function getFailedJudgmentStages(judgments: Record<string, StageJudgment> | null | undefined): string[] {
  if (!judgments || typeof judgments !== "object") return [];
  return Object.entries(judgments)
    .filter(([, j]) => isStageJudgmentFailed(j))
    .map(([stage]) => stage)
    .sort();
}

export function resolveCellJudgeFailure(cell: {
  judgeFailed?: boolean;
  failedJudgeStages?: string[];
  judgments?: Record<string, StageJudgment>;
}): { judgeFailed: boolean; failedStages: string[] } {
  const failedStages =
    Array.isArray(cell.failedJudgeStages) && cell.failedJudgeStages.length > 0
      ? [...cell.failedJudgeStages]
      : getFailedJudgmentStages(cell.judgments);
  return {
    judgeFailed: cell.judgeFailed === true || failedStages.length > 0,
    failedStages,
  };
}

export function formatSkippedFailedCellsWarning(
  skipped: Array<{ cellId: string; stages: string[] }>,
  ctx?: { evalId?: string; judgeSlug?: string },
): string {
  const prefix = [ctx?.evalId, ctx?.judgeSlug].filter(Boolean).join(" / ");
  const scope = prefix ? ` [${prefix}]` : "";
  const summary = skipped
    .map((s) => `${s.cellId} (stages: ${s.stages.join(", ") || "unknown"})`)
    .join("; ");
  return `[dd-eval]${scope} Skipped ${skipped.length} cell(s) from benchmarks.jsonl due to judge failure: ${summary}`;
}

export function isAnyStageJudgmentFailed(judgments: Record<string, StageJudgment>): boolean {
  return getFailedJudgmentStages(judgments).length > 0;
}

export function readCachedCellJudgment(params: {
  evalDir: string;
  evalId: string;
  judgeSlug: string;
  artifact: CellEvalArtifact;
  taskPromptHash: string;
  assessmentHash: string;
  judgeHarness: string;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  force?: boolean;
}): Record<string, StageJudgment> | null {
  const cachePath = judgmentCachePath(params.evalDir, params.judgeSlug, params.artifact.cell.id);
  if (params.force) {
    try {
      if (fs.existsSync(cachePath)) fs.unlinkSync(cachePath);
    } catch {
      // ignore cleanup error
    }
    return null;
  }
  if (!fs.existsSync(cachePath)) return null;
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, "utf8")) as Partial<CachedCellJudgment>;
    if (cached.version !== 1 || !cached.judgments || typeof cached.judgments !== "object") {
      return null;
    }
    if (cached.evalId !== params.evalId) return null;
    if (cached.cellId !== params.artifact.cell.id) return null;
    if (cached.runId !== params.artifact.runId) return null;
    if (cached.headCommit !== params.artifact.headCommit) return null;
    if (cached.runStatus !== params.artifact.flowMetrics.runStatus) return null;
    if ((cached.error ?? null) !== (params.artifact.error ?? null)) return null;
    const expectedChecks = buildChecksSignature(params.artifact);
    if (!Array.isArray(cached.checksSignature) || cached.checksSignature.join("|") !== expectedChecks.join("|")) {
      return null;
    }
    if (
      !Array.isArray(cached.stagesVisited) ||
      cached.stagesVisited.join("|") !== params.artifact.flowMetrics.stagesVisited.join("|")
    ) {
      return null;
    }
    if (cached.taskPromptHash !== params.taskPromptHash) return null;
    if (cached.assessmentHash !== params.assessmentHash) return null;
    if ((cached.riskAuditHash ?? null) !== computeRiskAuditHash(params.artifact.riskAudit)) return null;
    if (cached.judgeHarness !== params.judgeHarness) return null;
    if ((cached.judgeModel ?? null) !== (params.judgeModel ?? null)) return null;
    if ((cached.judgeEffort ?? null) !== (params.judgeEffort ?? null)) return null;
    const map = cached.judgments as Record<string, StageJudgment>;
    if (isAnyStageJudgmentFailed(map)) return null;
    return map;
  } catch {
    return null;
  }
}

export function writeCachedCellJudgment(params: {
  evalDir: string;
  evalId: string;
  judgeSlug: string;
  artifact: CellEvalArtifact;
  taskPromptHash: string;
  assessmentHash: string;
  judgeHarness: string;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  judgments: Record<string, StageJudgment>;
}): void {
  if (isAnyStageJudgmentFailed(params.judgments)) {
    return;
  }
  const cachePath = judgmentCachePath(params.evalDir, params.judgeSlug, params.artifact.cell.id);
  const record: CachedCellJudgment = {
    version: 1,
    evalId: params.evalId,
    cellId: params.artifact.cell.id,
    runId: params.artifact.runId,
    headCommit: params.artifact.headCommit,
    runStatus: params.artifact.flowMetrics.runStatus,
    error: params.artifact.error ?? null,
    checksSignature: buildChecksSignature(params.artifact),
    stagesVisited: [...params.artifact.flowMetrics.stagesVisited],
    taskPromptHash: params.taskPromptHash,
    assessmentHash: params.assessmentHash,
    riskAuditHash: computeRiskAuditHash(params.artifact.riskAudit),
    judgeHarness: params.judgeHarness,
    judgeModel: params.judgeModel ?? null,
    judgeEffort: params.judgeEffort ?? null,
    createdAt: new Date().toISOString(),
    judgments: params.judgments,
  };
  atomicWriteJsonFile(cachePath, record);
}
