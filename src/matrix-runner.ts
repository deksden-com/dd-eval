import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDefaultAdapters, type EffortLevel, type HarnessAdapter, type HarnessProfile } from "@deksden-com/dd-harness";
import { createWorktree, FlowEngine, LocalCoordinator, removeWorktree, type RunRecord } from "@deksden-com/dd-flow-cli";
import {
  archiveEvalDirAsync,
  buildBenchmarkEntries,
  extractEvalArchive,
  isEvalArchivePath,
  recordBenchmarkEntriesAsync,
} from "./archive.js";
import { atomicWriteJsonFile, type SavedRunConfig } from "./job.js";
import { loadAssessmentFile, loadEvalCase, resolveHitlAnswer } from "./case-loader.js";
import { buildFailedStageJudgment, judgeStage, runGrandJudge, selectEvaluatedStages } from "./judge.js";
import { renderMarkdownReport } from "./report.js";
import { extractFlowMetrics, rankCells, summarizeCellScores } from "./scoring.js";
import type {
  AssessmentSpec,
  CellEvalArtifact,
  CellEvalReport,
  CheckDef,
  CheckResult,
  EvalCase,
  MatrixCellSpec,
  MatrixEvalReport,
} from "./types.js";

export interface JudgeTargetSpec {
  harness: string;
  model?: string;
  effort?: EffortLevel;
}

export interface BatchRejudgeOptions {
  targets: string[];
  judges: JudgeTargetSpec[];
  assessmentPath?: string;
  outDir?: string;
  updateArchive?: boolean;
  benchmarksFile?: string;
  concurrency?: number;
  providerConcurrency?: number;
  adapters?: Record<string, HarnessAdapter>;
  skipGrandJudge?: boolean;
}

export interface BatchRejudgeItemResult {
  target: string;
  evalId: string | null;
  judge: JudgeTargetSpec;
  judgeSlug: string;
  outDir: string | null;
  report: MatrixEvalReport | null;
  error: string | null;
  durationMs: number;
}

export interface BatchRejudgeResult {
  totalJobs: number;
  succeeded: number;
  failed: number;
  items: BatchRejudgeItemResult[];
}

export interface RunMatrixOptions {
  evalCase: EvalCase;
  cells: MatrixCellSpec[];
  outDir: string;
  libraryDir: string;
  judgeHarness: string;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  additionalJudges?: JudgeTargetSpec[];
  onAdditionalJudgeResult?: (item: BatchRejudgeItemResult) => void;
  effort?: EffortLevel;
  profiles?: Record<string, HarnessProfile>;
  adapters?: Record<string, HarnessAdapter>;
  concurrency?: number;
  judgeConcurrency?: number;
  maxHitlRounds?: number;
  stopAfterStage?: string;
  skipGrandJudge?: boolean;
  evalId?: string;
  runConfig?: SavedRunConfig;
  existingCreatedAt?: string;
  existingArtifacts?: CellEvalArtifact[];
  resumeInterrupted?: boolean;
}

export interface ResumeMatrixOptions {
  evalDir: string;
  profiles?: Record<string, HarnessProfile>;
  adapters?: Record<string, HarnessAdapter>;
  judgeHarness?: string;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  additionalJudges?: JudgeTargetSpec[];
  onAdditionalJudgeResult?: (item: BatchRejudgeItemResult) => void;
  effort?: EffortLevel;
  libraryDir?: string;
  concurrency?: number;
  judgeConcurrency?: number;
  stopAfterStage?: string;
  skipGrandJudge?: boolean;
}

export interface SavedEvalState {
  version: 1;
  evalId: string;
  status?: "running" | "completed" | "failed";
  caseId: string;
  caseDir: string;
  caseTier?: string | null;
  caseComplexity?: number | null;
  caseFlow?: string;
  expectedCheckCount?: number;
  expectedCells?: MatrixCellSpec[];
  runConfig?: SavedRunConfig;
  taskPrompt: string;
  createdAt: string;
  updatedAt?: string;
  artifacts: CellEvalArtifact[];
}

export interface RejudgeOptions {
  evalDir: string;
  outDir?: string;
  assessmentPath?: string;
  judgeHarness: string;
  judgeModel?: string;
  effort?: EffortLevel;
  concurrency?: number;
  adapters?: Record<string, HarnessAdapter>;
  skipGrandJudge?: boolean;
}

function makeEvalId(caseId: string): string {
  const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `eval_${caseId}_${ts}_${rand}`;
}

function runSetupCommands(cwd: string, setupCommands: string[]): void {
  for (const cmd of setupCommands) {
    const res = spawnSync(cmd, {
      cwd,
      shell: true,
      encoding: "utf8",
      timeout: 300_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (res.status !== 0 || res.error) {
      throw new Error(`Setup command failed (${cmd}): ${res.error?.message ?? res.stderr ?? res.stdout}`);
    }
  }
}

function runShellCheck(cwd: string, check: CheckDef): CheckResult {
  const t0 = Date.now();
  const res = spawnSync(check.command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: check.timeoutMs ?? 180_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  const outputTail = combined.split("\n").slice(-40).join("\n");
  return {
    name: check.name,
    command: check.command,
    ok: res.status === 0 && !res.error,
    exitCode: res.status ?? 1,
    durationMs: Date.now() - t0,
    outputTail: res.error ? `${res.error.message}\n${outputTail}`.trim() : outputTail,
  };
}

/**
 * Prepares a clean, completely isolated git clone of `repo@baseRef` for a matrix cell.
 * Strips remote & post-baseRef branch refs so candidates cannot inspect future history.
 */
function prepareIsolatedCheckout(repo: string, baseRef: string, targetDir: string, setupCommands: string[]): string {
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  execFileSync("git", ["clone", "--no-hardlinks", repo, targetDir], { stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["checkout", "--detach", baseRef], { cwd: targetDir, stdio: ["ignore", "pipe", "pipe"] });
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: targetDir, encoding: "utf8" }).trim();

  // Remove origin remote & other branch/tag refs so post-baseRef commits aren't exposed via git log origin/main
  try {
    execFileSync("git", ["remote", "remove", "origin"], { cwd: targetDir, stdio: "ignore" });
  } catch {
    // ignore
  }
  try {
    const branches = execFileSync("git", ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags"], {
      cwd: targetDir,
      encoding: "utf8",
    })
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const ref of branches) {
      execFileSync("git", ["update-ref", "-d", ref], { cwd: targetDir, stdio: "ignore" });
    }
    execFileSync("git", ["checkout", "-B", "eval-base", commit], { cwd: targetDir, stdio: "ignore" });
  } catch {
    // keep detached HEAD if ref cleanup fails
  }

  runSetupCommands(targetDir, setupCommands);
  return commit;
}

