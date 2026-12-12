import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createDefaultAdapters,
  createWorktree,
  FlowEngine,
  LocalCoordinator,
  removeWorktree,
  type EffortLevel,
  type HarnessAdapter,
  type HarnessProfile,
} from "@deksden-com/dd-flow-cli";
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

export interface RunMatrixOptions {
  evalCase: EvalCase;
  cells: MatrixCellSpec[];
  outDir: string;
  libraryDir: string;
  judgeHarness: string;
  judgeModel?: string;
  effort?: EffortLevel;
  profiles?: Record<string, HarnessProfile>;
  adapters?: Record<string, HarnessAdapter>;
  concurrency?: number;
  judgeConcurrency?: number;
  maxHitlRounds?: number;
  stopAfterStage?: string;
  skipGrandJudge?: boolean;
}

export interface RejudgeOptions {
  evalDir: string;
  assessmentPath?: string;
  judgeHarness: string;
  judgeModel?: string;
  effort?: EffortLevel;
  concurrency?: number;
  adapters?: Record<string, HarnessAdapter>;
  skipGrandJudge?: boolean;
}

interface SavedEvalState {
  version: 1;
  evalId: string;
  caseId: string;
  caseDir: string;
  caseTier?: string | null;
  caseComplexity?: number | null;
  caseFlow?: string;
  expectedCheckCount?: number;
  taskPrompt: string;
  createdAt: string;
  artifacts: CellEvalArtifact[];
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
    let run = started.run;
    runId = run.runId;

    // Deterministic HITL auto-answering loop using canonical hitl-answers.yaml
    const maxHitl = opts.maxHitlRounds ?? 8;
    let hitlCount = 0;
    let hitlError: string | undefined;

