import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EffortLevel } from "@deksden-com/dd-harness";
import { formatJudgeSlug, parseJudgeSpec } from "./eval-shared.js";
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
  harness?: string | null;
  model?: string | null;
  effort?: string | null;
  modelRevision?: string | null;
  profileName?: string | null;
  flow?: string | null;
  stage: string | null;
  runStatus: string;
  worksDone: number;
  worksRunning: number;
  worksPending: number;
  worksFailed: number;
  worksWaitingQuota?: number;
  quotaResumeAfter?: string | null;
  activeAccounts?: string[];
  accountSwitches?: number;
  activeWorkSlugs?: string[];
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

function isSafeSingleSegment(raw: string): boolean {
  return (
    Boolean(raw) &&
    raw !== "." &&
    raw !== ".." &&
    !raw.includes("/") &&
    !raw.includes("\\") &&
    !raw.includes("\0") &&
    !path.isAbsolute(raw)
  );
}

function parseExpectedJudgeSlugsFromArgs(args: string[] | undefined): string[] {
  if (!args || args.length === 0) return [];
  let fallbackEffort: EffortLevel | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!;
    if (a === "--effort") {
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        fallbackEffort = next as EffortLevel;
        i += 1;
      }
    } else if (a.startsWith("--effort=")) {
      fallbackEffort = a.slice("--effort=".length) as EffortLevel;
    }
  }
  const slugs = new Set<string>();
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!;
    let raw: string | null = null;
    if (a === "--judges" || a === "--judge") {
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        raw = next;
        i += 1;
      }
    } else if (a.startsWith("--judges=")) {
      raw = a.slice("--judges=".length);
    } else if (a.startsWith("--judge=")) {
      raw = a.slice("--judge=".length);
    }
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        slugs.add(formatJudgeSlug(parseJudgeSpec(trimmed, fallbackEffort)));
      } catch {
        // fallback for partial/unrecognized specs
      }
    }
  }
  return Array.from(slugs);
}