async function driveRunHitlLoop(
  engine: FlowEngine,
  coordinator: LocalCoordinator,
  runId: string,
  initialRun: RunRecord,
  evalCase: EvalCase,
  maxHitl: number,
): Promise<{ run: RunRecord; hitlError?: string }> {
  let run = initialRun;
  let hitlCount = 0;
  let hitlError: string | undefined;

  while (run.status === "waiting_human" && hitlCount < maxHitl) {
    const waitingWorks = coordinator.listWorks(runId).filter((w) => w.status === "waiting_human");
    if (waitingWorks.length === 0) break;
    let blockedApproval = false;
    for (const w of waitingWorks) {
      const resolved = resolveHitlAnswer(evalCase.hitl, w.stageId, w.question);
      if (w.requiresApproval && !resolved.approve) {
        hitlError = `Approval gate on stage "${w.stageId}" (${w.workId}) was not approved by hitl-answers.yaml`;
        blockedApproval = true;
        break;
      }
      coordinator.answerHuman(runId, w.workId, resolved.answer, resolved.approve);
    }
    if (blockedApproval) break;
    hitlCount += 1;
    run = await engine.driveRun(runId);
  }

  if (!hitlError && run.status === "waiting_human") {
    hitlError = `HITL round limit (${maxHitl}) exceeded while waiting on human input`;
  }
  return { run, hitlError };
}

