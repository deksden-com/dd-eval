import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EffortLevel } from "@deksden-com/dd-harness";
import { type EvalEvent, readRecentEvalEvents } from "./events.js";
import { withFileLock } from "./file-lock.js";
import { atomicWriteJsonFile, isPidAlive } from "./fs-utils.js";
import { formatSlotHolders, type HostSlotSnapshot, inspectHostSlots } from "./host-slots.js";
import type { JudgeMode } from "./types.js";

export { atomicWriteJsonFile, isPidAlive };

export interface SavedRunConfig {
  judgeSpec?: string;
  judgesSpec?: string;
  judgeMode?: JudgeMode;
  effort?: EffortLevel;
  concurrency?: number;
  judgeConcurrency?: number;
  providerConcurrency?: string;
  judgeStageConcurrency?: number;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  profilesPath?: string;
  libraryDir?: string;
  stopAfterStage?: string;
  archiveDir?: string;
  pruneRepos?: boolean;
  benchmarksFile?: string;
  skipGrandJudge?: boolean;
}

export interface EvalJobRecord {
  version: 1;
  pid: number;
  token?: string;
  command: "run" | "rejudge" | "resume" | "audit";
  status: "running" | "completed" | "failed" | "interrupted";
  outDir: string;
  logPath: string;
  args: string[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface CellLiveStatus {
  cellId: string;
  label: string;
  stage: string | null;
  runStatus: string;
  worksDone: number;
  worksRunning: number;
  worksPending: number;
  worksFailed: number;
  checksPassed: number;
  checksTotal: number;
  error?: string;
}

export interface JudgeProgressStatus {
  judgeSlug: string;
  cachedCells: number;
  expectedCells: number;
  reportReady: boolean;
}

export interface EvalStatusSummary {
  outDir: string;
  job: EvalJobRecord | null;
  evalStatus: string;
  evalId: string | null;
  caseId: string | null;
  expectedCells: number;
  completedCells: number;
  reportReady: boolean;
  executionSummaryReady: boolean;
  cells: CellLiveStatus[];
  judging: JudgeProgressStatus[];
  recentEvents: EvalEvent[];
  hostSlots: HostSlotSnapshot;
  logTail: string[];
}

function readJudgingProgress(outDir: string, expectedCells: number, primaryReportReady: boolean): JudgeProgressStatus[] {
  const results = new Map<string, JudgeProgressStatus>();
  const judgmentsRoot = path.join(outDir, "judgments");
  if (fs.existsSync(judgmentsRoot)) {
    for (const entry of fs.readdirSync(judgmentsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const files = fs.readdirSync(path.join(judgmentsRoot, entry.name)).filter((f) => f.endsWith(".json"));
      results.set(entry.name, {
        judgeSlug: entry.name,
        cachedCells: files.length,
        expectedCells,
        reportReady: false,
      });
    }
  }
  const reportsRoot = path.join(outDir, "reports");
  if (fs.existsSync(reportsRoot)) {
    for (const entry of fs.readdirSync(reportsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const hasReport = fs.existsSync(path.join(reportsRoot, entry.name, "report.json"));
      if (!hasReport) continue;
      const cur = results.get(entry.name) ?? {
        judgeSlug: entry.name,
        cachedCells: expectedCells,
        expectedCells,
        reportReady: true,
      };
      cur.reportReady = true;
      results.set(entry.name, cur);
    }
  }
  if (primaryReportReady) {
    try {
      const primary = JSON.parse(fs.readFileSync(path.join(outDir, "report.json"), "utf8")) as {
        judgeHarness?: string;
        judgeModel?: string | null;
        judgeEffort?: EffortLevel | null;
        judgeSlug?: string;
      };
      if (primary.judgeSlug) {
        const cur = results.get(primary.judgeSlug) ?? {
          judgeSlug: primary.judgeSlug,
          cachedCells: expectedCells,
          expectedCells,
          reportReady: true,
        };
        cur.reportReady = true;
        results.set(primary.judgeSlug, cur);
      } else if (primary.judgeHarness) {
        const computedSlug = [primary.judgeHarness, primary.judgeModel, primary.judgeEffort]
          .filter((v): v is string => Boolean(v && v.trim()))
          .join("_")
          .replace(/[^a-zA-Z0-9._-]+/g, "_");
        const cur = results.get(computedSlug) ?? {
          judgeSlug: computedSlug,
          cachedCells: expectedCells,
          expectedCells,
          reportReady: true,
        };
        cur.reportReady = true;
        results.set(computedSlug, cur);
      }
    } catch {
      // ignore corrupt report
    }
  }
  return Array.from(results.values()).sort((a, b) => a.judgeSlug.localeCompare(b.judgeSlug));
}

export function jobLockPath(evalDir: string): string {
  return path.join(path.resolve(evalDir), "job.json");
}

export function readJobRecord(evalDir: string): EvalJobRecord | null {
  const jobPath = path.join(path.resolve(evalDir), "job.json");
  if (!fs.existsSync(jobPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(jobPath, "utf8")) as EvalJobRecord;
    if (parsed && parsed.status === "running" && parsed.pid !== process.pid && !isPidAlive(parsed.pid)) {
      return { ...parsed, status: "interrupted" };
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeJobRecord(evalDir: string, record: EvalJobRecord): void {
  atomicWriteJsonFile(path.join(path.resolve(evalDir), "job.json"), record);
}

export function assertNoActiveJob(evalDir: string): void {
  const job = readJobRecord(evalDir);
  if (job && job.status === "running" && job.pid !== process.pid && isPidAlive(job.pid)) {
    throw new Error(`An active dd-eval process (pid=${job.pid}) is already running in ${path.resolve(evalDir)}`);
  }
}

export function stripDetachedControlFlags(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (
      a === "--detach" ||
      a.startsWith("--detach=") ||
      a === "--no-detach" ||
      a.startsWith("--no-detach=") ||
      a === "--json" ||
      a.startsWith("--json=")
    ) {
      continue;
    }
    out.push(a);
  }
  return out;
}

function hasOutFlag(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--out" || a.startsWith("--out=")) return true;
  }
  return false;
}

export async function spawnDetachedEval(opts: {
  cliEntryPath: string;
  rawArgs: string[];
  outDir: string;
  command: "run" | "rejudge" | "resume" | "audit";
  cwd?: string;
}): Promise<EvalJobRecord> {
  const resolvedOut = path.resolve(opts.outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });

  return withFileLock(jobLockPath(resolvedOut), undefined, () => {
    assertNoActiveJob(resolvedOut);

    const logPath = path.join(resolvedOut, "eval.log");
    const childArgs = stripDetachedControlFlags(opts.rawArgs);
    if ((opts.command === "run" || opts.command === "audit") && !hasOutFlag(childArgs)) {
      childArgs.push("--out", resolvedOut);
    }

    const jobToken = crypto.randomBytes(8).toString("hex");
    const logFd = fs.openSync(logPath, "a");
    let childPid = 0;
    try {
      const child = spawn(process.execPath, [opts.cliEntryPath, ...childArgs], {
        cwd: opts.cwd ?? process.cwd(),
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: {
          ...process.env,
          DD_EVAL_DETACHED_CHILD: "1",
          DD_EVAL_JOB_TOKEN: jobToken,
        },
      });
      child.on("error", () => {
        // Prevent unhandled 'error' event after unref
      });
      if (!child.pid) {
        throw new Error("Failed to spawn detached dd-eval child process (no pid)");
      }
      childPid = child.pid;
      child.unref();
    } finally {
      fs.closeSync(logFd);
    }

    const now = new Date().toISOString();
    const record: EvalJobRecord = {
      version: 1,
      pid: childPid,
      token: jobToken,
      command: opts.command,
      status: "running",
      outDir: resolvedOut,
      logPath,
      args: childArgs,
      startedAt: now,
      updatedAt: now,
    };
    writeJobRecord(resolvedOut, record);
    return record;
  });
}

function readLiveSqliteStatus(flowHome: string): {
  stage: string | null;
  runStatus: string | null;
  done: number;
  running: number;
  pending: number;
  failed: number;
} | null {
  const dbPath = path.join(flowHome, "coordinator.sqlite");
  if (!fs.existsSync(dbPath)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const cols = db.prepare("PRAGMA table_info(runs)").all() as Array<{ name?: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    const stageCol = colNames.has("current_stage_id")
      ? "current_stage_id"
      : colNames.has("current_stage")
        ? "current_stage"
        : null;
    const selectStage = stageCol ? `${stageCol} AS current_stage` : "NULL AS current_stage";
    const run = db
      .prepare(`SELECT run_id, status, ${selectStage} FROM runs ORDER BY created_at DESC LIMIT 1`)
      .get() as { run_id?: string; status?: string; current_stage?: string | null } | undefined;
    if (!run?.run_id) return null;
    const counts = db
      .prepare("SELECT status, count(*) AS cnt FROM works WHERE run_id = ? GROUP BY status")
      .all(run.run_id) as Array<{ status: string; cnt: number }>;
    let done = 0;
    let running = 0;
    let pending = 0;
    let failed = 0;
    for (const row of counts) {
      const n = Number(row.cnt ?? 0);
      if (row.status === "done") done += n;
      else if (row.status === "running" || row.status === "waiting_children") running += n;
      else if (row.status === "pending" || row.status === "ready") pending += n;
      else if (row.status === "failed") failed += n;
    }
    return {
      stage: run.current_stage ? String(run.current_stage) : null,
      runStatus: run.status ? String(run.status) : null,
      done,
      running,
      pending,
      failed,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

interface InspectableEvalState {
  evalId?: string;
  caseId?: string;
  status?: string;
  expectedCells?: Array<{ id: string; label: string }>;
  artifacts?: Array<{
    cell: { id: string; label: string };
    flowMetrics?: { runStatus?: string; totalWorks?: number };
    checks?: Array<{ ok: boolean }>;
    error?: string;
  }>;
}

function readLogTail(logPath: string, maxLines = 15): string[] {
  if (!fs.existsSync(logPath)) return [];
  let fd: number | null = null;
  try {
    const stat = fs.statSync(logPath);
    if (stat.size <= 0) return [];
    const maxBytes = 32 * 1024;
    const offset = Math.max(0, stat.size - maxBytes);
    const len = stat.size - offset;
    fd = fs.openSync(logPath, "r");
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, offset);
    const text = buf.toString("utf8");
    const rawLines = text.split(/\r?\n/);
    // Drop partial first line when reading from mid-file
    const lines = (offset > 0 ? rawLines.slice(1) : rawLines).filter((l) => l.trim().length > 0);
    return lines.slice(-maxLines);
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function inspectEvalStatus(evalDir: string): EvalStatusSummary {
  const outDir = path.resolve(evalDir);
  if (!fs.existsSync(outDir)) {
    throw new Error(`Eval directory not found: ${outDir}`);
  }
  const job = readJobRecord(outDir);
  const statePath = path.join(outDir, "eval-state.json");
  let state: InspectableEvalState | null = null;
  if (fs.existsSync(statePath)) {
    try {
      state = JSON.parse(fs.readFileSync(statePath, "utf8")) as InspectableEvalState;
    } catch {
      state = null;
    }
  }

  const reportReady = fs.existsSync(path.join(outDir, "report.json"));
  const artifactById = new Map((state?.artifacts ?? []).map((a) => [a.cell.id, a]));
  const cellDefs: Array<{ id: string; label: string }> =
    Array.isArray(state?.expectedCells) && state.expectedCells.length > 0
      ? state.expectedCells
      : (state?.artifacts ?? []).map((a) => ({ id: a.cell.id, label: a.cell.label }));

  // Discover active cells on disk before their first checkpoint completes
  const cellsRoot = path.join(outDir, "cells");
  if (cellDefs.length === 0 && fs.existsSync(cellsRoot)) {
    for (const entry of fs.readdirSync(cellsRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        cellDefs.push({ id: entry.name, label: entry.name });
      }
    }
  }

  const cells: CellLiveStatus[] = cellDefs.map((c) => {
    const art = artifactById.get(c.id);
    const live = readLiveSqliteStatus(path.join(cellsRoot, c.id, "flow-home"));
    const checksTotal = art?.checks?.length ?? 0;
    const checksPassed = art?.checks?.filter((ch) => ch.ok).length ?? 0;
    const isActivelyResuming = live?.runStatus === "running" && (!art || art.flowMetrics?.runStatus !== "completed");
    const runStatus = isActivelyResuming
      ? "running"
      : (art?.flowMetrics?.runStatus ?? live?.runStatus ?? (art ? "completed" : "pending"));
    return {
      cellId: c.id,
      label: c.label,
      stage: live?.stage ?? (art ? "done" : null),
      runStatus,
      worksDone: live?.done ?? (art?.flowMetrics?.totalWorks ?? 0),
      worksRunning: live?.running ?? 0,
      worksPending: live?.pending ?? 0,
      worksFailed: live?.failed ?? 0,
      checksPassed,
      checksTotal,
      ...(!isActivelyResuming && art?.error ? { error: art.error } : {}),
    };
  });

  const completedCells = (state?.artifacts ?? []).filter(
    (a) => !a.error && a.flowMetrics?.runStatus === "completed",
  ).length;

  let evalStatus = state?.status ?? (reportReady ? "completed" : "unknown");
  if (job?.status === "running") {
    evalStatus = "running";
  } else if (job?.status === "interrupted") {
    evalStatus = "interrupted";
  } else if (job?.status === "failed") {
    evalStatus = "failed";
  }

  const logPath = job?.logPath ?? path.join(outDir, "eval.log");
  const logTail = readLogTail(logPath, 15);

  const executionSummaryReady = fs.existsSync(path.join(outDir, "execution-summary.json"));
  const judging = readJudgingProgress(outDir, cellDefs.length, reportReady);
  const recentEvents = readRecentEvalEvents(outDir, 8);
  const hostSlots = inspectHostSlots();

  return {
    outDir,
    job,
    evalStatus,
    evalId: state?.evalId ?? null,
    caseId: state?.caseId ?? null,
    expectedCells: cellDefs.length,
    completedCells,
    reportReady,
    executionSummaryReady,
    cells,
    judging,
    recentEvents,
    hostSlots,
    logTail,
  };
}

export function renderStatusReport(summary: EvalStatusSummary): string {
  const lines = [
    `Eval Dir: ${summary.outDir}`,
    `Status: ${summary.evalStatus}${summary.job ? ` (pid=${summary.job.pid}, job=${summary.job.status})` : ""}`,
    `Case: ${summary.caseId ?? "-"} | Eval ID: ${summary.evalId ?? "-"} | Report: ${summary.reportReady ? "ready" : summary.executionSummaryReady ? "execution-summary only" : "pending"}`,
    `Progress: ${summary.completedCells}/${summary.expectedCells} completed cells`,
    `Host Slots: cells=${summary.hostSlots.activeCellSlots}, judges=${summary.hostSlots.activeJudgeSlots}${summary.hostSlots.holders.length > 0 ? ` (${formatSlotHolders(summary.hostSlots)})` : ""}`,
  ];
  if (summary.cells.length > 0) {
    lines.push("", "| Cell | Status | Stage | Works (done/run/pend/fail) | Checks |", "|---|---|---|---|---|");
    for (const c of summary.cells) {
      const wTxt = `${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}`;
      const cTxt = c.checksTotal > 0 ? `${c.checksPassed}/${c.checksTotal}` : "-";
      lines.push(`| ${c.label} | ${c.runStatus} | ${c.stage ?? "-"} | ${wTxt} | ${cTxt} |`);
    }
  }
  if (summary.judging.length > 0) {
    lines.push("", "Judging Progress:");
    for (const j of summary.judging) {
      lines.push(`  - ${j.judgeSlug}: ${j.cachedCells}/${j.expectedCells} cells cached (${j.reportReady ? "report ready" : "in progress"})`);
    }
  }
  if (summary.recentEvents.length > 0) {
    lines.push("", "Recent Events:");
    for (const ev of summary.recentEvents) {
      const target = ev.cellId ? ` ${ev.cellId}` : "";
      const judge = ev.judge ? ` [${ev.judge}]` : "";
      lines.push(`  - ${ev.timestamp} ${ev.type}${target}${judge}${ev.message ? ` — ${ev.message}` : ""}`);
    }
  }
  if (summary.logTail.length > 0) {
    lines.push("", "Log tail:", ...summary.logTail.map((l) => `  ${l}`));
  }
  return lines.join("\n");
}