function readJudgingProgress(
  outDir: string,
  expectedCells: number,
  primaryReportReady: boolean,
  jobArgs?: string[],
): JudgeProgressStatus[] {
  const results = new Map<string, JudgeProgressStatus>();
  const expectedSlugs = parseExpectedJudgeSlugsFromArgs(jobArgs);
  const expectedSlugSet = new Set(expectedSlugs);
  for (const slug of expectedSlugs) {
    results.set(slug, {
      judgeSlug: slug,
      cachedCells: 0,
      expectedCells,
      reportReady: false,
    });
  }
  const judgmentsRoot = path.join(outDir, "judgments");
  if (fs.existsSync(judgmentsRoot)) {
    for (const entry of fs.readdirSync(judgmentsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !isSafeSingleSegment(entry.name)) continue;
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
      if (!entry.isDirectory() || entry.isSymbolicLink() || !isSafeSingleSegment(entry.name)) continue;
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
  // Batch rejudge writes `<outDir>/<judgeSlug>/report.json` or `<outDir>/<judgeSlug>/<targetSlug>/report.json`
  const ignoredTopDirs = new Set(["cells", "judgments", "reports", "archives", "rejudge-cells"]);
  try {
    for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || ignoredTopDirs.has(entry.name) || !isSafeSingleSegment(entry.name)) continue;
      const entryDir = path.join(outDir, entry.name);
      const hasDirectReport = fs.existsSync(path.join(entryDir, "report.json"));
      if (hasDirectReport) {
        if (expectedSlugSet.size === 1 && !expectedSlugSet.has(entry.name)) {
          const onlySlug = expectedSlugs[0]!;
          const cur = results.get(onlySlug) ?? {
            judgeSlug: onlySlug,
            cachedCells: 0,
            expectedCells,
            reportReady: false,
          };
          cur.cachedCells += 1;
          cur.reportReady = expectedCells > 0 ? cur.cachedCells >= expectedCells : true;
          results.set(onlySlug, cur);
          continue;
        }
        const cur = results.get(entry.name) ?? {
          judgeSlug: entry.name,
          cachedCells: expectedCells,
          expectedCells,
          reportReady: true,
        };
        cur.cachedCells = Math.max(cur.cachedCells, expectedCells);
        cur.reportReady = true;
        results.set(entry.name, cur);
      } else {
        let subReports = 0;
        try {
          for (const sub of fs.readdirSync(entryDir, { withFileTypes: true })) {
            if (!sub.isDirectory() || sub.isSymbolicLink() || !isSafeSingleSegment(sub.name)) continue;
            if (fs.existsSync(path.join(entryDir, sub.name, "report.json"))) {
              subReports += 1;
            }
          }
        } catch {
          // ignore unreadable subdir
        }
        if (subReports > 0) {
          const cur = results.get(entry.name) ?? {
            judgeSlug: entry.name,
            cachedCells: 0,
            expectedCells,
            reportReady: false,
          };
          cur.cachedCells = Math.max(cur.cachedCells, subReports);
          cur.reportReady = expectedCells > 0 ? cur.cachedCells >= expectedCells : true;
          results.set(entry.name, cur);
        }
      }
    }
  } catch {
    // ignore unreadable dir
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
  waitingQuota: number;
  quotaResumeAfter: string | null;
  activeAccounts: string[];
  accountSwitches: number;
  activeWorkSlugs: string[];
} | null {
  const dbPath = path.join(flowHome, "coordinator.sqlite");
  if (!fs.existsSync(dbPath)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 2000;");
    } catch {
      // ignore if pragma unavailable
    }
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
    const workCols = new Set(
      (db.prepare("PRAGMA table_info(works)").all() as Array<{ name?: string }>)
        .map((c) => c.name)
        .filter((n): n is string => Boolean(n)),
    );
    const hasAccountId = workCols.has("account_id");
    const hasResumeAfter = workCols.has("resume_after");
    const counts = db
      .prepare("SELECT status, count(*) AS cnt FROM works WHERE run_id = ? GROUP BY status")
      .all(run.run_id) as Array<{ status: string; cnt: number }>;
    let done = 0;
    let running = 0;
    let pending = 0;
    let failed = 0;
    let waitingQuota = 0;
    for (const row of counts) {
      const n = Number(row.cnt ?? 0);
      if (row.status === "done") done += n;
      else if (row.status === "running" || row.status === "waiting_children") running += n;
      else if (row.status === "waiting_quota") waitingQuota += n;
      else if (row.status === "pending" || row.status === "ready") pending += n;
      else if (row.status === "failed") failed += n;
    }
    const activeRows = db
      .prepare(
        `SELECT seq, slug, stage_id${hasAccountId ? ", account_id" : ""} FROM works WHERE run_id = ? AND status IN ('running', 'waiting_children', 'waiting_quota') ORDER BY seq ASC LIMIT 6`,
      )
      .all(run.run_id) as Array<{ seq?: number; slug?: string; stage_id?: string; account_id?: string | null }>;
    const activeWorkSlugs = activeRows
      .filter((r) => typeof r.slug === "string" && r.slug.length > 0)
      .map((r) => `#${Number(r.seq ?? 0)} ${r.slug}`);
    const activeAccountsSet = new Set<string>();
    for (const r of activeRows) {
      if (typeof r.account_id === "string" && r.account_id.trim()) {
        activeAccountsSet.add(r.account_id.trim());
      }
    }
    let quotaResumeAfter: string | null = null;
    if (hasResumeAfter && waitingQuota > 0) {
      const resumeRows = db
        .prepare("SELECT resume_after FROM works WHERE run_id = ? AND status = 'waiting_quota' AND resume_after IS NOT NULL")
        .all(run.run_id) as Array<{ resume_after?: string | null }>;
      let bestMs: number | null = null;
      for (const rr of resumeRows) {
        if (typeof rr.resume_after !== "string") continue;
        const ms = Date.parse(rr.resume_after);
        if (!Number.isFinite(ms)) continue;
        if (bestMs === null || ms < bestMs) {
          bestMs = ms;
          quotaResumeAfter = rr.resume_after;
        }
      }
    }
    let accountSwitches = 0;
    const hasEvents = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'events'").get(),
    );
    if (hasEvents) {
      const swRow = db
        .prepare("SELECT count(*) AS cnt FROM events WHERE run_id = ? AND type = 'work.account_switched'")
        .get(run.run_id) as { cnt?: number } | undefined;
      accountSwitches = Number(swRow?.cnt ?? 0);
    }
    return {
      stage: run.current_stage ? String(run.current_stage) : null,
      runStatus: run.status ? String(run.status) : null,
      done,
      running,
      pending,
      failed,
      waitingQuota,
      quotaResumeAfter,
      activeAccounts: Array.from(activeAccountsSet).sort(),
      accountSwitches,
      activeWorkSlugs,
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

interface InspectableCellMeta {
  id: string;
  label: string;
  harness?: string | null;
  model?: string | null;
  effort?: string | null;
  modelRevision?: string | null;
  profileName?: string | null;
  flow?: string | null;
}

interface InspectableEvalState {
  evalId?: string;
  caseId?: string;
  status?: string;
  expectedCells?: InspectableCellMeta[];
  artifacts?: Array<{
    cell: InspectableCellMeta;
    flowMetrics?: { runStatus?: string; totalWorks?: number };
    checks?: Array<{ ok: boolean }>;
    error?: string;
  }>;
}

const ALLOWED_LOG_EXTS = new Set([".log", ".txt"]);

export function resolveContainedLogPath(outDir: string, candidate?: string | null): string | null {
  const baseDir = path.resolve(outDir);
  const resolved = candidate ? path.resolve(candidate) : path.join(baseDir, "eval.log");
  const rel = path.relative(baseDir, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_LOG_EXTS.has(ext) && path.basename(resolved) !== "eval.log") return null;
  try {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    const realBase = fs.realpathSync(baseDir);
    const realFile = fs.realpathSync(resolved);
    const realRel = path.relative(realBase, realFile);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) return null;
    return resolved;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return resolved;
    return null;
  }
}

export function readContainedLogTail(
  logPath: string,
  maxBytes = 64 * 1024,
): { sizeBytes: number; truncated: boolean; content: string } {
  let fd: number | null = null;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(logPath, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error("Log path is not a regular file");
    }
    if (stat.size <= 0) {
      return { sizeBytes: 0, truncated: false, content: "" };
    }
    const offset = Math.max(0, stat.size - maxBytes);
    const len = stat.size - offset;
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, offset);
    let text = buf.toString("utf8");
    if (offset > 0) {
      const nl = text.indexOf("\n");
      if (nl >= 0) text = text.slice(nl + 1);
    }
    return { sizeBytes: stat.size, truncated: offset > 0, content: text };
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

export function readLogTail(logPath: string, maxLines = 15): string[] {
  let fd: number | null = null;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(logPath, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0) return [];
    const maxBytes = 32 * 1024;
    const offset = Math.max(0, stat.size - maxBytes);
    const len = stat.size - offset;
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

export function inspectEvalStatus(evalDir: string, opts?: { slotsFile?: string }): EvalStatusSummary {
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
  const rawCellDefs: InspectableCellMeta[] =
    Array.isArray(state?.expectedCells) && state.expectedCells.length > 0
      ? state.expectedCells
      : (state?.artifacts ?? []).map((a) => a.cell);
  const cellDefs: InspectableCellMeta[] = rawCellDefs.filter((c) => isSafeSingleSegment(c.id));

  // Discover active cells on disk before their first checkpoint completes
  const cellsRoot = path.join(outDir, "cells");
  if (cellDefs.length === 0 && fs.existsSync(cellsRoot)) {
    for (const entry of fs.readdirSync(cellsRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && isSafeSingleSegment(entry.name)) {
        cellDefs.push({ id: entry.name, label: entry.name });
      }
    }
  }

  let evalId: string | null = state?.evalId ?? null;
  let caseId: string | null = state?.caseId ?? null;
  let completedCells = (state?.artifacts ?? []).filter(
    (a) => !a.error && a.flowMetrics?.runStatus === "completed",
  ).length;

  const auditSummaryPath = path.join(outDir, "risk-audit-summary.json");
  const isAuditJob = job?.command === "audit" || (!state && !reportReady && fs.existsSync(auditSummaryPath));
  if (isAuditJob) {
    const auditErrorsByCell = new Map<string, number>();
    if (fs.existsSync(auditSummaryPath)) {
      try {
        const auditSum = JSON.parse(fs.readFileSync(auditSummaryPath, "utf8")) as {
          evalId?: string;
          caseId?: string;
          cells?: Array<{ cellId?: string; label?: string; errors?: number }>;
        };
        if (!evalId && auditSum.evalId) evalId = auditSum.evalId;
        if (!caseId && auditSum.caseId) caseId = auditSum.caseId;
        if (Array.isArray(auditSum.cells)) {
          for (const ac of auditSum.cells) {
            if (!ac.cellId || !isSafeSingleSegment(ac.cellId)) continue;
            if (typeof ac.errors === "number" && ac.errors > 0) {
              auditErrorsByCell.set(ac.cellId, ac.errors);
            }
            const existing = cellDefs.find((c) => c.id === ac.cellId);
            if (!existing) {
              cellDefs.push({ id: ac.cellId, label: ac.label ?? ac.cellId });
            } else if (existing.label === existing.id && ac.label) {
              existing.label = ac.label;
            }
          }
        }
      } catch {
        // ignore corrupt summary
      }
    }
    let auditDone = 0;
    let auditFailed = 0;
    const cells: CellLiveStatus[] = cellDefs.map((c) => {
      const hasAuditFile = fs.existsSync(path.join(cellsRoot, c.id, "risk-audit.json"));
      const errCount = auditErrorsByCell.get(c.id) ?? 0;
      if (errCount > 0) auditFailed += 1;
      else if (hasAuditFile) auditDone += 1;
      return {
        cellId: c.id,
        label: c.label,
        harness: c.harness ?? null,
        model: c.model ?? null,
        effort: c.effort ?? null,
        modelRevision: c.modelRevision ?? null,
        profileName: c.profileName ?? null,
        flow: c.flow ?? null,
        stage: "risk-audit",
        runStatus: errCount > 0 ? "failed" : hasAuditFile ? "completed" : job?.status === "running" ? "running" : "pending",
        worksDone: hasAuditFile && errCount === 0 ? 1 : 0,
        worksRunning: !hasAuditFile && errCount === 0 && job?.status === "running" ? 1 : 0,
        worksPending: 0,
        worksFailed: errCount,
        checksPassed: 0,
        checksTotal: 0,
        ...(errCount > 0 ? { error: `${errCount} audit domain error(s)` } : {}),
      };
    });
    completedCells = auditDone;
    let evalStatus =
      job?.status ??
      (auditFailed > 0
        ? "failed"
        : auditDone > 0 && auditDone === cellDefs.length
          ? "completed"
          : "unknown");
    if (job?.status === "running") evalStatus = "running";
    else if (job?.status === "interrupted") evalStatus = "interrupted";
    else if (job?.status === "failed" || auditFailed > 0) evalStatus = "failed";

    const safeLogPath = resolveContainedLogPath(outDir, job?.logPath);
    return {
      outDir,
      job,
      evalStatus,
      evalId,
      caseId,
      expectedCells: cellDefs.length,
      completedCells,
      reportReady: fs.existsSync(auditSummaryPath),
      executionSummaryReady: false,
      cells,
      judging: [],
      recentEvents: readRecentEvalEvents(outDir, 8),
      hostSlots: inspectHostSlots(opts?.slotsFile),
      logTail: safeLogPath ? readLogTail(safeLogPath, 15) : [],
    };
  }

  const cells: CellLiveStatus[] = cellDefs.map((c) => {
    const art = artifactById.get(c.id);
    const live = readLiveSqliteStatus(path.join(cellsRoot, c.id, "flow-home"));
    const checksTotal = art?.checks?.length ?? 0;
    const checksPassed = art?.checks?.filter((ch) => ch.ok).length ?? 0;
    const isActivelyResuming =
      (live?.runStatus === "running" || live?.runStatus === "waiting_quota") &&
      (!art || art.flowMetrics?.runStatus !== "completed") &&
      (!job || job.status === "running");
    const runStatus = isActivelyResuming
      ? "running"
      : live?.runStatus === "running" && job && job.status !== "running"
        ? job.status
        : (art?.flowMetrics?.runStatus ?? live?.runStatus ?? (art ? "completed" : "pending"));
    return {
      cellId: c.id,
      label: c.label,
      harness: c.harness ?? null,
      model: c.model ?? null,
      effort: c.effort ?? null,
      modelRevision: c.modelRevision ?? null,
      profileName: c.profileName ?? null,
      flow: c.flow ?? null,
      stage: live?.stage ?? (art ? "done" : null),
      runStatus,
      worksDone: live?.done ?? (art?.flowMetrics?.totalWorks ?? 0),
      worksRunning: live?.running ?? 0,
      worksPending: live?.pending ?? 0,
      worksFailed: live?.failed ?? 0,
      ...(live?.waitingQuota ? { worksWaitingQuota: live.waitingQuota } : {}),
      ...(live?.quotaResumeAfter ? { quotaResumeAfter: live.quotaResumeAfter } : {}),
      ...(live?.activeAccounts && live.activeAccounts.length > 0 ? { activeAccounts: live.activeAccounts } : {}),
      ...(live?.accountSwitches ? { accountSwitches: live.accountSwitches } : {}),
      ...(live?.activeWorkSlugs && live.activeWorkSlugs.length > 0
        ? { activeWorkSlugs: live.activeWorkSlugs }
        : {}),
      checksPassed,
      checksTotal,
      ...(!isActivelyResuming && art?.error ? { error: art.error } : {}),
    };
  });

  let evalStatus = state?.status ?? (reportReady ? "completed" : "unknown");
  if (job?.status === "running") {
    evalStatus = "running";
  } else if (job?.status === "interrupted") {
    evalStatus = "interrupted";
  } else if (job?.status === "failed") {
    evalStatus = "failed";
  }

  const safeLogPath = resolveContainedLogPath(outDir, job?.logPath);
  const logTail = safeLogPath ? readLogTail(safeLogPath, 15) : [];

  const executionSummaryReady = fs.existsSync(path.join(outDir, "execution-summary.json"));
  const judging = readJudgingProgress(outDir, cellDefs.length, reportReady, job?.args);
  const recentEvents = readRecentEvalEvents(outDir, 8);
  const hostSlots = inspectHostSlots(opts?.slotsFile);

  return {
    outDir,
    job,
    evalStatus,
    evalId,
    caseId,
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