function exportCellGitArtifacts(
  repoCheckoutDir: string,
  cellRoot: string,
  baseCommit: string,
  headCommit: string,
): { diffPatchPath?: string; resultBundlePath?: string } {
  if (!headCommit || !baseCommit || headCommit === baseCommit) return {};
  const diffPatchPath = path.join(cellRoot, "diff.patch");
  const resultBundlePath = path.join(cellRoot, "result.bundle");
  const fullDiff = execFileSync("git", ["diff", `${baseCommit}..${headCommit}`], {
    cwd: repoCheckoutDir,
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  fs.writeFileSync(diffPatchPath, fullDiff, "utf8");
  const bundleRef = "refs/dd-eval/result";
  execFileSync("git", ["update-ref", bundleRef, headCommit], {
    cwd: repoCheckoutDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    execFileSync("git", ["bundle", "create", resultBundlePath, `${baseCommit}..${bundleRef}`], {
      cwd: repoCheckoutDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    try {
      execFileSync("git", ["update-ref", "-d", bundleRef], { cwd: repoCheckoutDir, stdio: "ignore" });
    } catch {
      // ignore
    }
  }
  return { diffPatchPath, resultBundlePath };
}

function runCellObjectiveChecks(
  repoCheckoutDir: string,
  cellRoot: string,
  headCommit: string,
  evalCase: EvalCase,
): CheckResult[] {
  const checks: CheckResult[] = [];
  if (evalCase.checks.length === 0 || !headCommit) return checks;
  const checkWt = path.join(cellRoot, "check-wt");
  if (fs.existsSync(checkWt)) {
    try {
      removeWorktree(repoCheckoutDir, checkWt);
    } catch {
      fs.rmSync(checkWt, { recursive: true, force: true });
    }
  }
  createWorktree(repoCheckoutDir, checkWt, headCommit);
  try {
    if (evalCase.setupCommands.length > 0) {
      runSetupCommands(checkWt, evalCase.setupCommands);
    }
    for (const chk of evalCase.checks) {
      checks.push(runShellCheck(checkWt, chk));
    }
  } finally {
    removeWorktree(repoCheckoutDir, checkWt);
  }
  return checks;
}

function resetInterruptedSqliteState(runHomeDir: string, repoCheckoutDir: string): string | null {
  const dbPath = path.join(runHomeDir, "coordinator.sqlite");
  const now = new Date().toISOString();
  const db = new DatabaseSync(dbPath);
  let runId: string | null = null;
  const worktreesToClean: string[] = [];
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("BEGIN IMMEDIATE");
    try {
      const runRow = db
        .prepare("SELECT run_id, status FROM runs ORDER BY created_at DESC LIMIT 1")
        .get() as { run_id?: string; status?: string } | undefined;
      if (!runRow?.run_id) {
        db.exec("COMMIT");
        return null;
      }
      runId = String(runRow.run_id);

      const works = db
        .prepare("SELECT work_id, status, parent_work_id, depends_on_json, attempt FROM works WHERE run_id = ?")
        .all(runId) as Array<{
        work_id: string;
        status: string;
        parent_work_id: string | null;
        depends_on_json: string;
        attempt: number;
      }>;

      const parentIds = new Set(
        works.filter((w) => w.parent_work_id !== null).map((w) => String(w.parent_work_id)),
      );
      const statusById = new Map(works.map((w) => [String(w.work_id), String(w.status)]));

      let hasResetOrActiveWorks = false;
      for (const w of works) {
        if (w.status !== "done" && w.status !== "cancelled") {
          hasResetOrActiveWorks = true;
        }
        if (w.status !== "running" && w.status !== "failed") {
          continue;
        }
        const wid = String(w.work_id);
        worktreesToClean.push(wid);
        if (parentIds.has(wid)) {
          db.prepare(
            "UPDATE works SET status = 'waiting_children', host_id = NULL, lease_id = NULL, lease_until = NULL, error = NULL, updated_at = ? WHERE run_id = ? AND work_id = ?",
          ).run(now, runId, wid);
        } else {
          let deps: string[] = [];
          try {
            const parsed = JSON.parse(w.depends_on_json || "[]") as unknown;
            if (Array.isArray(parsed)) deps = parsed.map((d) => String(d));
          } catch {
            deps = [];
          }
          const hasIncompleteDep = deps.some((d) => statusById.get(d) !== "done");
          const nextStatus = hasIncompleteDep ? "pending" : "ready";
          const nextAttempt = hasIncompleteDep ? Number(w.attempt || 1) : Number(w.attempt || 1) + 1;
          db.prepare(
            "UPDATE works SET status = ?, attempt = ?, host_id = NULL, lease_id = NULL, lease_until = NULL, error = NULL, updated_at = ? WHERE run_id = ? AND work_id = ?",
          ).run(nextStatus, nextAttempt, now, runId, wid);
        }
      }

      // Refresh ready / waiting_children timestamps so pause duration does not trip pickup_timeout_exceeded
      db.prepare(
        "UPDATE works SET updated_at = ? WHERE run_id = ? AND status IN ('ready', 'waiting_children')",
      ).run(now, runId);

      if (hasResetOrActiveWorks || runRow.status !== "completed") {
        db.prepare("UPDATE runs SET status = 'running', updated_at = ? WHERE run_id = ?").run(now, runId);
      }

      db.prepare("UPDATE sessions SET status = 'idle', current_work_id = NULL, updated_at = ? WHERE status = 'busy'").run(
        now,
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  } finally {
    db.close();
  }

  if (runId && worktreesToClean.length > 0) {
    const wtRoot = path.join(runHomeDir, "worktrees", runId);
    if (fs.existsSync(wtRoot)) {
      for (const wid of worktreesToClean) {
        for (const entry of fs.readdirSync(wtRoot)) {
          if (entry === wid || entry.startsWith(`${wid}-`)) {
            fs.rmSync(path.join(wtRoot, entry), { recursive: true, force: true });
          }
        }
      }
    }
  }
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: repoCheckoutDir, stdio: "ignore" });
  } catch {
    // ignore
  }
  return runId;
}

async function runSubjectCell(
  cell: MatrixCellSpec,
  opts: RunMatrixOptions,
  adapters: Record<string, HarnessAdapter>,
  profile?: HarnessProfile,
): Promise<CellEvalArtifact> {
  const cellRoot = path.join(opts.outDir, "cells", cell.id);
  const runHomeDir = path.join(cellRoot, "flow-home");
  const repoCheckoutDir = path.join(cellRoot, "repo");
  fs.mkdirSync(runHomeDir, { recursive: true });

  const t0 = Date.now();
  let coordinator: LocalCoordinator | null = null;
  let baseCommit = "";
  let headCommit = "";
  let runId = "";

  try {
    baseCommit = prepareIsolatedCheckout(
      opts.evalCase.repo,
      opts.evalCase.baseRef,
      repoCheckoutDir,
      opts.evalCase.setupCommands,
    );
    headCommit = baseCommit;

    const dbPath = path.join(runHomeDir, "coordinator.sqlite");
    coordinator = new LocalCoordinator(dbPath);
    const engine = new FlowEngine({
      homeDir: runHomeDir,
      coordinator,
      adapters,
      defaultHarness: profile?.harness ?? cell.harness,
      defaultModel: profile?.model ?? cell.model,
      defaultEffort: cell.effort ?? profile?.effort ?? opts.effort,
      profile,
      libraryDir: opts.libraryDir,
      concurrency: 4,
    });

    const stopAfterStage = opts.stopAfterStage ?? opts.evalCase.stopAfterStage;
    const flowRef = cell.flow ?? opts.evalCase.flow;

    const started = await engine.startFlow({
      flowRef,
      repoRoot: repoCheckoutDir,
      taskPrompt: opts.evalCase.taskPrompt,
      initialState: opts.evalCase.initialState,
      profileName: profile?.name,
      stopAfterStage,
    });
    runId = started.run.runId;

    const { run, hitlError } = await driveRunHitlLoop(
      engine,
      coordinator,
      runId,
      started.run,
      opts.evalCase,
      opts.maxHitlRounds ?? 8,
    );

    headCommit = run.headCommit;
    const flowMetrics = extractFlowMetrics(coordinator, runId, Date.now() - t0);
    const { diffPatchPath, resultBundlePath } = exportCellGitArtifacts(
      repoCheckoutDir,
      cellRoot,
      baseCommit,
      headCommit,
    );
    const checks =
      !hitlError && run.status === "completed"
        ? runCellObjectiveChecks(repoCheckoutDir, cellRoot, headCommit, opts.evalCase)
        : [];

    return {
      cell,
      caseId: opts.evalCase.id,
      runId,
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      diffPatchPath,
      resultBundlePath,
      baseCommit,
      headCommit,
      flowMetrics,
      checks,
      error: hitlError,
    };
  } catch (err) {
    const cellError = err instanceof Error ? err.message : String(err);
    const flowMetrics =
      coordinator && runId
        ? extractFlowMetrics(coordinator, runId, Date.now() - t0)
        : {
            runId: "unregistered",
            runStatus: "failed",
            stagesVisited: [],
            totalWorks: 0,
            repairRounds: 0,
            hitlTurns: 0,
            durationMs: Date.now() - t0,
            usage: null,
          };
    return {
      cell,
      caseId: opts.evalCase.id,
      runId: runId || "unregistered",
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      baseCommit,
      headCommit,
      flowMetrics,
      checks: [],
      error: cellError,
    };
  } finally {
    coordinator?.close();
  }
}

async function resumeSubjectCell(
  cell: MatrixCellSpec,
  opts: RunMatrixOptions,
  adapters: Record<string, HarnessAdapter>,
  profile?: HarnessProfile,
  prior?: CellEvalArtifact,
): Promise<CellEvalArtifact> {
  const cellRoot = path.join(opts.outDir, "cells", cell.id);
  const runHomeDir = path.join(cellRoot, "flow-home");
  const repoCheckoutDir = path.join(cellRoot, "repo");
  const dbPath = path.join(runHomeDir, "coordinator.sqlite");

  if (!fs.existsSync(dbPath) || !fs.existsSync(repoCheckoutDir)) {
    fs.rmSync(cellRoot, { recursive: true, force: true });
    return runSubjectCell(cell, opts, adapters, profile);
  }

  const t0 = Date.now();
  let coordinator: LocalCoordinator | null = null;
  let runId = prior?.runId ?? "";
  let baseCommit = prior?.baseCommit ?? "";
  let headCommit = prior?.headCommit ?? "";

  try {
    const recoveredRunId = resetInterruptedSqliteState(runHomeDir, repoCheckoutDir);
    if (!recoveredRunId) {
      fs.rmSync(cellRoot, { recursive: true, force: true });
      return runSubjectCell(cell, opts, adapters, profile);
    }
    runId = recoveredRunId;
    coordinator = new LocalCoordinator(dbPath);
    const existingRun = coordinator.getRun(runId);
    if (!existingRun) {
      coordinator.close();
      coordinator = null;
      fs.rmSync(cellRoot, { recursive: true, force: true });
      return runSubjectCell(cell, opts, adapters, profile);
    }
    baseCommit = existingRun.baseCommit;
    headCommit = existingRun.headCommit;

    const engine = new FlowEngine({
      homeDir: runHomeDir,
      coordinator,
      adapters,
      localRepoRoot: repoCheckoutDir,
      defaultHarness: profile?.harness ?? cell.harness,
      defaultModel: profile?.model ?? cell.model,
      defaultEffort: cell.effort ?? profile?.effort ?? opts.effort,
      profile,
      libraryDir: opts.libraryDir,
      concurrency: 4,
    });

    const { run, hitlError } =
      existingRun.status === "completed"
        ? { run: existingRun, hitlError: undefined }
        : await (async () => {
            const driven = await engine.driveRun(runId);
            return driveRunHitlLoop(
              engine,
              coordinator!,
              runId,
              driven,
              opts.evalCase,
              opts.maxHitlRounds ?? 8,
            );
          })();

    headCommit = run.headCommit;
    const totalMs = (prior?.flowMetrics.durationMs ?? 0) + (Date.now() - t0);
    const flowMetrics = extractFlowMetrics(coordinator, runId, totalMs);
    const { diffPatchPath, resultBundlePath } = exportCellGitArtifacts(
      repoCheckoutDir,
      cellRoot,
      baseCommit,
      headCommit,
    );
    const checks =
      !hitlError && run.status === "completed"
        ? runCellObjectiveChecks(repoCheckoutDir, cellRoot, headCommit, opts.evalCase)
        : [];

    return {
      cell,
      caseId: opts.evalCase.id,
      runId,
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      diffPatchPath,
      resultBundlePath,
      baseCommit,
      headCommit,
      flowMetrics,
      checks,
      error: hitlError,
    };
  } catch (err) {
    const cellError = err instanceof Error ? err.message : String(err);
    const totalMs = (prior?.flowMetrics.durationMs ?? 0) + (Date.now() - t0);
    const flowMetrics =
      coordinator && runId
        ? extractFlowMetrics(coordinator, runId, totalMs)
        : {
            runId: runId || "unregistered",
            runStatus: "failed",
            stagesVisited: prior?.flowMetrics.stagesVisited ?? [],
            totalWorks: prior?.flowMetrics.totalWorks ?? 0,
            repairRounds: prior?.flowMetrics.repairRounds ?? 0,
            hitlTurns: prior?.flowMetrics.hitlTurns ?? 0,
            durationMs: totalMs,
            usage: prior?.flowMetrics.usage ?? null,
          };
    return {
      cell,
      caseId: opts.evalCase.id,
      runId: runId || "unregistered",
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      baseCommit,
      headCommit,
      flowMetrics,
      checks: [],
      error: cellError,
    };
  } finally {
    coordinator?.close();
  }
}

async function judgeStageWithRetry(params: {
  adapter: HarnessAdapter;
  model?: string;
  effort?: EffortLevel;
  spec: AssessmentSpec["scopes"][string];
  artifact: CellEvalArtifact;
  taskPrompt: string;
}): Promise<CellEvalReport["judgments"][string]> {
  try {
    return await judgeStage(params);
  } catch (firstErr) {
    // Retry once on transient/JSON parse errors, otherwise record a failed StageJudgment without crashing matrix
    try {
      return await judgeStage(params);
    } catch (secondErr) {
      const msg =
        secondErr instanceof Error
          ? secondErr.message
          : firstErr instanceof Error
            ? firstErr.message
            : String(secondErr);
      return buildFailedStageJudgment(params.spec, msg);
    }
  }
}

const EFFORT_LEVEL_SET = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);

export function parseJudgeSpec(raw: string, fallbackEffort?: EffortLevel): JudgeTargetSpec {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Judge spec cannot be empty");
  }
  let base = trimmed;
  let effort = fallbackEffort;
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx !== -1) {
    base = trimmed.slice(0, atIdx).trim();
    const effortRaw = trimmed.slice(atIdx + 1).trim();
    if (!EFFORT_LEVEL_SET.has(effortRaw as EffortLevel)) {
      throw new Error(`Invalid judge effort "${effortRaw}" in "${raw}": expected low | medium | high | xhigh | max`);
    }
    effort = effortRaw as EffortLevel;
  }
  const colonIdx = base.indexOf(":");
  if (colonIdx === -1) {
    if (!base) throw new Error(`Invalid judge spec "${raw}": missing harness`);
    return { harness: base, ...(effort ? { effort } : {}) };
  }
  const harness = base.slice(0, colonIdx).trim();
  const model = base.slice(colonIdx + 1).trim();
  if (!harness) {
    throw new Error(`Invalid judge spec "${raw}": missing harness`);
  }
  return {
    harness,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  };
}

