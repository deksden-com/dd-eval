import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDefaultAdapters, type EffortLevel, type HarnessAdapter } from "@deksden-com/dd-harness";
import { createWorktree, FlowEngine, LocalCoordinator, removeWorktree, type RunRecord } from "@deksden-com/dd-flow-cli";
import {
  archiveEvalDirAsync,
  buildBenchmarkEntries,
  deriveReportJudgingScheme,
  extractEvalArchive,
  isEvalArchivePath,
  recordBenchmarkEntriesAsync,
} from "./archive.js";
import { appendEvalEvent, type EvalEvent } from "./events.js";
import { loadAssessmentFile, loadEvalCase, loadHitlFile, REPEAT_HITL_DELEGATION_ANSWER, resolveHitlAnswer } from "./case-loader.js";
import { atomicWriteJsonFile, type SavedRunConfig } from "./job.js";
import {
  formatSlotHolders,
  getProviderConcurrencyLimit,
  HostConcurrencyError,
  HostSlotCoordinator,
  inspectHostSlots,
  parseProviderConcurrencySpec,
  type ProviderConcurrencyConfig,
  serializeProviderConcurrencySpec,
} from "./host-slots.js";
import { buildFailedStageJudgment, judgeStage, runGrandJudge, selectEvaluatedStages } from "./judge.js";
import {
  computeAssessmentHash,
  computeTaskPromptHash,
  formatSkippedFailedCellsWarning,
  getFailedJudgmentStages,
  isAnyStageJudgmentFailed,
  readCachedCellJudgment,
  resolveCellJudgeFailure,
  writeCachedCellJudgment,
} from "./judgment-cache.js";
import {
  AsyncSemaphore,
  assertJudgePreflightAuth,
  formatJudgeSlug,
  normalizeProviderConcurrency,
  parseJudgeSpec,
  parseJudgesSpec,
  relocateCellArtifacts,
  resolveFlowProvenance,
  runWithHostAndProviderGates,
  selectCellArtifacts,
  validatePositiveInt,
  type JudgeTargetSpec,
} from "./eval-shared.js";
import { readCellRiskAudit } from "./risk-audit.js";
import { renderExecutionSummaryMarkdown, renderMarkdownReport } from "./report.js";
import { extractFlowMetrics, rankCells, summarizeCellScores } from "./scoring.js";
import type {
  AssessmentSpec,
  CellEvalArtifact,
  CellEvalReport,
  CheckDef,
  CheckResult,
  EvalCase,
  EvalHarnessProfile,
  ExecutionSummaryReport,
  FlowMetrics,
  HitlSpec,
  JudgeMode,
  MatrixCellSpec,
  MatrixEvalReport,
  StageJudgment,
} from "./types.js";

export { formatJudgeSlug, parseJudgeSpec, parseJudgesSpec, type JudgeTargetSpec } from "./eval-shared.js";