    while (run.status === "waiting_human" && hitlCount < maxHitl) {
      const waitingWorks = coordinator.listWorks(runId).filter((w) => w.status === "waiting_human");
      if (waitingWorks.length === 0) break;
      let blockedApproval = false;
      for (const w of waitingWorks) {
        const resolved = resolveHitlAnswer(opts.evalCase.hitl, w.stageId, w.question);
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

    headCommit = run.headCommit;
    const flowMetrics = extractFlowMetrics(coordinator, runId, Date.now() - t0);

    let diffPatchPath: string | undefined;
    let resultBundlePath: string | undefined;
    if (headCommit && baseCommit && headCommit !== baseCommit) {
      diffPatchPath = path.join(cellRoot, "diff.patch");
      resultBundlePath = path.join(cellRoot, "result.bundle");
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
    }

    // Run objective checks[] against `headCommit` in a clean worktree (re-hydrating setupCommands if needed)
    const checks: CheckResult[] = [];
    if (!hitlError && run.status === "completed" && opts.evalCase.checks.length > 0) {
      const checkWt = path.join(cellRoot, "check-wt");
      createWorktree(repoCheckoutDir, checkWt, headCommit);
      try {
        if (opts.evalCase.setupCommands.length > 0) {
          runSetupCommands(checkWt, opts.evalCase.setupCommands);
        }
        for (const chk of opts.evalCase.checks) {
          checks.push(runShellCheck(checkWt, chk));
        }
      } finally {
        removeWorktree(repoCheckoutDir, checkWt);
      }
    }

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

function validatePositiveInt(raw: number, label: string): number {
  if (!Number.isInteger(raw) || raw < 1) {
    throw new RangeError(`Invalid ${label} "${raw}": must be a positive integer`);
  }
  return raw;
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
  skipGrandJudge?: boolean;
}): Promise<MatrixEvalReport> {
  const limitRaw = validatePositiveInt(params.concurrency ?? 1, "judge concurrency");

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
      const judgment = await judgeStageWithRetry({
        adapter: params.judgeAdapter,
        model: params.judgeModel,
        effort: params.judgeEffort,
        spec: task.spec,
        artifact: task.artifact,
        taskPrompt: params.taskPrompt,
      });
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
    : await runGrandJudge({
        adapter: params.judgeAdapter,
        model: params.judgeModel,
        effort: params.judgeEffort,
        caseId: params.caseId,
        cells: cellReports,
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
  const adapters = opts.adapters ?? createDefaultAdapters();
  const judgeAdapter = adapters[opts.judgeHarness];
  if (!judgeAdapter) {
    throw new Error(`Judge harness "${opts.judgeHarness}" is not registered (available: ${Object.keys(adapters).join(", ")})`);
  }

  const rawConc = opts.concurrency ?? opts.cells.length;
  const limit = Math.min(validatePositiveInt(rawConc, "concurrency"), Math.max(1, opts.cells.length));
  if (opts.judgeConcurrency !== undefined) {
    validatePositiveInt(opts.judgeConcurrency, "judge concurrency");
  }

  await assertJudgePreflightAuth(judgeAdapter, opts.judgeHarness);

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

  const evalId = makeEvalId(opts.evalCase.id);
  fs.mkdirSync(opts.outDir, { recursive: true });

  const artifacts: CellEvalArtifact[] = new Array<CellEvalArtifact>(resolvedCells.length);
  let cursor = 0;

  const workers = Array.from({ length: limit }, async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= resolvedCells.length) return;
      const entry = resolvedCells[idx]!;
      artifacts[idx] = await runSubjectCell(entry.cell, opts, adapters, entry.profile);
    }
  });
  await Promise.all(workers);

  const savedState: SavedEvalState = {
    version: 1,
    evalId,
    caseId: opts.evalCase.id,
    caseDir: opts.evalCase.caseDir,
    caseTier: opts.evalCase.tier ?? null,
    caseComplexity: opts.evalCase.complexity ?? null,
    caseFlow: opts.evalCase.flow,
    expectedCheckCount: opts.evalCase.checks.length,
    taskPrompt: opts.evalCase.taskPrompt,
    createdAt: new Date().toISOString(),
    artifacts,
  };
  fs.writeFileSync(path.join(opts.outDir, "eval-state.json"), `${JSON.stringify(savedState, null, 2)}\n`, "utf8");

  const report = await judgeAllCells({
    evalId,
    caseId: opts.evalCase.id,
    caseDir: opts.evalCase.caseDir,
    caseTier: opts.evalCase.tier ?? null,
    caseComplexity: opts.evalCase.complexity ?? null,
    caseFlow: opts.evalCase.flow,
    expectedCheckCount: opts.evalCase.checks.length,
    taskPrompt: opts.evalCase.taskPrompt,
    assessment: opts.evalCase.assessment,
    artifacts,
    judgeAdapter,
    judgeModel: opts.judgeModel,
    concurrency: opts.judgeConcurrency,
    skipGrandJudge: opts.skipGrandJudge,
  });

  writeReportFiles(opts.outDir, report);
  return report;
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

export async function rejudgeMatrixEval(opts: RejudgeOptions): Promise<MatrixEvalReport> {
  if (opts.concurrency !== undefined) {
    validatePositiveInt(opts.concurrency, "judge concurrency");
  }
  const evalDir = path.resolve(opts.evalDir);
  const statePath = path.join(evalDir, "eval-state.json");
  if (!fs.existsSync(statePath)) {
    throw new Error(`Missing eval-state.json in ${evalDir}`);
  }
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8")) as SavedEvalState;
  const adapters = opts.adapters ?? createDefaultAdapters();
  const judgeAdapter = adapters[opts.judgeHarness];
  if (!judgeAdapter) {
    throw new Error(`Judge harness "${opts.judgeHarness}" is not registered`);
  }
  await assertJudgePreflightAuth(judgeAdapter, opts.judgeHarness);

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
    skipGrandJudge: opts.skipGrandJudge,
  });

  writeReportFiles(evalDir, report);
  return report;
}