export function parseJudgesSpec(raw: string, fallbackEffort?: EffortLevel): JudgeTargetSpec[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Flag --judges requires at least one judge spec");
  }
  const seen = new Set<string>();
  const specs: JudgeTargetSpec[] = [];
  for (const part of trimmed.split(",")) {
    if (!part.trim()) {
      throw new Error(`Empty judge entry in --judges "${raw}"`);
    }
    const spec = parseJudgeSpec(part, fallbackEffort);
    const key = `${spec.harness}::${spec.model ?? ""}::${spec.effort ?? ""}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate judge spec in --judges: "${part.trim()}"`);
    }
    seen.add(key);
    specs.push(spec);
  }
  return specs;
}

export function formatJudgeSlug(spec: JudgeTargetSpec): string {
  return [spec.harness, spec.model, spec.effort]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join("_")
    .replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function validatePositiveInt(raw: number, label: string): number {
  if (!Number.isInteger(raw) || raw < 1) {
    throw new RangeError(`Invalid ${label} "${raw}": must be a positive integer`);
  }
  return raw;
}

class AsyncSemaphore {
  private readonly max: number;
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(limit: number) {
    this.max = validatePositiveInt(limit, "semaphore limit");
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < this.max) {
      this.active += 1;
    } else {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

async function judgeAllCells(params: {
  evalId: string;
  caseId: string;
  caseDir: string;
  caseTier?: string | null;
  caseComplexity?: number | null;
  caseFlow?: string;
  expectedCheckCount: number;
  taskPrompt: string;
  assessment: AssessmentSpec;
  artifacts: CellEvalArtifact[];
  judgeAdapter: HarnessAdapter;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  concurrency?: number;
  semaphore?: AsyncSemaphore;
  skipGrandJudge?: boolean;
}): Promise<MatrixEvalReport> {
  const limitRaw = validatePositiveInt(params.concurrency ?? 1, "judge concurrency");
  const runWithGate = <T>(fn: () => Promise<T>): Promise<T> => (params.semaphore ? params.semaphore.run(fn) : fn());

  const stagesPerCell = params.artifacts.map((artifact) =>
    selectEvaluatedStages(params.assessment, artifact.flowMetrics.stagesVisited),
  );
  const judgmentMaps: Array<Map<string, CellEvalReport["judgments"][string]>> = params.artifacts.map(() => new Map());
  const tasks: Array<{ cellIdx: number; spec: AssessmentSpec["scopes"][string]; artifact: CellEvalArtifact }> = [];
  for (let cellIdx = 0; cellIdx < params.artifacts.length; cellIdx++) {
    const artifact = params.artifacts[cellIdx]!;
    for (const spec of stagesPerCell[cellIdx]!) {
      tasks.push({ cellIdx, spec, artifact });
    }
  }

  const limit = Math.min(limitRaw, Math.max(1, tasks.length));
  let cursor = 0;
  const workers = Array.from({ length: limit }, async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= tasks.length) return;
      const task = tasks[idx]!;
      const judgment = await runWithGate(() =>
        judgeStageWithRetry({
          adapter: params.judgeAdapter,
          model: params.judgeModel,
          effort: params.judgeEffort,
          spec: task.spec,
          artifact: task.artifact,
          taskPrompt: params.taskPrompt,
        }),
      );
      judgmentMaps[task.cellIdx]!.set(task.spec.stage, judgment);
    }
  });
  await Promise.all(workers);

  const cellReports: CellEvalReport[] = params.artifacts.map((artifact, cellIdx) => {
    const map = judgmentMaps[cellIdx]!;
    const judgments: Record<string, CellEvalReport["judgments"][string]> = {};
    for (const spec of stagesPerCell[cellIdx]!) {
      const judged = map.get(spec.stage);
      if (judged) judgments[spec.stage] = judged;
    }
    const summary = summarizeCellScores(judgments, {
      error: artifact.error,
      runStatus: artifact.flowMetrics.runStatus,
    });
    const allChecksPassed =
      !artifact.error &&
      artifact.flowMetrics.runStatus === "completed" &&
      artifact.checks.length >= params.expectedCheckCount &&
      artifact.checks.every((c) => c.ok);

    return {
      ...artifact,
      judgments,
      overallOutcomeScore: summary.overallOutcomeScore,
      overallFlowScore: summary.overallFlowScore,
      combinedScore: summary.combinedScore,
      allChecksPassed,
      allEssentialPassed: summary.allEssentialPassed,
    };
  });

  const ranking = rankCells(cellReports);
  const grandJudgeSummary = params.skipGrandJudge
    ? null
    : await runWithGate(() =>
        runGrandJudge({
          adapter: params.judgeAdapter,
          model: params.judgeModel,
          effort: params.judgeEffort,
          caseId: params.caseId,
          cells: cellReports,
        }),
      );

  return {
    evalId: params.evalId,
    caseId: params.caseId,
    caseDir: params.caseDir,
    ...(params.caseTier !== undefined ? { caseTier: params.caseTier } : {}),
    ...(params.caseComplexity !== undefined ? { caseComplexity: params.caseComplexity } : {}),
    ...(params.caseFlow !== undefined ? { caseFlow: params.caseFlow } : {}),
    createdAt: new Date().toISOString(),
    judgeHarness: params.judgeAdapter.name,
    judgeModel: params.judgeModel ?? null,
    cells: cellReports,
    ranking,
    grandJudgeSummary,
  };
}