export interface BatchRejudgeOptions {
  targets: string[];
  judges: JudgeTargetSpec[];
  assessmentPath?: string;
  auditDir?: string;
  outDir?: string;
  updateArchive?: boolean;
  benchmarksFile?: string;
  concurrency?: number;
  providerConcurrency?: number | ProviderConcurrencyConfig;
  judgeStageConcurrency?: number;
  cells?: string[];
  force?: boolean;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  hostSlotsFile?: string;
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
  judgeHarness?: string;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  judgeProfile?: EvalHarnessProfile;
  judgeProfileName?: string;
  additionalJudges?: JudgeTargetSpec[];
  judgeMode?: JudgeMode;
  onAdditionalJudgeResult?: (item: BatchRejudgeItemResult) => void;
  onEvent?: (event: EvalEvent) => void;
  effort?: EffortLevel;
  profiles?: Record<string, EvalHarnessProfile>;
  adapters?: Record<string, HarnessAdapter>;
  concurrency?: number;
  judgeConcurrency?: number;
  providerConcurrency?: number | ProviderConcurrencyConfig;
  judgeStageConcurrency?: number;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  hostSlotsFile?: string;
  forceRejudge?: boolean;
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
  profiles?: Record<string, EvalHarnessProfile>;
  profilesPath?: string;
  adapters?: Record<string, HarnessAdapter>;
  judgeHarness?: string;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  judgeProfile?: EvalHarnessProfile;
  judgeProfileName?: string;
  additionalJudges?: JudgeTargetSpec[];
  judgeMode?: JudgeMode;
  onAdditionalJudgeResult?: (item: BatchRejudgeItemResult) => void;
  onEvent?: (event: EvalEvent) => void;
  effort?: EffortLevel;
  libraryDir?: string;
  concurrency?: number;
  judgeConcurrency?: number;
  providerConcurrency?: number | ProviderConcurrencyConfig;
  judgeStageConcurrency?: number;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  hostSlotsFile?: string;
  forceRejudge?: boolean;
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
  auditDir?: string;
  judgeHarness: string;
  judgeModel?: string;
  effort?: EffortLevel;
  judgeProfile?: EvalHarnessProfile;
  judgeProfileName?: string;
  concurrency?: number;
  providerConcurrency?: number | ProviderConcurrencyConfig;
  judgeStageConcurrency?: number;
  cells?: string[];
  force?: boolean;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  hostSlotsFile?: string;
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

export { REPEAT_HITL_DELEGATION_ANSWER } from "./case-loader.js";

export function resolveEffectiveHitlAnswer(
  hitl: HitlSpec,
  work: {
    workId: string;
    stageId: string;
    question: string | null;
    requiresApproval: boolean;
    humanAnswer?: string | null;
  },
  priorBaseAnswers?: string | ReadonlySet<string> | null,
): { answer: string; approve: boolean; matched: boolean; canonical: boolean; baseAnswer: string } {
  const resolved = resolveHitlAnswer(hitl, work.stageId, work.question);
  if (work.requiresApproval || resolved.approve) {
    return { ...resolved, baseAnswer: resolved.answer };
  }
  const normalized = resolved.answer.trim();
  if (priorBaseAnswers instanceof Set) {
    if (priorBaseAnswers.has(normalized)) {
      return { ...resolved, answer: REPEAT_HITL_DELEGATION_ANSWER, canonical: false, baseAnswer: resolved.answer };
    }
    return { ...resolved, baseAnswer: resolved.answer };
  }
  const previous = typeof priorBaseAnswers === "string" ? priorBaseAnswers : (work.humanAnswer ?? null);
  if (previous !== null) {
    const prevTrim = previous.trim();
    if (
      prevTrim === normalized ||
      (priorBaseAnswers === undefined && prevTrim === REPEAT_HITL_DELEGATION_ANSWER.trim())
    ) {
      return { ...resolved, answer: REPEAT_HITL_DELEGATION_ANSWER, canonical: false, baseAnswer: resolved.answer };
    }
  }
  return { ...resolved, baseAnswer: resolved.answer };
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
  const seenBaseAnswersByWork = new Map<string, Set<string>>();

  while (run.status === "waiting_human" && hitlCount < maxHitl) {
    const waitingWorks = coordinator.listWorks(runId).filter((w) => w.status === "waiting_human");
    if (waitingWorks.length === 0) break;
    let blockedApproval = false;
    for (const w of waitingWorks) {
      const priorSet = seenBaseAnswersByWork.get(w.workId);
      const resolved = resolveEffectiveHitlAnswer(evalCase.hitl, w, priorSet);
      if (w.requiresApproval && !resolved.approve) {
        hitlError = `Approval gate on stage "${w.stageId}" (${w.workId}) was not approved by hitl-answers.yaml`;
        blockedApproval = true;
        break;
      }
      coordinator.answerHuman(runId, w.workId, resolved.answer, resolved.approve);
      if (!w.requiresApproval && !resolved.approve) {
        const nextSet = priorSet ?? new Set<string>();
        nextSet.add(resolved.baseAnswer.trim());
        seenBaseAnswersByWork.set(w.workId, nextSet);
      }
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

function attachResolvedModel(cell: MatrixCellSpec, flowMetrics: FlowMetrics): MatrixCellSpec {
  if (cell.resolvedModel) return cell;
  if (flowMetrics.resolvedModels?.length === 1) {
    return { ...cell, resolvedModel: flowMetrics.resolvedModels[0] };
  }
  return cell;
}

async function runSubjectCell(
  cell: MatrixCellSpec,
  opts: RunMatrixOptions,
  adapters: Record<string, HarnessAdapter>,
  profile?: EvalHarnessProfile,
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
  let flowProv = { flowVersion: null as string | null, flowCommit: null as string | null, flowHash: null as string | null };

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
    flowProv = resolveFlowProvenance(opts.libraryDir, flowRef);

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
      cell: attachResolvedModel(cell, flowMetrics),
      caseId: opts.evalCase.id,
      runId,
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      diffPatchPath,
      resultBundlePath,
      baseCommit,
      headCommit,
      flowVersion: flowProv.flowVersion,
      flowCommit: flowProv.flowCommit,
      flowHash: flowProv.flowHash,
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
      cell: attachResolvedModel(cell, flowMetrics),
      caseId: opts.evalCase.id,
      runId: runId || "unregistered",
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      baseCommit,
      headCommit,
      flowVersion: flowProv.flowVersion,
      flowCommit: flowProv.flowCommit,
      flowHash: flowProv.flowHash,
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
  profile?: EvalHarnessProfile,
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
            try {
              await engine.syncStageTimeouts(runId);
            } catch {
              // Preserve existing work timeout when flow definition is unavailable or moved
            }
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

    const preservedProv = prior
      ? {
          flowVersion: prior.flowVersion ?? null,
          flowCommit: prior.flowCommit ?? null,
          flowHash: prior.flowHash ?? null,
        }
      : resolveFlowProvenance(opts.libraryDir, cell.flow ?? opts.evalCase.flow);
    return {
      cell: attachResolvedModel(cell, flowMetrics),
      caseId: opts.evalCase.id,
      runId,
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      diffPatchPath,
      resultBundlePath,
      baseCommit,
      headCommit,
      flowVersion: preservedProv.flowVersion,
      flowCommit: preservedProv.flowCommit,
      flowHash: preservedProv.flowHash,
      flowMetrics,
      checks,
      error: hitlError,
    };
  } catch (err) {
    const cellError = err instanceof Error ? err.message : String(err);
    const preservedProv = prior
      ? {
          flowVersion: prior.flowVersion ?? null,
          flowCommit: prior.flowCommit ?? null,
          flowHash: prior.flowHash ?? null,
        }
      : resolveFlowProvenance(opts.libraryDir, cell.flow ?? opts.evalCase.flow);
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
            ...(prior?.flowMetrics.resolvedModels ? { resolvedModels: prior.flowMetrics.resolvedModels } : {}),
          };
    return {
      cell: attachResolvedModel(cell, flowMetrics),
      caseId: opts.evalCase.id,
      runId: runId || "unregistered",
      runHomeDir,
      repoCheckoutDir,
      repoSource: opts.evalCase.repo,
      baseCommit,
      headCommit,
      flowVersion: preservedProv.flowVersion,
      flowCommit: preservedProv.flowCommit,
      flowHash: preservedProv.flowHash,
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
  profile?: EvalHarnessProfile;
  spec: AssessmentSpec["scopes"][string];
  artifact: CellEvalArtifact;
  taskPrompt: string;
  hitl?: HitlSpec;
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

// (shared judge spec parsers & concurrency helpers live in eval-shared.ts)

function buildUnjudgedCellReport(artifact: CellEvalArtifact, expectedCheckCount: number): CellEvalReport {
  const allChecksPassed =
    !artifact.error &&
    artifact.flowMetrics.runStatus === "completed" &&
    artifact.checks.length >= expectedCheckCount &&
    artifact.checks.every((c) => c.ok);
  return {
    ...artifact,
    judgments: {},
    overallOutcomeScore: 0,
    overallFlowScore: 0,
    combinedScore: 0,
    allChecksPassed,
    allEssentialPassed: false,
  };
}

function buildCellReportFromJudgments(
  artifact: CellEvalArtifact,
  judgments: Record<string, StageJudgment>,
  expectedCheckCount: number,
): CellEvalReport {
  const summary = summarizeCellScores(judgments, {
    error: artifact.error,
    runStatus: artifact.flowMetrics.runStatus,
  });
  const allChecksPassed =
    !artifact.error &&
    artifact.flowMetrics.runStatus === "completed" &&
    artifact.checks.length >= expectedCheckCount &&
    artifact.checks.every((c) => c.ok);

  const failedJudgeStages = getFailedJudgmentStages(judgments);
  return {
    ...artifact,
    judgments,
    overallOutcomeScore: summary.overallOutcomeScore,
    overallFlowScore: summary.overallFlowScore,
    combinedScore: summary.combinedScore,
    allChecksPassed,
    allEssentialPassed: summary.allEssentialPassed,
    ...(failedJudgeStages.length > 0 ? { judgeFailed: true, failedJudgeStages } : {}),
  };
}

function emitProgressEvent(
  evalDir: string,
  event: Omit<EvalEvent, "timestamp">,
  opts?: { onEvent?: (ev: EvalEvent) => void; stderrLine?: string },
): EvalEvent {
  const full = appendEvalEvent(evalDir, event);
  opts?.onEvent?.(full);
  if (opts?.stderrLine) {
    console.error(opts.stderrLine);
  }
  return full;
}

const runWithJudgeGates = runWithHostAndProviderGates;

async function judgeSingleCell(params: {
  evalDir?: string;
  evalId: string;
  expectedCheckCount: number;
  taskPrompt: string;
  taskPromptHash: string;
  assessment: AssessmentSpec;
  assessmentHash: string;
  hitl?: HitlSpec;
  artifact: CellEvalArtifact;
  judgeAdapter: HarnessAdapter;
  judgeSpec: JudgeTargetSpec;
  judgeSlug: string;
  stageConcurrency?: number;
  providerSemaphore?: AsyncSemaphore;
  globalSemaphore?: AsyncSemaphore;
  hostSlots?: HostSlotCoordinator;
  force?: boolean;
  emitEvents?: boolean;
  onEvent?: (ev: EvalEvent) => void;
}): Promise<CellEvalReport> {
  const stages = selectEvaluatedStages(params.assessment, params.artifact.flowMetrics.stagesVisited);

  if (params.evalDir) {
    const cached = readCachedCellJudgment({
      evalDir: params.evalDir,
      evalId: params.evalId,
      judgeSlug: params.judgeSlug,
      artifact: params.artifact,
      taskPromptHash: params.taskPromptHash,
      assessmentHash: params.assessmentHash,
      judgeHarness: params.judgeSpec.harness,
      judgeModel: params.judgeSpec.model,
      judgeEffort: params.judgeSpec.effort,
      force: params.force,
    });
    if (cached && stages.every((s) => Boolean(cached[s.stage]))) {
      const ordered: Record<string, StageJudgment> = {};
      for (const spec of stages) {
        ordered[spec.stage] = cached[spec.stage]!;
      }
      const report = buildCellReportFromJudgments(params.artifact, ordered, params.expectedCheckCount);
      if (params.emitEvents) {
        emitProgressEvent(
          params.evalDir,
          {
            evalId: params.evalId,
            type: "judge.cell_cached",
            cellId: params.artifact.cell.id,
            label: params.artifact.cell.label,
            judge: params.judgeSlug,
            combinedScore: report.combinedScore,
          },
          { onEvent: params.onEvent },
        );
      }
      return report;
    }
  }

  if (params.evalDir && params.emitEvents) {
    emitProgressEvent(
      params.evalDir,
      {
        evalId: params.evalId,
        type: "judge.cell_started",
        cellId: params.artifact.cell.id,
        label: params.artifact.cell.label,
        judge: params.judgeSlug,
      },
      { onEvent: params.onEvent },
    );
  }

  const stageLimit = Math.min(
    validatePositiveInt(params.stageConcurrency ?? 1, "judge stage concurrency"),
    Math.max(1, stages.length),
  );
  const stageMap = new Map<string, StageJudgment>();
  let stageCursor = 0;

  const workers = Array.from({ length: stageLimit }, async () => {
    for (;;) {
      const idx = stageCursor++;
      if (idx >= stages.length) return;
      const spec = stages[idx]!;
      const judgment = await runWithJudgeGates({
        harness: params.judgeSpec.harness,
        cellId: params.artifact.cell.id,
        label: `${params.artifact.cell.label}:${spec.stage}`,
        globalSemaphore: params.globalSemaphore,
        providerSemaphore: params.providerSemaphore,
        hostSlots: params.hostSlots,
        fn: () =>
          judgeStageWithRetry({
            adapter: params.judgeAdapter,
            model: params.judgeSpec.model,
            effort: params.judgeSpec.effort,
            profile: params.judgeSpec.profile,
            spec,
            artifact: params.artifact,
            taskPrompt: params.taskPrompt,
            hitl: params.hitl,
          }),
      });
      stageMap.set(spec.stage, judgment);
    }
  });
  await Promise.all(workers);

  const judgments: Record<string, StageJudgment> = {};
  for (const spec of stages) {
    const judged = stageMap.get(spec.stage);
    if (judged) judgments[spec.stage] = judged;
  }

  if (params.evalDir) {
    writeCachedCellJudgment({
      evalDir: params.evalDir,
      evalId: params.evalId,
      judgeSlug: params.judgeSlug,
      artifact: params.artifact,
      taskPromptHash: params.taskPromptHash,
      assessmentHash: params.assessmentHash,
      judgeHarness: params.judgeSpec.harness,
      judgeModel: params.judgeSpec.model,
      judgeEffort: params.judgeSpec.effort,
      judgments,
    });
  }

  const report = buildCellReportFromJudgments(params.artifact, judgments, params.expectedCheckCount);
  const anyStageFailed = isAnyStageJudgmentFailed(judgments);
  if (params.evalDir && params.emitEvents) {
    emitProgressEvent(
      params.evalDir,
      {
        evalId: params.evalId,
        type: anyStageFailed ? "judge.cell_failed" : "judge.cell_completed",
        cellId: params.artifact.cell.id,
        label: params.artifact.cell.label,
        judge: params.judgeSlug,
        combinedScore: report.combinedScore,
      },
      { onEvent: params.onEvent },
    );
  }
  return report;
}

async function judgeAllCells(params: {
  evalDir?: string;
  evalId: string;
  caseId: string;
  caseDir: string;
  caseTier?: string | null;
  caseComplexity?: number | null;
  caseFlow?: string;
  expectedCheckCount: number;
  taskPrompt: string;
  assessment: AssessmentSpec;
  hitl?: HitlSpec;
  artifacts: CellEvalArtifact[];
  judgeAdapter: HarnessAdapter;
  judgeModel?: string;
  judgeEffort?: EffortLevel;
  judgeProfile?: EvalHarnessProfile;
  judgeProfileName?: string;
  concurrency?: number;
  stageConcurrency?: number;
  semaphore?: AsyncSemaphore;
  globalSemaphore?: AsyncSemaphore;
  hostSlots?: HostSlotCoordinator;
  force?: boolean;
  skipGrandJudge?: boolean;
}): Promise<MatrixEvalReport> {
  const cellLimitRaw = validatePositiveInt(params.concurrency ?? 1, "judge concurrency");
  const judgeSpec: JudgeTargetSpec = {
    harness: params.judgeAdapter.name,
    model: params.judgeModel,
    effort: params.judgeEffort,
    ...(params.judgeProfileName ? { profileName: params.judgeProfileName } : {}),
    ...(params.judgeProfile ? { profile: params.judgeProfile } : {}),
  };
  const judgeSlug = formatJudgeSlug(judgeSpec);
  const assessmentHash = computeAssessmentHash(params.assessment);
  const taskPromptHash = computeTaskPromptHash(params.taskPrompt);
  const stageConcurrency = params.stageConcurrency ?? 1;

  const cellReports: CellEvalReport[] = new Array<CellEvalReport>(params.artifacts.length);
  const cellWorkersLimit = Math.min(cellLimitRaw, Math.max(1, params.artifacts.length));
  let cellCursor = 0;

  const workers = Array.from({ length: cellWorkersLimit }, async () => {
    for (;;) {
      const idx = cellCursor++;
      if (idx >= params.artifacts.length) return;
      const artifact = params.artifacts[idx]!;
      cellReports[idx] = await judgeSingleCell({
        evalDir: params.evalDir,
        evalId: params.evalId,
        expectedCheckCount: params.expectedCheckCount,
        taskPrompt: params.taskPrompt,
        taskPromptHash,
        assessment: params.assessment,
        assessmentHash,
        hitl: params.hitl,
        artifact,
        judgeAdapter: params.judgeAdapter,
        judgeSpec,
        judgeSlug,
        stageConcurrency,
        providerSemaphore: params.semaphore,
        globalSemaphore: params.globalSemaphore,
        hostSlots: params.hostSlots,
        force: params.force,
      });
    }
  });
  await Promise.all(workers);

  const ranking = rankCells(cellReports);
  const grandJudgeSummary = params.skipGrandJudge
    ? null
    : await runWithJudgeGates({
        harness: params.judgeAdapter.name,
        label: `grand-judge:${judgeSlug}`,
        globalSemaphore: params.globalSemaphore,
        providerSemaphore: params.semaphore,
        hostSlots: params.hostSlots,
        fn: () =>
          runGrandJudge({
            adapter: params.judgeAdapter,
            model: params.judgeModel,
            effort: params.judgeEffort,
            profile: params.judgeProfile,
            caseId: params.caseId,
            cells: cellReports,
          }),
      });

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
    judgeEffort: params.judgeEffort ?? null,
    judgeSlug,
    assessmentVersion: params.assessment.assessmentVersion ?? null,
    assessmentHash,
    judgingScheme: deriveReportJudgingScheme(cellReports),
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
// assertJudgePreflightAuth imported from eval-shared.ts

function resolveRunJudgesAndMode(opts: RunMatrixOptions): {
  judgeMode: JudgeMode;
  allJudgeSpecs: JudgeTargetSpec[];
  primaryJudge: JudgeTargetSpec | null;
} {
  const additional = opts.additionalJudges ?? [];
  const hasPrimary = Boolean(opts.judgeHarness);
  const allJudgeSpecs: JudgeTargetSpec[] = hasPrimary
    ? [
        {
          harness: opts.judgeHarness!,
          model: opts.judgeModel,
          effort: opts.judgeEffort,
          ...(opts.judgeProfileName ? { profileName: opts.judgeProfileName } : {}),
          ...(opts.judgeProfile ? { profile: opts.judgeProfile } : {}),
        },
        ...additional,
      ]
    : [...additional];

  if (opts.judgeMode === "none") {
    return { judgeMode: "none", allJudgeSpecs: [], primaryJudge: null };
  }
  if (allJudgeSpecs.length === 0) {
    if (opts.judgeMode === "pipelined" || opts.judgeMode === "after-all") {
      throw new Error(`Judge mode "${opts.judgeMode}" requires at least one judge (--judge or --judges)`);
    }
    return { judgeMode: "none", allJudgeSpecs: [], primaryJudge: null };
  }
  return {
    judgeMode: opts.judgeMode ?? "pipelined",
    allJudgeSpecs,
    primaryJudge: allJudgeSpecs[0]!,
  };
}

export async function runMatrixEval(opts: RunMatrixOptions): Promise<MatrixEvalReport> {
  const adapters = opts.adapters ?? createDefaultAdapters({ codex: { bypassSandbox: true }, appServer: { bypassSandbox: true } });
  const { judgeMode, allJudgeSpecs, primaryJudge } = resolveRunJudgesAndMode(opts);

  if (opts.judgeConcurrency !== undefined) {
    validatePositiveInt(opts.judgeConcurrency, "judge concurrency");
  }
  if (opts.judgeStageConcurrency !== undefined) {
    validatePositiveInt(opts.judgeStageConcurrency, "judge stage concurrency");
  }
  const providerCfg = normalizeProviderConcurrency(opts.providerConcurrency, 1);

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
    if (!cell.profileName) {
      const cleanRev = cell.modelRevision?.trim() || undefined;
      return {
        cell: {
          ...cell,
          effort: cell.effort ?? opts.effort,
          ...(cleanRev ? { modelRevision: cleanRev } : {}),
        },
        profile: undefined,
      };
    }
    const profile = opts.profiles?.[cell.profileName];
    if (!profile) {
      const avail = opts.profiles && Object.keys(opts.profiles).length > 0 ? Object.keys(opts.profiles).join(", ") : "(none loaded)";
      throw new Error(`Harness profile "${cell.profileName}" for matrix cell "${cell.label}" not found (available: ${avail})`);
    }
    const modelRevision = cell.modelRevision?.trim() || profile.modelRevision?.trim() || undefined;
    return {
      cell: {
        ...cell,
        harness: profile.harness,
        model: profile.model,
        effort: cell.effort ?? profile.effort ?? opts.effort,
        ...(modelRevision ? { modelRevision } : {}),
      },
      profile,
    };
  });

  const evalId = opts.evalId ?? makeEvalId(opts.evalCase.id);
  const hostSlots = new HostSlotCoordinator({
    evalId,
    evalDir: opts.outDir,
    hostMaxConcurrency: opts.hostMaxConcurrency,
    providerLimits: providerCfg,
    noWaitHost: opts.noWaitHost,
    hostWaitTimeoutMs: opts.hostWaitTimeoutMs,
    slotsFile: opts.hostSlotsFile,
  });

  try {
    const explicitConcurrency = opts.concurrency !== undefined ? validatePositiveInt(opts.concurrency, "concurrency") : undefined;
    if (explicitConcurrency !== undefined) {
      hostSlots.assertRequestedCellConcurrency(explicitConcurrency);
    }

    let rawConc = explicitConcurrency ?? Math.min(resolvedCells.length, hostSlots.hostMaxConcurrency);
    if (opts.noWaitHost && resolvedCells.length > 0) {
      const snap = inspectHostSlots(hostSlots.slotsFile);
      const freeCellSlots = Math.max(0, hostSlots.hostMaxConcurrency - snap.activeCellSlots);
      if (freeCellSlots === 0) {
        throw new HostConcurrencyError(
          `Host cell concurrency limit reached (${snap.activeCellSlots}/${hostSlots.hostMaxConcurrency}). Aborting immediately because --no-wait-host is enabled. Active holders: ${formatSlotHolders(snap)}`,
          snap,
        );
      }
      if (explicitConcurrency !== undefined && explicitConcurrency > freeCellSlots) {
        throw new HostConcurrencyError(
          `Requested --concurrency (${explicitConcurrency}) requires ${explicitConcurrency} free host cell slots, only ${freeCellSlots}/${hostSlots.hostMaxConcurrency} free. Aborting immediately because --no-wait-host is enabled. Active holders: ${formatSlotHolders(snap)}`,
          snap,
        );
      }
      if (explicitConcurrency === undefined) {
        rawConc = Math.min(rawConc, freeCellSlots);
      }
    }
    const limit = Math.min(validatePositiveInt(rawConc, "concurrency"), Math.max(1, resolvedCells.length));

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
    emitProgressEvent(
      opts.outDir,
      {
        evalId,
        type: "run.started",
        message: `cells=${resolvedCells.length}, concurrency=${limit}, judgeMode=${judgeMode}, judges=${allJudgeSpecs.length}`,
      },
      { onEvent: opts.onEvent },
    );

    const providerSemaphores = new Map<string, AsyncSemaphore>();
    const initialHostSnap = opts.noWaitHost && uniqueHarnesses.size > 0 ? inspectHostSlots(hostSlots.slotsFile) : null;
    for (const h of uniqueHarnesses) {
      let provLimit = getProviderConcurrencyLimit(providerCfg, h);
      if (initialHostSnap) {
        const activeProv = initialHostSnap.activeJudgeSlotsByProvider[h] ?? 0;
        const freeProv = Math.max(0, provLimit - activeProv);
        if (freeProv === 0) {
          throw new HostConcurrencyError(
            `Host judge provider "${h}" concurrency limit reached (${activeProv}/${provLimit}). Aborting immediately because --no-wait-host is enabled. Active holders: ${formatSlotHolders(initialHostSnap)}`,
            initialHostSnap,
          );
        }
        provLimit = freeProv;
      }
      providerSemaphores.set(h, new AsyncSemaphore(provLimit));
    }
    const defaultJudgeSum = allJudgeSpecs.reduce(
      (acc, j) => acc + getProviderConcurrencyLimit(providerCfg, j.harness),
      0,
    );
    const globalJudgeSem = opts.judgeConcurrency !== undefined
      ? new AsyncSemaphore(opts.judgeConcurrency)
      : defaultJudgeSum > 0
        ? new AsyncSemaphore(defaultJudgeSum)
        : undefined;
    const assessmentHash = computeAssessmentHash(opts.evalCase.assessment);
    const taskPromptHash = computeTaskPromptHash(opts.evalCase.taskPrompt);
    const stageConcurrency = opts.judgeStageConcurrency ?? 1;

    type SettledCellBox = { ok: true; report: CellEvalReport } | { ok: false; error: unknown };
    interface JudgePipelineState {
      spec: JudgeTargetSpec;
      slug: string;
      isPrimary: boolean;
      outDir: string;
      preReused: boolean;
      cellBoxes: Array<Promise<SettledCellBox> | undefined>;
    }

    const isExistingReportValid = (
      reportDir: string,
      harness: string,
      model?: string,
      effort?: EffortLevel,
      checkExecuted = true,
      requiredArtifacts = artifacts.filter((a): a is CellEvalArtifact => Boolean(a)),
    ): MatrixEvalReport | null => {
      if (!opts.resumeInterrupted || checkExecuted || opts.forceRejudge) return null;
      const rp = path.join(reportDir, "report.json");
      if (!fs.existsSync(rp)) return null;
      try {
        const parsed = JSON.parse(fs.readFileSync(rp, "utf8")) as MatrixEvalReport;
        if (parsed.evalId !== evalId || parsed.judgeHarness !== harness) return null;
        if ((parsed.judgeModel ?? undefined) !== (model ?? undefined)) return null;
        if (parsed.judgeEffort !== undefined && (parsed.judgeEffort ?? undefined) !== (effort ?? undefined)) return null;
        if (parsed.assessmentHash && parsed.assessmentHash !== assessmentHash) return null;
        if (opts.skipGrandJudge && parsed.grandJudgeSummary !== null) return null;
        if (!opts.skipGrandJudge && parsed.grandJudgeSummary === null && requiredArtifacts.length > 0) return null;
        if (requiredArtifacts.length !== parsed.cells.length) return null;
        const existingByCell = new Map(parsed.cells.map((c) => [c.cell.id, c]));
        for (const a of requiredArtifacts) {
          const prevCell = existingByCell.get(a.cell.id);
          if (!prevCell) return null;
          if (prevCell.runId !== a.runId) return null;
          if (prevCell.headCommit !== a.headCommit) return null;
          if (prevCell.flowMetrics.runStatus !== a.flowMetrics.runStatus) return null;
          if (prevCell.flowMetrics.totalWorks !== a.flowMetrics.totalWorks) return null;
          if (prevCell.checks.length !== a.checks.length) return null;
          if ((prevCell.error ?? undefined) !== (a.error ?? undefined)) return null;
          if (resolveCellJudgeFailure(prevCell).judgeFailed) return null;
        }
        return parsed;
      } catch {
        return null;
      }
    };

    const allCellsPreCompleted =
      Boolean(opts.resumeInterrupted) &&
      artifacts.length === resolvedCells.length &&
      artifacts.every((a) => Boolean(a) && a!.checks.length >= opts.evalCase.checks.length);

    const judgePipelines: JudgePipelineState[] = allJudgeSpecs.map((spec, jIdx) => {
      const slug = formatJudgeSlug(spec);
      const isPrimary = jIdx === 0;
      const outDir = isPrimary ? opts.outDir : path.join(opts.outDir, "reports", slug);
      const preReused =
        allCellsPreCompleted &&
        Boolean(isExistingReportValid(outDir, spec.harness, spec.model, spec.effort, false));
      return {
        spec,
        slug,
        isPrimary,
        outDir,
        preReused,
        cellBoxes: new Array<Promise<SettledCellBox> | undefined>(resolvedCells.length),
      };
    });

    const dispatchCellToJudges = (idx: number, artifact: CellEvalArtifact): void => {
      for (const pipe of judgePipelines) {
        if (pipe.preReused || pipe.cellBoxes[idx]) continue;
        pipe.cellBoxes[idx] = judgeSingleCell({
          evalDir: opts.outDir,
          evalId,
          expectedCheckCount: opts.evalCase.checks.length,
          taskPrompt: opts.evalCase.taskPrompt,
          taskPromptHash,
          assessment: opts.evalCase.assessment,
          assessmentHash,
          hitl: opts.evalCase.hitl,
          artifact,
          judgeAdapter: adapters[pipe.spec.harness]!,
          judgeSpec: pipe.spec,
          judgeSlug: pipe.slug,
          stageConcurrency,
          providerSemaphore: providerSemaphores.get(pipe.spec.harness),
          globalSemaphore: globalJudgeSem,
          hostSlots,
          force: opts.forceRejudge,
          emitEvents: true,
          onEvent: opts.onEvent,
        }).then(
          (report): SettledCellBox => ({ ok: true, report }),
          (error): SettledCellBox => ({ ok: false, error }),
        );
      }
    };

    const settleAllDispatchedJudges = async (): Promise<void> => {
      const inflight = judgePipelines.flatMap((p) =>
        p.cellBoxes.filter((b): b is Promise<SettledCellBox> => Boolean(b)),
      );
      if (inflight.length > 0) {
        await Promise.allSettled(inflight);
      }
    };

    const reportCellCompletion = (artifact: CellEvalArtifact): void => {
      const checksPassed = artifact.checks.filter((c) => c.ok).length;
      const checksTotal = artifact.checks.length;
      const durationSec = Number((artifact.flowMetrics.durationMs / 1000).toFixed(1));
      const failed = Boolean(artifact.error) || artifact.flowMetrics.runStatus !== "completed";
      const hint =
        judgeMode === "none" && !failed
          ? `\n  -> judge this cell now: dd-eval rejudge ${opts.outDir} --cells ${artifact.cell.id} --judge claude`
          : "";
      emitProgressEvent(
        opts.outDir,
        {
          evalId,
          type: failed ? "cell.failed" : "cell.completed",
          cellId: artifact.cell.id,
          label: artifact.cell.label,
          checksPassed,
          checksTotal,
          durationSec,
          ...(artifact.error ? { error: artifact.error } : {}),
        },
        {
          onEvent: opts.onEvent,
          stderrLine: `[dd-eval] ${failed ? "cell.failed" : "cell.completed"} ${artifact.cell.id} (${artifact.cell.label}) checks=${checksPassed}/${checksTotal} time=${durationSec}s${artifact.error ? ` error=${artifact.error}` : ""}${hint}`,
        },
      );
    };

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
          if (judgeMode === "pipelined" && artifacts[idx]) {
            dispatchCellToJudges(idx, artifacts[idx]!);
          }
          continue;
        }

        anyCellExecuted = true;
        const slot = await hostSlots.acquireCellSlot({
          cellId: entry.cell.id,
          label: entry.cell.label,
          provider: entry.cell.harness,
        });
        let resultArtifact!: CellEvalArtifact;
        try {
          emitProgressEvent(
            opts.outDir,
            {
              evalId,
              type: "cell.started",
              cellId: entry.cell.id,
              label: entry.cell.label,
            },
            { onEvent: opts.onEvent },
          );
          const prior = opts.resumeInterrupted ? existingById.get(entry.cell.id) : undefined;
          resultArtifact = opts.resumeInterrupted
            ? await resumeSubjectCell(entry.cell, opts, adapters, entry.profile, prior)
            : await runSubjectCell(entry.cell, opts, adapters, entry.profile);
          artifacts[idx] = resultArtifact;
          checkpointState("running");
        } finally {
          await slot.release();
        }
        reportCellCompletion(resultArtifact);
        if (judgeMode === "pipelined") {
          dispatchCellToJudges(idx, resultArtifact);
        }
      }
    });

    try {
      await Promise.all(workers);
    } catch (workerErr) {
      await settleAllDispatchedJudges();
      throw workerErr;
    }

    const completedArtifacts = artifacts.filter((a): a is CellEvalArtifact => Boolean(a));
    const anySubjectFailed = completedArtifacts.some((a) => Boolean(a.error) || a.flowMetrics.runStatus !== "completed");
    checkpointState(anySubjectFailed ? "failed" : "completed");
    const passedCellsCount = completedArtifacts.filter(
      (a) => !a.error && a.flowMetrics.runStatus === "completed" && a.checks.length >= opts.evalCase.checks.length && a.checks.every((c) => c.ok),
    ).length;
    emitProgressEvent(
      opts.outDir,
      {
        evalId,
        type: "run.cells_completed",
        message: `${passedCellsCount}/${completedArtifacts.length} cells passed checks`,
      },
      {
        onEvent: opts.onEvent,
        stderrLine: `[dd-eval] run.cells_completed (${passedCellsCount}/${completedArtifacts.length} passed checks) — all subject executions and checks finished.`,
      },
    );

    if (judgeMode === "none" || !primaryJudge) {
      const executionSummary: ExecutionSummaryReport = {
        evalId,
        caseId: opts.evalCase.id,
        caseDir: opts.evalCase.caseDir,
        ...(opts.evalCase.tier !== undefined ? { caseTier: opts.evalCase.tier } : {}),
        ...(opts.evalCase.complexity !== undefined ? { caseComplexity: opts.evalCase.complexity } : {}),
        ...(opts.evalCase.flow !== undefined ? { caseFlow: opts.evalCase.flow } : {}),
        createdAt: new Date().toISOString(),
        status: anySubjectFailed ? "failed" : "completed",
        cells: completedArtifacts.map((a) => ({
          cellId: a.cell.id,
          label: a.cell.label,
          harness: a.cell.harness,
          model: a.cell.model ?? null,
          resolvedModel: a.cell.resolvedModel ?? null,
          effort: a.cell.effort ?? null,
          modelRevision: a.cell.modelRevision ?? null,
          profileName: a.cell.profileName ?? null,
          flow: a.cell.flow ?? opts.evalCase.flow,
          flowVersion: a.flowVersion ?? null,
          flowCommit: a.flowCommit ?? null,
          flowHash: a.flowHash ?? null,
          runId: a.runId,
          runStatus: a.flowMetrics.runStatus,
          checksPassed: a.checks.filter((c) => c.ok).length,
          checksTotal: a.checks.length,
          allChecksPassed: !a.error && a.flowMetrics.runStatus === "completed" && a.checks.length >= opts.evalCase.checks.length && a.checks.every((c) => c.ok),
          totalWorks: a.flowMetrics.totalWorks,
          repairRounds: a.flowMetrics.repairRounds,
          hitlTurns: a.flowMetrics.hitlTurns,
          durationMs: a.flowMetrics.durationMs,
          usage: a.flowMetrics.usage,
          ...(a.error ? { error: a.error } : {}),
        })),
      };
      atomicWriteJsonFile(path.join(opts.outDir, "execution-summary.json"), executionSummary);
      fs.writeFileSync(path.join(opts.outDir, "execution-summary.md"), renderExecutionSummaryMarkdown(executionSummary), "utf8");
      emitProgressEvent(opts.outDir, { evalId, type: "run.completed", message: "judgeMode=none" }, { onEvent: opts.onEvent });
      return {
        evalId,
        caseId: opts.evalCase.id,
        caseDir: opts.evalCase.caseDir,
        ...(opts.evalCase.tier !== undefined ? { caseTier: opts.evalCase.tier } : {}),
        ...(opts.evalCase.complexity !== undefined ? { caseComplexity: opts.evalCase.complexity } : {}),
        ...(opts.evalCase.flow !== undefined ? { caseFlow: opts.evalCase.flow } : {}),
        createdAt: executionSummary.createdAt,
        judgeHarness: "none",
        judgeModel: null,
        assessmentVersion: opts.evalCase.assessment.assessmentVersion ?? null,
        judgingScheme: "none",
        judgeMode: "none",
        executionSummary,
        cells: completedArtifacts.map((a) => buildUnjudgedCellReport(a, opts.evalCase.checks.length)),
        ranking: [],
        grandJudgeSummary: null,
      };
    }

    if (judgeMode === "after-all") {
      for (let i = 0; i < completedArtifacts.length; i++) {
        dispatchCellToJudges(i, completedArtifacts[i]!);
      }
    }

    const finalizePipeline = async (pipe: JudgePipelineState): Promise<MatrixEvalReport> => {
      const reused = isExistingReportValid(
        pipe.outDir,
        pipe.spec.harness,
        pipe.spec.model,
        pipe.spec.effort,
        anyCellExecuted,
        completedArtifacts,
      );
      if (reused) {
        const pendingBoxes = pipe.cellBoxes.filter((b): b is Promise<SettledCellBox> => Boolean(b));
        if (pendingBoxes.length > 0) await Promise.allSettled(pendingBoxes);
        if (!pipe.isPrimary) {
          opts.onAdditionalJudgeResult?.({
            target: opts.outDir,
            evalId: reused.evalId,
            judge: pipe.spec,
            judgeSlug: pipe.slug,
            outDir: pipe.outDir,
            report: reused,
            error: null,
            durationMs: 0,
          });
        }
        return reused;
      }

      const t0 = Date.now();
      const boxes = await Promise.all(pipe.cellBoxes.filter((b): b is Promise<SettledCellBox> => Boolean(b)));
      const cellReports: CellEvalReport[] = [];
      for (const box of boxes) {
        if (!box.ok) throw box.error;
        cellReports.push(box.report);
      }
      const ranking = rankCells(cellReports);
      const grandJudgeSummary = opts.skipGrandJudge
        ? null
        : await runWithJudgeGates({
            harness: pipe.spec.harness,
            label: `grand-judge:${pipe.slug}`,
            globalSemaphore: globalJudgeSem,
            providerSemaphore: providerSemaphores.get(pipe.spec.harness),
            hostSlots,
            fn: () =>
              runGrandJudge({
                adapter: adapters[pipe.spec.harness]!,
                model: pipe.spec.model,
                effort: pipe.spec.effort,
                profile: pipe.spec.profile,
                caseId: opts.evalCase.id,
                cells: cellReports,
              }),
          });

      const rep: MatrixEvalReport = {
        evalId,
        caseId: opts.evalCase.id,
        caseDir: opts.evalCase.caseDir,
        ...(opts.evalCase.tier !== undefined ? { caseTier: opts.evalCase.tier } : {}),
        ...(opts.evalCase.complexity !== undefined ? { caseComplexity: opts.evalCase.complexity } : {}),
        ...(opts.evalCase.flow !== undefined ? { caseFlow: opts.evalCase.flow } : {}),
        createdAt: new Date().toISOString(),
        judgeHarness: pipe.spec.harness,
        judgeModel: pipe.spec.model ?? null,
        judgeEffort: pipe.spec.effort ?? null,
        judgeSlug: pipe.slug,
        assessmentVersion: opts.evalCase.assessment.assessmentVersion ?? null,
        assessmentHash,
        judgingScheme: deriveReportJudgingScheme(cellReports),
        judgeMode,
        cells: cellReports,
        ranking,
        grandJudgeSummary,
      };
      writeReportFiles(pipe.outDir, rep);
      emitProgressEvent(opts.outDir, { evalId, type: "judge.completed", judge: pipe.slug }, { onEvent: opts.onEvent });
      if (!pipe.isPrimary) {
        opts.onAdditionalJudgeResult?.({
          target: opts.outDir,
          evalId: rep.evalId,
          judge: pipe.spec,
          judgeSlug: pipe.slug,
          outDir: pipe.outDir,
          report: rep,
          error: null,
          durationMs: Date.now() - t0,
        });
      }
      return rep;
    };

    const primaryPipe = judgePipelines[0]!;
    const extraPipes = judgePipelines.slice(1);
    const primaryPromise = finalizePipeline(primaryPipe);
    const additionalPromises = extraPipes.map(async (pipe) => {
      const t0 = Date.now();
      try {
        await finalizePipeline(pipe);
      } catch (err) {
        opts.onAdditionalJudgeResult?.({
          target: opts.outDir,
          evalId,
          judge: pipe.spec,
          judgeSlug: pipe.slug,
          outDir: pipe.outDir,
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
    emitProgressEvent(opts.outDir, { evalId, type: "run.completed", message: `judgeMode=${judgeMode}` }, { onEvent: opts.onEvent });
    return primarySettled.value;
  } finally {
    await hostSlots.dispose();
  }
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
  const resumeCells = opts.effort ? cells.map((c) => ({ ...c, effort: opts.effort })) : cells;

  const savedCfg = saved.runConfig;
  let judgeHarness = opts.judgeHarness;
  let judgeModel = opts.judgeModel;
  let judgeEffort = opts.judgeEffort;
  let judgeProfile = opts.judgeProfile;
  let judgeProfileName = opts.judgeProfileName;
  let additionalJudges = opts.additionalJudges;
  const judgeMode = opts.judgeMode ?? savedCfg?.judgeMode;

  if (judgeMode !== "none") {
    if (!judgeHarness && savedCfg?.judgesSpec) {
      if (!opts.profiles && /(?:^|,)\s*profile:/i.test(savedCfg.judgesSpec)) {
        throw new Error(`Saved judgesSpec "${savedCfg.judgesSpec}" uses profile:<name>, but no profiles were loaded.`);
      }
      const parsed = parseJudgesSpec(savedCfg.judgesSpec, undefined, opts.profiles);
      judgeHarness = parsed[0]!.harness;
      judgeModel = parsed[0]!.model;
      judgeEffort = parsed[0]!.effort;
      judgeProfile = parsed[0]!.profile;
      judgeProfileName = parsed[0]!.profileName;
      if (!additionalJudges && parsed.length > 1) {
        additionalJudges = parsed.slice(1);
      }
    } else if (!judgeHarness && savedCfg?.judgeSpec) {
      if (!opts.profiles && /^\s*profile:/i.test(savedCfg.judgeSpec)) {
        throw new Error(`Saved judgeSpec "${savedCfg.judgeSpec}" uses profile:<name>, but no profiles were loaded.`);
      }
      const parsed = parseJudgeSpec(savedCfg.judgeSpec, undefined, opts.profiles);
      judgeHarness = parsed.harness;
      judgeModel = parsed.model;
      judgeEffort = parsed.effort;
      judgeProfile = parsed.profile;
      judgeProfileName = parsed.profileName;
    }
  }

  const rawSavedProvConc = savedCfg?.providerConcurrency as unknown;
  const resolvedProviderConcurrency =
    opts.providerConcurrency ??
    (rawSavedProvConc !== undefined && rawSavedProvConc !== null
      ? parseProviderConcurrencySpec(typeof rawSavedProvConc === "number" ? String(rawSavedProvConc) : String(rawSavedProvConc))
      : undefined);

  const nextRunConfig: SavedRunConfig = { ...savedCfg };
  if (opts.profilesPath) {
    nextRunConfig.profilesPath = path.resolve(opts.profilesPath);
  }
  if (judgeMode === "none") {
    delete nextRunConfig.judgeSpec;
    delete nextRunConfig.judgesSpec;
    delete nextRunConfig.benchmarksFile;
    nextRunConfig.judgeMode = "none";
  } else {
    if (opts.judgeMode) nextRunConfig.judgeMode = opts.judgeMode;
    if (opts.judgeHarness) {
      const specs = [
        { harness: opts.judgeHarness, model: opts.judgeModel, effort: opts.judgeEffort, profileName: opts.judgeProfileName },
        ...(opts.additionalJudges ?? []),
      ].map((s) =>
        s.profileName
          ? `profile:${s.profileName}${s.effort ? `@${s.effort}` : ""}`
          : `${s.harness}${s.model ? `:${s.model}` : ""}${s.effort ? `@${s.effort}` : ""}`,
      );
      if (specs.length > 1) {
        delete nextRunConfig.judgeSpec;
        nextRunConfig.judgesSpec = specs.join(",");
      } else if (specs.length === 1) {
        delete nextRunConfig.judgesSpec;
        nextRunConfig.judgeSpec = specs[0];
      }
    }
  }
  if (resolvedProviderConcurrency) {
    nextRunConfig.providerConcurrency =
      typeof resolvedProviderConcurrency === "number"
        ? String(resolvedProviderConcurrency)
        : serializeProviderConcurrencySpec(resolvedProviderConcurrency);
  }

  const report = await runMatrixEval({
    evalCase,
    cells: resumeCells,
    outDir: evalDir,
    evalId: saved.evalId,
    runConfig: nextRunConfig,
    existingCreatedAt: saved.createdAt,
    existingArtifacts: saved.artifacts,
    resumeInterrupted: true,
    libraryDir: opts.libraryDir ?? savedCfg?.libraryDir ?? path.resolve(evalDir),
    ...(judgeMode !== "none" && judgeHarness ? { judgeHarness, judgeModel, judgeEffort, judgeProfile, judgeProfileName, additionalJudges } : {}),
    judgeMode,
    onAdditionalJudgeResult: opts.onAdditionalJudgeResult,
    onEvent: opts.onEvent,
    effort: opts.effort ?? savedCfg?.effort,
    profiles: opts.profiles,
    adapters: opts.adapters,
    concurrency: opts.concurrency ?? savedCfg?.concurrency,
    judgeConcurrency: opts.judgeConcurrency ?? savedCfg?.judgeConcurrency,
    providerConcurrency: resolvedProviderConcurrency,
    judgeStageConcurrency: opts.judgeStageConcurrency ?? savedCfg?.judgeStageConcurrency,
    hostMaxConcurrency: opts.hostMaxConcurrency ?? savedCfg?.hostMaxConcurrency,
    hostWaitTimeoutMs: opts.hostWaitTimeoutMs ?? savedCfg?.hostWaitTimeoutMs,
    noWaitHost: opts.noWaitHost ?? savedCfg?.noWaitHost,
    hostSlotsFile: opts.hostSlotsFile,
    forceRejudge: opts.forceRejudge,
    stopAfterStage: opts.stopAfterStage ?? savedCfg?.stopAfterStage,
    skipGrandJudge: opts.skipGrandJudge ?? savedCfg?.skipGrandJudge,
  });

  return { evalCase, savedConfig: savedCfg, report };
}

/**
 * Re-runs ONLY the read-only Judge + Grand Judge against previously saved cell artifacts
 * (zero re-execution of subject flows — handles moved evalDir via relative cell fallback).
 */
async function rejudgeEvalDirInternal(
  opts: RejudgeOptions & {
    semaphore?: AsyncSemaphore;
    hostSlots?: HostSlotCoordinator;
    skipPreflight?: boolean;
    writeDiskReport?: boolean;
  },
): Promise<MatrixEvalReport> {
  if (opts.concurrency !== undefined) {
    validatePositiveInt(opts.concurrency, "judge concurrency");
  }
  if (opts.judgeStageConcurrency !== undefined) {
    validatePositiveInt(opts.judgeStageConcurrency, "judge stage concurrency");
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
  const auditLookupDir = opts.auditDir ? path.resolve(opts.auditDir) : evalDir;
  if (opts.auditDir && (!fs.existsSync(auditLookupDir) || !fs.statSync(auditLookupDir).isDirectory())) {
    throw new Error(`Audit directory not found: ${auditLookupDir}`);
  }
  const relocatedArtifacts = relocateCellArtifacts(evalDir, saved).map((a) => {
    const riskAudit = readCellRiskAudit(auditLookupDir, a.cell.id);
    if (riskAudit && riskAudit.runId === a.runId && (!riskAudit.evalId || riskAudit.evalId === saved.evalId)) {
      return { ...a, riskAudit };
    }
    return a;
  });

  const { selected, isSubset } = selectCellArtifacts(relocatedArtifacts, saved, opts.cells);
  const ownsHostSlots = !opts.hostSlots;
  const providerCfg = normalizeProviderConcurrency(opts.providerConcurrency, opts.concurrency ?? 1);
  const hostSlots =
    opts.hostSlots ??
    new HostSlotCoordinator({
      evalId: `rejudge_${saved.evalId}`,
      evalDir,
      hostMaxConcurrency: opts.hostMaxConcurrency,
      providerLimits: providerCfg,
      noWaitHost: opts.noWaitHost,
      hostWaitTimeoutMs: opts.hostWaitTimeoutMs,
      slotsFile: opts.hostSlotsFile,
    });

  const providerLimit = getProviderConcurrencyLimit(providerCfg, opts.judgeHarness);
  const semaphore = opts.semaphore ?? new AsyncSemaphore(providerLimit);
  const stageConcurrency = opts.judgeStageConcurrency ?? (opts.providerConcurrency === undefined && opts.concurrency ? opts.concurrency : 1);

  let hitl: HitlSpec | undefined;
  const hitlCandidates = [
    ...(saved.caseDir ? [path.join(saved.caseDir, "hitl-answers.yaml")] : []),
    ...(opts.assessmentPath ? [path.join(path.dirname(path.resolve(opts.assessmentPath)), "hitl-answers.yaml")] : []),
  ];
  for (const hitlPath of hitlCandidates) {
    if (!fs.existsSync(hitlPath)) continue;
    try {
      hitl = loadHitlFile(hitlPath);
      break;
    } catch (err) {
      console.warn(
        `[dd-eval] failed to load hitl-answers.yaml at ${hitlPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  try {
    const report = await judgeAllCells({
      evalDir,
      evalId: saved.evalId,
      caseId: saved.caseId,
      caseDir: saved.caseDir,
      caseTier: saved.caseTier,
      caseComplexity: saved.caseComplexity,
      caseFlow: saved.caseFlow,
      expectedCheckCount: saved.expectedCheckCount ?? 0,
      taskPrompt: saved.taskPrompt,
      assessment,
      hitl,
      artifacts: selected,
      judgeAdapter,
      judgeModel: opts.judgeModel,
      judgeEffort: opts.effort,
      judgeProfile: opts.judgeProfile,
      judgeProfileName: opts.judgeProfileName,
      concurrency: opts.concurrency ?? providerLimit,
      stageConcurrency,
      semaphore,
      hostSlots,
      force: opts.force,
      skipGrandJudge: opts.skipGrandJudge,
    });

    if (opts.writeDiskReport !== false) {
      const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
      const slug = formatJudgeSlug({
        harness: opts.judgeHarness,
        model: opts.judgeModel,
        effort: opts.effort,
        ...(opts.judgeProfileName ? { profileName: opts.judgeProfileName } : {}),
        ...(opts.judgeProfile ? { profile: opts.judgeProfile } : {}),
      });
      const reportDestDir = opts.outDir
        ? path.resolve(opts.outDir)
        : isSubset
          ? path.join(evalDir, "rejudge-cells", `${ts}-${slug}`)
          : evalDir;
      writeReportFiles(reportDestDir, report);
    }
    return report;
  } finally {
    if (ownsHostSlots) {
      await hostSlots.dispose();
    }
  }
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
  if (opts.updateArchive && opts.cells && opts.cells.length > 0) {
    throw new Error("Cannot combine --update-archive with partial --cells subset rejudge");
  }
  if (opts.concurrency !== undefined) {
    validatePositiveInt(opts.concurrency, "concurrency");
  }
  if (opts.judgeStageConcurrency !== undefined) {
    validatePositiveInt(opts.judgeStageConcurrency, "judge stage concurrency");
  }
  const providerCfg = normalizeProviderConcurrency(opts.providerConcurrency, opts.concurrency ?? 1);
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

  const maxProviderSlot = Math.max(providerCfg.defaultLimit, ...Object.values(providerCfg.overrides), 1);
  const targetLimit = opts.concurrency ?? maxProviderSlot;
  const targetPoolLimit = Math.min(targetLimit, Math.max(1, dedupedTargets.length));
  const semaphores = new Map<string, AsyncSemaphore>();
  for (const harness of uniqueHarnesses) {
    semaphores.set(harness, new AsyncSemaphore(getProviderConcurrencyLimit(providerCfg, harness)));
  }

  const hostSlots = new HostSlotCoordinator({
    evalId: `rejudge_batch_${Date.now()}`,
    evalDir: opts.outDir ? path.resolve(opts.outDir) : path.resolve(dedupedTargets[0]!),
    hostMaxConcurrency: opts.hostMaxConcurrency,
    providerLimits: providerCfg,
    noWaitHost: opts.noWaitHost,
    hostWaitTimeoutMs: opts.hostWaitTimeoutMs,
    slotsFile: opts.hostSlotsFile,
  });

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
  const isSubset = Boolean(opts.cells && opts.cells.length > 0);
  const subsetRunStamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);

  try {
    await Promise.all(
      opts.judges.map(async (judge, jIdx) => {
        const judgeSlug = judgeSlugs[jIdx]!;
        const harnessSem = semaphores.get(judge.harness)!;
        const harnessConc = getProviderConcurrencyLimit(providerCfg, judge.harness);
        let cursor = 0;

        const workers = Array.from({ length: targetPoolLimit }, async () => {
          for (;;) {
            const tIdx = cursor++;
            if (tIdx >= targetStates.length) return;
            const tState = targetStates[tIdx]!;
            const resultIdx = tIdx * opts.judges.length + jIdx;
            const t0 = Date.now();
            const itemOutDir =
              isSubset && !opts.outDir && !tState.isArchive
                ? path.join(tState.resolved, "rejudge-cells", `${subsetRunStamp}-${judgeSlug}`)
                : resolveBatchItemOutDir({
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
                auditDir: opts.auditDir,
                judgeHarness: judge.harness,
                judgeModel: judge.model,
                effort: judge.effort,
                judgeProfile: judge.profile,
                judgeProfileName: judge.profileName,
                concurrency: opts.concurrency ?? harnessConc,
                providerConcurrency: providerCfg,
                judgeStageConcurrency: opts.judgeStageConcurrency,
                cells: opts.cells,
                force: opts.force,
                semaphore: harnessSem,
                hostSlots,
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
                const entries = buildBenchmarkEntries(
                  report,
                  evalCase,
                  tState.isArchive ? tState.resolved : null,
                  {
                    onSkippedFailedCells: (skipped) => {
                      console.error(
                        formatSkippedFailedCellsWarning(skipped, { evalId: report.evalId, judgeSlug }),
                      );
                    },
                  },
                );
                await recordBenchmarkEntriesAsync(benchmarksPath, entries);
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
  } finally {
    await hostSlots.dispose();
  }

  const succeeded = results.filter((r) => r.error === null).length;
  return {
    totalJobs: results.length,
    succeeded,
    failed: results.length - succeeded,
    items: results,
  };
}