function writeReportFiles(outDir: string, report: MatrixEvalReport): void {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(outDir, "report.md"), renderMarkdownReport(report), "utf8");
}

/**
 * Executes a full matrix evaluation (`Model × Harness × Flow`) over dd-flow-cli's Work Pool,
 * runs objective product checks, runs read-only Judge + Grand Judge, and writes report.json + report.md.
 */
async function assertJudgePreflightAuth(judgeAdapter: HarnessAdapter, judgeHarness: string): Promise<void> {
  if (!judgeAdapter.preflightAuth) return;
  const authProbe = await judgeAdapter.preflightAuth();
  if (!authProbe.ok) {
    throw new Error(`Judge "${judgeHarness}" preflight failed: ${authProbe.error ?? "not authenticated"}`);
  }
}

export async function runMatrixEval(opts: RunMatrixOptions): Promise<MatrixEvalReport> {
  const adapters = opts.adapters ?? createDefaultAdapters({ codex: { bypassSandbox: true }, appServer: { bypassSandbox: true } });
  const judgeAdapter = adapters[opts.judgeHarness];
  if (!judgeAdapter) {
    throw new Error(`Judge harness "${opts.judgeHarness}" is not registered (available: ${Object.keys(adapters).join(", ")})`);
  }

  const rawConc = opts.concurrency ?? opts.cells.length;
  const limit = Math.min(validatePositiveInt(rawConc, "concurrency"), Math.max(1, opts.cells.length));
  if (opts.judgeConcurrency !== undefined) {
    validatePositiveInt(opts.judgeConcurrency, "judge concurrency");
  }

  const additionalJudges = opts.additionalJudges ?? [];
  const allJudgeSpecs: JudgeTargetSpec[] = [
    { harness: opts.judgeHarness, model: opts.judgeModel, effort: opts.judgeEffort },
    ...additionalJudges,
  ];
  const uniqueSlugs = new Set<string>();
  const uniqueHarnesses = new Set<string>();
  for (const jSpec of allJudgeSpecs) {
    const slug = formatJudgeSlug(jSpec);
    if (uniqueSlugs.has(slug)) {
      throw new Error(`Duplicate judge slug "${slug}" across primary and additional judges`);
    }
    uniqueSlugs.add(slug);
    if (!adapters[jSpec.harness]) {
      throw new Error(`Judge harness "${jSpec.harness}" is not registered (available: ${Object.keys(adapters).join(", ")})`);
    }
    uniqueHarnesses.add(jSpec.harness);
  }
  for (const h of uniqueHarnesses) {
    await assertJudgePreflightAuth(adapters[h]!, h);
  }

  const resolvedCells = opts.cells.map((cell) => {
    if (!cell.profileName) return { cell, profile: undefined };
    const profile = opts.profiles?.[cell.profileName];
    if (!profile) {
      const avail = opts.profiles && Object.keys(opts.profiles).length > 0 ? Object.keys(opts.profiles).join(", ") : "(none loaded)";
      throw new Error(`Harness profile "${cell.profileName}" for matrix cell "${cell.label}" not found (available: ${avail})`);
    }
    return {
      cell: {
        ...cell,
        harness: profile.harness,
        model: profile.model,
        effort: profile.effort ?? opts.effort,
      },
      profile,
    };
  });

  const evalId = opts.evalId ?? makeEvalId(opts.evalCase.id);
  const statePath = path.join(opts.outDir, "eval-state.json");
  const createdAt = opts.existingCreatedAt ?? new Date().toISOString();
  fs.mkdirSync(opts.outDir, { recursive: true });

  const existingById = new Map(
    (opts.existingArtifacts ?? []).map((a) => [a.cell.id, a]),
  );
  const artifacts: Array<CellEvalArtifact | undefined> = resolvedCells.map((entry) => {
    if (!opts.resumeInterrupted) return undefined;
    const prev = existingById.get(entry.cell.id);
    if (prev && !prev.error && prev.flowMetrics.runStatus === "completed") {
      return prev;
    }
    return undefined;
  });

  const expectedCells = resolvedCells.map((e) => e.cell);
  const checkpointState = (status: "running" | "completed" | "failed"): void => {
    const snapshot: SavedEvalState = {
      version: 1,
      evalId,
      status,
      caseId: opts.evalCase.id,
      caseDir: opts.evalCase.caseDir,
      caseTier: opts.evalCase.tier ?? null,
      caseComplexity: opts.evalCase.complexity ?? null,
      caseFlow: opts.evalCase.flow,
      expectedCheckCount: opts.evalCase.checks.length,
      expectedCells,
      ...(opts.runConfig ? { runConfig: opts.runConfig } : {}),
      taskPrompt: opts.evalCase.taskPrompt,
      createdAt,
      updatedAt: new Date().toISOString(),
      artifacts: artifacts.filter((a): a is CellEvalArtifact => Boolean(a)),
    };
    atomicWriteJsonFile(statePath, snapshot);
  };

  checkpointState("running");
  let cursor = 0;
  let anyCellExecuted = false;

  const workers = Array.from({ length: limit }, async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= resolvedCells.length) return;
      const entry = resolvedCells[idx]!;
      const alreadyDone = artifacts[idx];
      if (alreadyDone) {
        if (alreadyDone.checks.length < opts.evalCase.checks.length && alreadyDone.headCommit) {
          anyCellExecuted = true;
          const cellRoot = path.join(opts.outDir, "cells", entry.cell.id);
          const checkRepoDir = fs.existsSync(alreadyDone.repoCheckoutDir)
            ? alreadyDone.repoCheckoutDir
            : path.join(cellRoot, "repo");
          try {
            const checks = runCellObjectiveChecks(
              checkRepoDir,
              cellRoot,
              alreadyDone.headCommit,
              opts.evalCase,
            );
            artifacts[idx] = { ...alreadyDone, checks };
          } catch (err) {
            artifacts[idx] = {
              ...alreadyDone,
              checks: [],
              error: err instanceof Error ? err.message : String(err),
            };
          }
          checkpointState("running");
        }
        continue;
      }
      anyCellExecuted = true;
      const prior = opts.resumeInterrupted ? existingById.get(entry.cell.id) : undefined;
      artifacts[idx] = opts.resumeInterrupted
        ? await resumeSubjectCell(entry.cell, opts, adapters, entry.profile, prior)
        : await runSubjectCell(entry.cell, opts, adapters, entry.profile);
      checkpointState("running");
    }
  });
  await Promise.all(workers);

  const completedArtifacts = artifacts.filter((a): a is CellEvalArtifact => Boolean(a));
  const anySubjectFailed = completedArtifacts.some((a) => Boolean(a.error) || a.flowMetrics.runStatus !== "completed");
  checkpointState(anySubjectFailed ? "failed" : "completed");

  const judgeConc = opts.judgeConcurrency ?? 1;
  const semaphores = new Map<string, AsyncSemaphore>();
  for (const jSpec of allJudgeSpecs) {
    if (!semaphores.has(jSpec.harness)) {
      semaphores.set(jSpec.harness, new AsyncSemaphore(judgeConc));
    }
  }

  const isExistingReportValid = (
    reportDir: string,
    harness: string,
    model?: string,
  ): MatrixEvalReport | null => {
    if (!opts.resumeInterrupted || anyCellExecuted) return null;
    const rp = path.join(reportDir, "report.json");
    if (!fs.existsSync(rp)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(rp, "utf8")) as MatrixEvalReport;
      if (parsed.evalId !== evalId || parsed.judgeHarness !== harness) return null;
      if ((parsed.judgeModel ?? undefined) !== (model ?? undefined)) return null;
      if (opts.skipGrandJudge && parsed.grandJudgeSummary !== null) return null;
      if (!opts.skipGrandJudge && parsed.grandJudgeSummary === null && completedArtifacts.length > 0) return null;
      if (completedArtifacts.length !== parsed.cells.length) return null;
      const existingByCell = new Map(parsed.cells.map((c) => [c.cell.id, c]));
      for (const a of completedArtifacts) {
        const prevCell = existingByCell.get(a.cell.id);
        if (!prevCell) return null;
        if (prevCell.runId !== a.runId) return null;
        if (prevCell.headCommit !== a.headCommit) return null;
        if (prevCell.flowMetrics.runStatus !== a.flowMetrics.runStatus) return null;
        if (prevCell.flowMetrics.totalWorks !== a.flowMetrics.totalWorks) return null;
        if (prevCell.checks.length !== a.checks.length) return null;
        if ((prevCell.error ?? undefined) !== (a.error ?? undefined)) return null;
      }
      return parsed;
    } catch {
      return null;
    }
  };

  const reusedPrimary = isExistingReportValid(opts.outDir, opts.judgeHarness, opts.judgeModel);
  const primaryPromise = reusedPrimary
    ? Promise.resolve(reusedPrimary)
    : judgeAllCells({
        evalId,
        caseId: opts.evalCase.id,
        caseDir: opts.evalCase.caseDir,
        caseTier: opts.evalCase.tier ?? null,
        caseComplexity: opts.evalCase.complexity ?? null,
        caseFlow: opts.evalCase.flow,
        expectedCheckCount: opts.evalCase.checks.length,
        taskPrompt: opts.evalCase.taskPrompt,
        assessment: opts.evalCase.assessment,
        artifacts: completedArtifacts,
        judgeAdapter,
        judgeModel: opts.judgeModel,
        judgeEffort: opts.judgeEffort,
        concurrency: judgeConc,
        semaphore: semaphores.get(opts.judgeHarness),
        skipGrandJudge: opts.skipGrandJudge,
      }).then((rep) => {
        writeReportFiles(opts.outDir, rep);
        return rep;
      });

  const additionalPromises = additionalJudges.map(async (jSpec) => {
    const t0 = Date.now();
    const slug = formatJudgeSlug(jSpec);
    const judgeOutDir = path.join(opts.outDir, "reports", slug);
    const reusedExtra = isExistingReportValid(judgeOutDir, jSpec.harness, jSpec.model);
    if (reusedExtra) {
      opts.onAdditionalJudgeResult?.({
        target: opts.outDir,
        evalId: reusedExtra.evalId,
        judge: jSpec,
        judgeSlug: slug,
        outDir: judgeOutDir,
        report: reusedExtra,
        error: null,
        durationMs: 0,
      });
      return;
    }
    try {
      const rep = await judgeAllCells({
        evalId,
        caseId: opts.evalCase.id,
        caseDir: opts.evalCase.caseDir,
        caseTier: opts.evalCase.tier ?? null,
        caseComplexity: opts.evalCase.complexity ?? null,
        caseFlow: opts.evalCase.flow,
        expectedCheckCount: opts.evalCase.checks.length,
        taskPrompt: opts.evalCase.taskPrompt,
        assessment: opts.evalCase.assessment,
        artifacts: completedArtifacts,
        judgeAdapter: adapters[jSpec.harness]!,
        judgeModel: jSpec.model,
        judgeEffort: jSpec.effort,
        concurrency: judgeConc,
        semaphore: semaphores.get(jSpec.harness),
        skipGrandJudge: opts.skipGrandJudge,
      });
      writeReportFiles(judgeOutDir, rep);
      opts.onAdditionalJudgeResult?.({
        target: opts.outDir,
        evalId: rep.evalId,
        judge: jSpec,
        judgeSlug: slug,
        outDir: judgeOutDir,
        report: rep,
        error: null,
        durationMs: Date.now() - t0,
      });
    } catch (err) {
      opts.onAdditionalJudgeResult?.({
        target: opts.outDir,
        evalId,
        judge: jSpec,
        judgeSlug: slug,
        outDir: judgeOutDir,
        report: null,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - t0,
      });
    }
  });

  const settled = await Promise.allSettled([primaryPromise, ...additionalPromises]);
  const primarySettled = settled[0]!;
  if (primarySettled.status === "rejected") {
    throw primarySettled.reason;
  }
  return primarySettled.value;
}

export async function resumeMatrixEval(opts: ResumeMatrixOptions): Promise<{
  evalCase: EvalCase;
  savedConfig?: SavedRunConfig;
  report: MatrixEvalReport;
}> {
  const evalDir = path.resolve(opts.evalDir);
  const statePath = path.join(evalDir, "eval-state.json");
  if (!fs.existsSync(statePath)) {
    throw new Error(`Missing eval-state.json in ${evalDir}`);
  }
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8")) as SavedEvalState;
  const evalCase = loadEvalCase(saved.caseDir);
  const cells: MatrixCellSpec[] =
    Array.isArray(saved.expectedCells) && saved.expectedCells.length > 0
      ? saved.expectedCells
      : saved.artifacts.map((a) => a.cell);
  if (cells.length === 0) {
    throw new Error(`Cannot resume ${evalDir}: no expectedCells or artifacts recorded in eval-state.json`);
  }

  const savedCfg = saved.runConfig;
  let judgeHarness = opts.judgeHarness;
  let judgeModel = opts.judgeModel;
  let judgeEffort = opts.judgeEffort;
  let additionalJudges = opts.additionalJudges;

  if (!judgeHarness && savedCfg?.judgesSpec) {
    const parsed = parseJudgesSpec(savedCfg.judgesSpec);
    judgeHarness = parsed[0]!.harness;
    judgeModel = parsed[0]!.model;
    judgeEffort = parsed[0]!.effort;
    if (!additionalJudges && parsed.length > 1) {
      additionalJudges = parsed.slice(1);
    }
  } else if (!judgeHarness && savedCfg?.judgeSpec) {
    const parsed = parseJudgeSpec(savedCfg.judgeSpec);
    judgeHarness = parsed.harness;
    judgeModel = parsed.model;
    judgeEffort = parsed.effort;
  }

  const report = await runMatrixEval({
    evalCase,
    cells,
    outDir: evalDir,
    evalId: saved.evalId,
    runConfig: savedCfg,
    existingCreatedAt: saved.createdAt,
    existingArtifacts: saved.artifacts,
    resumeInterrupted: true,
    libraryDir: opts.libraryDir ?? savedCfg?.libraryDir ?? path.resolve(evalDir),
    judgeHarness: judgeHarness ?? "claude",
    judgeModel,
    judgeEffort,
    additionalJudges,
    onAdditionalJudgeResult: opts.onAdditionalJudgeResult,
    effort: opts.effort ?? savedCfg?.effort,
    profiles: opts.profiles,
    adapters: opts.adapters,
    concurrency: opts.concurrency ?? savedCfg?.concurrency,
    judgeConcurrency: opts.judgeConcurrency ?? savedCfg?.judgeConcurrency,
    stopAfterStage: opts.stopAfterStage ?? savedCfg?.stopAfterStage,
    skipGrandJudge: opts.skipGrandJudge ?? savedCfg?.skipGrandJudge,
  });

  return { evalCase, savedConfig: savedCfg, report };
}

/**
 * Re-runs ONLY the read-only Judge + Grand Judge against previously saved cell artifacts
 * (zero re-execution of subject flows — handles moved evalDir via relative cell fallback).
 */
function loadEvalCaseOptionalRepo(caseDir: string): string | undefined {
  try {
    return loadEvalCase(caseDir).repo;
  } catch {
    return undefined;
  }
}

async function rejudgeEvalDirInternal(
  opts: RejudgeOptions & { semaphore?: AsyncSemaphore; skipPreflight?: boolean; writeDiskReport?: boolean },
): Promise<MatrixEvalReport> {
  if (opts.concurrency !== undefined) {
    validatePositiveInt(opts.concurrency, "judge concurrency");
  }
  const evalDir = path.resolve(opts.evalDir);
  const statePath = path.join(evalDir, "eval-state.json");
  if (!fs.existsSync(statePath)) {
    throw new Error(`Missing eval-state.json in ${evalDir}`);
  }
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8")) as SavedEvalState;
  const adapters = opts.adapters ?? createDefaultAdapters({ codex: { bypassSandbox: true }, appServer: { bypassSandbox: true } });
  const judgeAdapter = adapters[opts.judgeHarness];
  if (!judgeAdapter) {
    throw new Error(`Judge harness "${opts.judgeHarness}" is not registered`);
  }
  if (!opts.skipPreflight) {
    await assertJudgePreflightAuth(judgeAdapter, opts.judgeHarness);
  }

  const assessmentPath = opts.assessmentPath
    ? path.resolve(opts.assessmentPath)
    : path.join(saved.caseDir, "assessment.yaml");
  const assessment = loadAssessmentFile(assessmentPath, saved.caseId);

  // Prefer paths inside the target evalDir (critical for extracted archives & moved dirs) over stored host paths
  const relocatedArtifacts = saved.artifacts.map((a) => {
    const cellRoot = path.join(evalDir, "cells", a.cell.id);
    const localFlowHome = path.join(cellRoot, "flow-home");
    const localRepo = path.join(cellRoot, "repo");
    const localDiffPatch = path.join(cellRoot, "diff.patch");
    const localResultBundle = path.join(cellRoot, "result.bundle");
    const repoFallback = a.repoSource ?? (fs.existsSync(saved.caseDir) ? loadEvalCaseOptionalRepo(saved.caseDir) : undefined);
    return {
      ...a,
      runHomeDir: fs.existsSync(localFlowHome) ? localFlowHome : fs.existsSync(a.runHomeDir) ? a.runHomeDir : localFlowHome,
      repoCheckoutDir: fs.existsSync(localRepo) ? localRepo : fs.existsSync(a.repoCheckoutDir) ? a.repoCheckoutDir : localRepo,
      repoSource: a.repoSource ?? repoFallback,
      diffPatchPath: fs.existsSync(localDiffPatch)
        ? localDiffPatch
        : a.diffPatchPath && fs.existsSync(a.diffPatchPath)
          ? a.diffPatchPath
          : undefined,
      resultBundlePath: fs.existsSync(localResultBundle)
        ? localResultBundle
        : a.resultBundlePath && fs.existsSync(a.resultBundlePath)
          ? a.resultBundlePath
          : undefined,
    };
  });

  const report = await judgeAllCells({
    evalId: saved.evalId,
    caseId: saved.caseId,
    caseDir: saved.caseDir,
    caseTier: saved.caseTier,
    caseComplexity: saved.caseComplexity,
    caseFlow: saved.caseFlow,
    expectedCheckCount: saved.expectedCheckCount ?? 0,
    taskPrompt: saved.taskPrompt,
    assessment,
    artifacts: relocatedArtifacts,
    judgeAdapter,
    judgeModel: opts.judgeModel,
    judgeEffort: opts.effort,
    concurrency: opts.concurrency,
    semaphore: opts.semaphore,
    skipGrandJudge: opts.skipGrandJudge,
  });

  if (opts.writeDiskReport !== false) {
    const reportDestDir = opts.outDir ? path.resolve(opts.outDir) : evalDir;
    writeReportFiles(reportDestDir, report);
  }
  return report;
}

export async function rejudgeMatrixEval(opts: RejudgeOptions): Promise<MatrixEvalReport> {
  return rejudgeEvalDirInternal(opts);
}

function stripArchiveExtension(name: string): string {
  return name.replace(/\.(tar\.zst|tzst|tar\.gz|tgz)$/i, "");
}

function buildUniqueTargetSlugs(targets: string[]): string[] {
  const used = new Set<string>();
  return targets.map((t) => {
    const rawBase = stripArchiveExtension(path.basename(path.resolve(t)));
    const safeBase = (rawBase || "target").replace(/[^a-zA-Z0-9._-]+/g, "_");
    let candidate = safeBase;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${safeBase}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  });
}

export function assertDistinctBenchmarkJudgeKeys(judges: JudgeTargetSpec[]): void {
  const seen = new Set<string>();
  for (const j of judges) {
    const bmKey = `${j.harness}:${j.model ?? ""}`;
    if (seen.has(bmKey)) {
      throw new Error(
        `Multiple judges share benchmark key "${j.harness}${j.model ? `:${j.model}` : ""}" (differing only by effort), which would collide in --benchmarks-file`,
      );
    }
    seen.add(bmKey);
  }
}

function resolveBatchItemOutDir(params: {
  baseOutDir?: string;
  target: string;
  targetSlug: string;
  judgeSlug: string;
  isArchive: boolean;
  totalTargets: number;
  totalJudges: number;
}): string | undefined {
  if (params.baseOutDir) {
    const root = path.resolve(params.baseOutDir);
    if (params.totalTargets === 1 && params.totalJudges === 1) return root;
    if (params.totalTargets === 1) return path.join(root, params.judgeSlug);
    if (params.totalJudges === 1) return path.join(root, params.targetSlug);
    return path.join(root, params.judgeSlug, params.targetSlug);
  }
  if (!params.isArchive) {
    if (params.totalJudges === 1) return path.resolve(params.target);
    return path.join(path.resolve(params.target), "reports", params.judgeSlug);
  }
  return undefined;
}

function loadEvalCaseOptionalForBenchmarks(caseDir: string): EvalCase | null {
  try {
    return loadEvalCase(caseDir);
  } catch {
    return null;
  }
}

/**
 * Concurrently executes rejudge across one or more targets (directories or `.tar.zst`/`.tar.gz` archives)
 * and one or more independent judges. Runs different judge harnesses in parallel, bounds per-provider
 * concurrency via semaphores, isolates outputs so input archives stay immutable by default, and writes
 * shared `--benchmarks-file` entries safely under a cross-process lease lock.
 */
export async function rejudgeBatch(opts: BatchRejudgeOptions): Promise<BatchRejudgeResult> {
  if (opts.targets.length === 0) {
    throw new Error("rejudgeBatch requires at least one target");
  }
  if (opts.judges.length === 0) {
    throw new Error("rejudgeBatch requires at least one judge");
  }
  if (opts.updateArchive && opts.judges.length > 1) {
    throw new Error("Cannot combine --update-archive with multiple judges (use --out <dir> instead)");
  }
  if (opts.concurrency !== undefined) {
    validatePositiveInt(opts.concurrency, "concurrency");
  }
  if (opts.providerConcurrency !== undefined) {
    validatePositiveInt(opts.providerConcurrency, "provider concurrency");
  }
  if (opts.benchmarksFile) {
    assertDistinctBenchmarkJudgeKeys(opts.judges);
  }

  const dedupedTargets: string[] = [];
  const seenTargets = new Set<string>();
  for (const t of opts.targets) {
    const resolved = path.resolve(t);
    if (!seenTargets.has(resolved)) {
      seenTargets.add(resolved);
      dedupedTargets.push(t);
    }
  }

  const judgeSlugs = opts.judges.map((j) => formatJudgeSlug(j));
  if (new Set(judgeSlugs).size !== judgeSlugs.length) {
    throw new Error("Duplicate judge slugs in batch judges list");
  }

  const adapters = opts.adapters ?? createDefaultAdapters({ codex: { bypassSandbox: true }, appServer: { bypassSandbox: true } });
  const uniqueHarnesses = new Set<string>();
  for (const judge of opts.judges) {
    if (!adapters[judge.harness]) {
      throw new Error(`Judge harness "${judge.harness}" is not registered (available: ${Object.keys(adapters).join(", ")})`);
    }
    uniqueHarnesses.add(judge.harness);
  }
  for (const harness of uniqueHarnesses) {
    await assertJudgePreflightAuth(adapters[harness]!, harness);
  }

  const targetLimit = opts.concurrency ?? opts.providerConcurrency ?? 1;
  const providerLimit = opts.providerConcurrency ?? opts.concurrency ?? 1;
  const targetPoolLimit = Math.min(targetLimit, Math.max(1, dedupedTargets.length));
  const semaphores = new Map<string, AsyncSemaphore>();
  for (const harness of uniqueHarnesses) {
    semaphores.set(harness, new AsyncSemaphore(providerLimit));
  }

  const targetSlugs = buildUniqueTargetSlugs(dedupedTargets);
  const targetStates = dedupedTargets.map((rawTarget, tIdx) => {
    const resolved = path.resolve(rawTarget);
    const isArchive = isEvalArchivePath(resolved);
    let extractedPromise: Promise<{ evalDir: string; cleanup: () => void } | null> | null = null;
    let remainingJudges = opts.judges.length;
    return {
      target: rawTarget,
      resolved,
      targetSlug: targetSlugs[tIdx]!,
      isArchive,
      acquireWorkspace(): Promise<{ evalDir: string } | null> {
        if (!isArchive) {
          return Promise.resolve({ evalDir: resolved });
        }
        if (!extractedPromise) {
          extractedPromise = Promise.resolve().then(() => extractEvalArchive(resolved));
        }
        return extractedPromise;
      },
      async releaseWorkspace(): Promise<void> {
        remainingJudges -= 1;
        if (remainingJudges <= 0 && extractedPromise) {
          try {
            const ext = await extractedPromise;
            ext?.cleanup();
          } catch {
            // already failed during extraction
          }
        }
      },
    };
  });

  const results: BatchRejudgeItemResult[] = new Array<BatchRejudgeItemResult>(
    dedupedTargets.length * opts.judges.length,
  );
  const benchmarksPath = opts.benchmarksFile ? path.resolve(opts.benchmarksFile) : undefined;

  await Promise.all(
    opts.judges.map(async (judge, jIdx) => {
      const judgeSlug = judgeSlugs[jIdx]!;
      const harnessSem = semaphores.get(judge.harness)!;
      let cursor = 0;

      const workers = Array.from({ length: targetPoolLimit }, async () => {
        for (;;) {
          const tIdx = cursor++;
          if (tIdx >= targetStates.length) return;
          const tState = targetStates[tIdx]!;
          const resultIdx = tIdx * opts.judges.length + jIdx;
          const t0 = Date.now();
          const itemOutDir = resolveBatchItemOutDir({
            baseOutDir: opts.outDir,
            target: tState.resolved,
            targetSlug: tState.targetSlug,
            judgeSlug,
            isArchive: tState.isArchive,
            totalTargets: dedupedTargets.length,
            totalJudges: opts.judges.length,
          });

          try {
            const ws = await tState.acquireWorkspace();
            const evalDir = ws?.evalDir ?? tState.resolved;
            const shouldUpdateArchive = Boolean(opts.updateArchive && tState.isArchive);
            const writeDiskReport = Boolean(itemOutDir || !tState.isArchive);
            const report = await rejudgeEvalDirInternal({
              evalDir,
              outDir: itemOutDir,
              assessmentPath: opts.assessmentPath,
              judgeHarness: judge.harness,
              judgeModel: judge.model,
              effort: judge.effort,
              concurrency: targetLimit,
              semaphore: harnessSem,
              adapters,
              skipGrandJudge: opts.skipGrandJudge,
              skipPreflight: true,
              writeDiskReport,
            });
            if (shouldUpdateArchive) {
              // Ensure the archive receives the freshly judged report even when --out diverted itemOutDir
              writeReportFiles(evalDir, report);
              await archiveEvalDirAsync(evalDir, { outPath: tState.resolved });
            }
            if (benchmarksPath) {
              const evalCase = loadEvalCaseOptionalForBenchmarks(report.caseDir);
              await recordBenchmarkEntriesAsync(
                benchmarksPath,
                buildBenchmarkEntries(report, evalCase, tState.isArchive ? tState.resolved : null),
              );
            }
            results[resultIdx] = {
              target: tState.target,
              evalId: report.evalId,
              judge,
              judgeSlug,
              outDir: itemOutDir ?? null,
              report,
              error: null,
              durationMs: Date.now() - t0,
            };
          } catch (err) {
            results[resultIdx] = {
              target: tState.target,
              evalId: null,
              judge,
              judgeSlug,
              outDir: itemOutDir ?? null,
              report: null,
              error: err instanceof Error ? err.message : String(err),
              durationMs: Date.now() - t0,
            };
          } finally {
            await tState.releaseWorkspace();
          }
        }
      });

      await Promise.all(workers);
    }),
  );

  const succeeded = results.filter((r) => r.error === null).length;
  return {
    totalJobs: results.length,
    succeeded,
    failed: results.length - succeeded,
    items: results,
  };
}
