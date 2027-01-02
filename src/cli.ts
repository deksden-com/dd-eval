#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEvalProfiles } from "./profiles.js";
import { resolveDefaultDdFlowHome } from "./account-pool.js";
import type { EffortLevel } from "@deksden-com/dd-harness";
import type { EvalHarnessProfile } from "./types.js";
import {
  archiveEvalDir,
  buildBenchmarkEntries,
  extractEvalArchive,
  isEvalArchivePath,
  recordBenchmarkEntries,
} from "./archive.js";
import { loadCaseCatalog, loadEvalCase, parseMatrixSpec } from "./case-loader.js";
import { withFileLock } from "./file-lock.js";
import {
  parseProviderConcurrencySpec,
  type ProviderConcurrencyConfig,
  serializeProviderConcurrencySpec,
} from "./host-slots.js";
import {
  assertNoActiveJob,
  inspectEvalStatus,
  jobLockPath,
  readJobRecord,
  renderStatusReport,
  spawnDetachedEval,
  writeJobRecord,
  type SavedRunConfig,
} from "./job.js";
import {
  assertDistinctBenchmarkJudgeKeys,
  type BatchRejudgeItemResult,
  type BatchRejudgeResult,
  type JudgeTargetSpec,
  parseJudgeSpec,
  parseJudgesSpec,
  rejudgeBatch,
  resumeMatrixEval,
  runMatrixEval,
  type SavedEvalState,
} from "./matrix-runner.js";
import { extractRisksFromTargets, renderExtractRisksInboxMarkdown } from "./extract-risks.js";
import { auditEvalTarget, DEFAULT_AUDITOR_SPEC, renderRiskAuditSummaryMarkdown } from "./risk-audit.js";
import { formatSkippedFailedCellsWarning, resolveCellJudgeFailure } from "./judgment-cache.js";
import { maybeRefreshExistingProjection, syncAnalyticsProjection } from "./explorer/analytics-db.js";
import { startEvalUiServer } from "./explorer/http-server.js";
import { runDdEvalMcpServer } from "./mcp/server.js";
import { runDdEvalSetup } from "./setup.js";
import { planInstall, readAntigravityDataArgs, readApp, readInstallRecord } from "@deksden/dd-mcp-apps";
import { renderExecutionSummaryMarkdown, renderMarkdownReport } from "./report.js";
import type { EvalCase, JudgeMode, MatrixEvalReport } from "./types.js";

const IS_DETACHED_CHILD = process.env.DD_EVAL_DETACHED_CHILD === "1";
const DETACHED_JOB_TOKEN = process.env.DD_EVAL_JOB_TOKEN;
delete process.env.DD_EVAL_DETACHED_CHILD;
delete process.env.DD_EVAL_JOB_TOKEN;

const EFFORT_LEVELS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
const JUDGE_MODES = new Set<JudgeMode>(["pipelined", "after-all", "none"]);
const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "skip-grand-judge",
  "prune-repos",
  "update-archive",
  "detach",
  "no-judge",
  "no-wait-host",
  "force",
  "no-detach",
  "no-open",
  "dry-run",
  "rebuild",
]);
const VALUE_FLAGS = new Set([
  "matrix",
  "judge",
  "judges",
  "judge-mode",
  "effort",
  "until",
  "out",
  "library-dir",
  "concurrency",
  "judge-concurrency",
  "provider-concurrency",
  "judge-stage-concurrency",
  "host-max-concurrency",
  "host-wait-timeout",
  "cells",
  "assessment",
  "archive-dir",
  "benchmarks-file",
  "profiles",
  "targets-dir",
  "auditor",
  "audit-dir",
  "catalog",
  "case",
  "domains",
  "port",
  "results-dir",
  "cases-dir",
  "host",
  "cache-dir",
  "db",
]);

const AUDIT_HOST_FLAGS = [
  "provider-concurrency",
  "host-max-concurrency",
  "host-wait-timeout",
  "no-wait-host",
];

const SHARED_HOST_FLAGS = [
  ...AUDIT_HOST_FLAGS,
  "judge-stage-concurrency",
];

const ALLOWED_FLAGS_BY_CMD: Record<string, Set<string>> = {
  list: new Set(["json"]),
  validate: new Set(["json"]),
  run: new Set([
    "matrix",
    "profiles",
    "judge",
    "judges",
    "no-judge",
    "judge-mode",
    "effort",
    "until",
    "out",
    "archive-dir",
    "prune-repos",
    "benchmarks-file",
    "library-dir",
    "concurrency",
    "judge-concurrency",
    ...SHARED_HOST_FLAGS,
    "skip-grand-judge",
    "detach",
    "no-detach",
    "json",
  ]),
  resume: new Set([
    "profiles",
    "judge",
    "judges",
    "no-judge",
    "judge-mode",
    "effort",
    "until",
    "archive-dir",
    "prune-repos",
    "benchmarks-file",
    "library-dir",
    "concurrency",
    "judge-concurrency",
    ...SHARED_HOST_FLAGS,
    "force",
    "skip-grand-judge",
    "detach",
    "no-detach",
    "json",
  ]),
  status: new Set(["json"]),
  archive: new Set(["out", "prune-repos", "json"]),
  rejudge: new Set([
    "targets-dir",
    "out",
    "assessment",
    "audit-dir",
    "judge",
    "judges",
    "effort",
    "profiles",
    "concurrency",
    ...SHARED_HOST_FLAGS,
    "cells",
    "force",
    "update-archive",
    "benchmarks-file",
    "skip-grand-judge",
    "detach",
    "no-detach",
    "json",
  ]),
  audit: new Set([
    "auditor",
    "effort",
    "profiles",
    "out",
    "catalog",
    "domains",
    "cells",
    "concurrency",
    ...AUDIT_HOST_FLAGS,
    "force",
    "detach",
    "no-detach",
    "json",
  ]),
  "extract-risks": new Set([
    "case",
    "catalog",
    "auditor",
    "effort",
    "profiles",
    "out",
    "provider-concurrency",
    "host-wait-timeout",
    "no-wait-host",
    "json",
  ]),
  report: new Set([]),
  ui: new Set(["port", "results-dir", "cases-dir", "cache-dir", "db", "no-open", "json"]),
  "mcp-server": new Set(["results-dir", "cases-dir", "cache-dir", "db"]),
  index: new Set(["results-dir", "cache-dir", "db", "rebuild", "json"]),
  setup: new Set(["results-dir", "cases-dir", "dry-run", "force", "json", "host"]),
};

export function validateCommandFlags(cmd: string | undefined, flags: Record<string, string | boolean>): void {
  if (!cmd) return;
  const allowed = ALLOWED_FLAGS_BY_CMD[cmd];
  if (!allowed) return;
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      throw new Error(`Flag --${key} is not supported for command "${cmd}"`);
    }
  }
}

export function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        const key = a.slice(2, eq);
        const val = a.slice(eq + 1);
        if (!BOOLEAN_FLAGS.has(key) && !VALUE_FLAGS.has(key)) {
          throw new Error(`Unknown flag: --${key}`);
        }
        if (VALUE_FLAGS.has(key) && !val.trim()) {
          throw new Error(`Flag --${key} requires a non-empty value`);
        }
        flags[key] = BOOLEAN_FLAGS.has(key) ? val !== "false" : val;
        continue;
      }
      const key = a.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      if (VALUE_FLAGS.has(key)) {
        const next = args[i + 1];
        if (!next || next.startsWith("--")) {
          throw new Error(`Flag --${key} requires a value`);
        }
        flags[key] = next;
        i += 1;
        continue;
      }
      throw new Error(`Unknown flag: --${key}`);
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function parsePositiveIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(raw.trim())) {
    throw new Error(`Invalid --${name} "${raw}": must be a positive integer`);
  }
  return Number(raw.trim());
}

function parseEffortFlag(flags: Record<string, string | boolean>): EffortLevel | undefined {
  const raw = strFlag(flags, "effort")?.trim();
  if (raw !== undefined && !EFFORT_LEVELS.has(raw as EffortLevel)) {
    throw new Error(`Invalid --effort "${raw}": expected low | medium | high | xhigh | max`);
  }
  return raw as EffortLevel | undefined;
}

function parseNonNegativeIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^(0|[1-9]\d*)$/.test(raw.trim())) {
    throw new Error(`Invalid --${name} "${raw}": must be a non-negative integer`);
  }
  return Number(raw.trim());
}

function parseProviderConcurrencyFlag(raw: string | undefined): ProviderConcurrencyConfig | undefined {
  if (raw === undefined) return undefined;
  return parseProviderConcurrencySpec(raw);
}

function parseCellsFlag(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const cells = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (cells.length === 0) {
    throw new Error("Flag --cells requires at least one cell ID or label");
  }
  return cells;
}

function parseJudgeModeFlag(flags: Record<string, string | boolean>): JudgeMode | undefined {
  const noJudge = flags["no-judge"] === true;
  const rawMode = strFlag(flags, "judge-mode")?.trim();
  if (rawMode !== undefined && !JUDGE_MODES.has(rawMode as JudgeMode)) {
    throw new Error(`Invalid --judge-mode "${rawMode}": expected pipelined | after-all | none`);
  }
  if (noJudge && rawMode && rawMode !== "none") {
    throw new Error(`Cannot combine --no-judge with --judge-mode "${rawMode}"`);
  }
  if (noJudge) return "none";
  return rawMode as JudgeMode | undefined;
}

function resolveRunJudgesAndMode(
  flags: Record<string, string | boolean>,
  fallbackEffort?: EffortLevel,
  profiles?: Record<string, EvalHarnessProfile>,
): { judges: JudgeTargetSpec[]; judgeMode: JudgeMode | undefined; hasExplicitJudges: boolean } {
  const single = strFlag(flags, "judge");
  const multi = strFlag(flags, "judges");
  if (single !== undefined && multi !== undefined) {
    throw new Error("Cannot pass both --judge and --judges simultaneously");
  }
  const explicitMode = parseJudgeModeFlag(flags);
  const hasExplicitJudges = single !== undefined || multi !== undefined;

  if (explicitMode === "none" && hasExplicitJudges) {
    throw new Error("Cannot combine --no-judge / --judge-mode none with --judge or --judges");
  }
  if (!hasExplicitJudges) {
    if (explicitMode === "pipelined" || explicitMode === "after-all") {
      throw new Error(`Flag --judge-mode "${explicitMode}" requires --judge or --judges`);
    }
    return { judges: [], judgeMode: explicitMode ?? "none", hasExplicitJudges: false };
  }

  const judges =
    multi !== undefined
      ? parseJudgesSpec(multi, fallbackEffort, profiles)
      : [parseJudgeSpec(single!, fallbackEffort, profiles)];
  return { judges, judgeMode: explicitMode ?? "pipelined", hasExplicitJudges: true };
}

function resolveCliJudges(
  flags: Record<string, string | boolean>,
  fallbackEffort?: EffortLevel,
  profiles?: Record<string, EvalHarnessProfile>,
): JudgeTargetSpec[] {
  const single = strFlag(flags, "judge");
  const multi = strFlag(flags, "judges");
  if (single !== undefined && multi !== undefined) {
    throw new Error("Cannot pass both --judge and --judges simultaneously");
  }
  if (multi !== undefined) {
    return parseJudgesSpec(multi, fallbackEffort, profiles);
  }
  return [parseJudgeSpec(single ?? "claude", fallbackEffort, profiles)];
}

function judgeFlagsNeedProfiles(flags: Record<string, string | boolean>): boolean {
  const raw = [strFlag(flags, "judge"), strFlag(flags, "judges"), strFlag(flags, "auditor")]
    .filter((v): v is string => Boolean(v))
    .join(",");
  return /(?:^|,)\s*profile:/i.test(raw);
}

export function resolveRejudgeTargets(positionalTargets: string[], targetsDir?: string): string[] {
  const seen = new Set<string>();
  const resolved: string[] = [];
  const addUnique = (p: string): void => {
    const abs = path.resolve(p);
    if (!seen.has(abs)) {
      seen.add(abs);
      resolved.push(abs);
    }
  };

  for (const raw of positionalTargets) {
    if (raw.trim()) addUnique(raw);
  }

  if (targetsDir !== undefined) {
    const dirAbs = path.resolve(targetsDir);
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
      throw new Error(`Targets directory not found: ${dirAbs}`);
    }
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dirAbs, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isFile() && isEvalArchivePath(fullPath)) {
        addUnique(fullPath);
      } else if (stat.isDirectory() && fs.existsSync(path.join(fullPath, "eval-state.json"))) {
        addUnique(fullPath);
      }
    }
  }

  return resolved;
}

function renderBatchRejudgeMarkdown(batch: BatchRejudgeResult): string {
  const lines: string[] = [
    `# Batch Rejudge Summary (${batch.succeeded}/${batch.totalJobs} succeeded, ${batch.failed} failed)`,
    "",
    "| Target | Judge | Eval ID | Top Cell | Status | Out Dir | Time |",
    "|---|---|---|---|---|---|---:|",
  ];
  for (const item of batch.items) {
    const top = item.report?.ranking[0];
    const topTxt = top ? `${top.label} (${top.combinedScore.toFixed(1)})` : "—";
    const failedCells = item.report
      ? item.report.cells.filter((c) => resolveCellJudgeFailure(c).judgeFailed).length
      : 0;
    const statusTxt = item.error
      ? `FAILED: ${item.error.replace(/\|/g, "/")}`
      : failedCells > 0
        ? `OK (JUDGE_ERR: ${failedCells}/${item.report!.cells.length} cells)`
        : "OK";
    lines.push(
      `| ${path.basename(item.target)} | ${item.judgeSlug} | ${item.evalId ?? "—"} | ${topTxt} | ${statusTxt} | ${item.outDir ?? "(temp/in-memory)"} | ${(item.durationMs / 1000).toFixed(1)}s |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function defaultLibraryDir(): string {
  if (process.env.DD_MEMORYBANK) return path.resolve(process.env.DD_MEMORYBANK);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dd-memorybank");
}

function defaultCasesDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cases");
}

function defaultProfilesFile(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "profiles", "hybrid-benchmarks.json");
}

function loadMatrixProfiles(repoRoot: string, explicitProfilesPath?: string): Record<string, EvalHarnessProfile> | undefined {
  const flowHome = resolveDefaultDdFlowHome();
  if (explicitProfilesPath) {
    const resolved = path.resolve(explicitProfilesPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Profiles file not found: ${resolved}`);
    }
    return loadEvalProfiles(flowHome, repoRoot, [defaultProfilesFile(), resolved]);
  }
  const defaults = [defaultProfilesFile()].filter((p) => fs.existsSync(p));
  return loadEvalProfiles(flowHome, repoRoot, defaults);
}

function usage(): string {
  return [
    "dd-eval (v3) — orthogonal 2-axis golden-standard evaluation harness over dd-flow-cli",
    "",
    "Commands:",
    "  dd-eval list [<casesDir>] [--json]",
    "  dd-eval validate <caseDir> [--json]",
    "  dd-eval run <caseDir> --matrix <spec> [--profiles <file>] [--judge <spec> | --judges <spec1,spec2,...> | --no-judge] [--judge-mode <pipelined|after-all|none>] [--effort <low|medium|high|xhigh|max>] [--until <stage>] [--out <dir>] [--archive-dir <dir>] [--prune-repos] [--benchmarks-file <file>] [--library-dir <dir>] [--concurrency <n>] [--judge-concurrency <n>] [--provider-concurrency <n|p:n,...>] [--judge-stage-concurrency <n>] [--host-max-concurrency <n>] [--host-wait-timeout <ms>] [--no-wait-host] [--skip-grand-judge] [--no-detach | --detach=false] [--json]  (detached by default)",
    "  dd-eval resume <evalDir> [--profiles <file>] [--judge <spec> | --judges <spec1,spec2,...> | --no-judge] [--judge-mode <pipelined|after-all|none>] [--effort <low|medium|high|xhigh|max>] [--until <stage>] [--archive-dir <dir>] [--prune-repos] [--benchmarks-file <file>] [--library-dir <dir>] [--concurrency <n>] [--judge-concurrency <n>] [--provider-concurrency <n|p:n,...>] [--judge-stage-concurrency <n>] [--host-max-concurrency <n>] [--host-wait-timeout <ms>] [--no-wait-host] [--force] [--skip-grand-judge] [--no-detach | --detach=false] [--json]  (detached by default)",
    "  dd-eval status <evalDir> [--json]",
    "  dd-eval archive <evalDir> [--out <file.tar.zst>] [--prune-repos] [--json]",
    "  dd-eval rejudge <target1> [target2 ...] [--targets-dir <dir>] [--audit-dir <dir>] [--cells <id1,id2,...>] [--force] [--out <dir>] [--assessment <file>] [--judge <spec> | --judges <spec1,spec2,...>] [--profiles <file>] [--effort <low|medium|high|xhigh|max>] [--concurrency <n>] [--provider-concurrency <n|p:n,...>] [--judge-stage-concurrency <n>] [--host-max-concurrency <n>] [--host-wait-timeout <ms>] [--no-wait-host] [--update-archive] [--benchmarks-file <file>] [--skip-grand-judge] [--no-detach | --detach=false] [--json]  (detached by default; --benchmarks-file upserts per cell including with --cells)",
    "  dd-eval audit <evalDir|archive.tar.zst> [--auditor <harness:model@effort|profile:<name>>] [--profiles <file>] [--effort <low|medium|high|xhigh|max>] [--catalog <dir>] [--domains <d1,d2>] [--cells <c1,c2>] [--out <dir>] [--concurrency <n>] [--provider-concurrency <n|p:n,...>] [--host-max-concurrency <n>] [--host-wait-timeout <ms>] [--no-wait-host] [--force] [--no-detach | --detach=false] [--json]  (detached by default)",
    "  dd-eval extract-risks <target1> [target2 ...] [--case <caseId>] [--catalog <dir>] [--auditor <harness:model@effort|profile:<name>>] [--profiles <file>] [--effort <low|medium|high|xhigh|max>] [--out <file.md>] [--provider-concurrency <n|p:n,...>] [--host-wait-timeout <ms>] [--no-wait-host] [--json]",
    "  dd-eval report <evalDir|archive.tar.zst>",
    "  dd-eval ui [--port <n>] [--results-dir <dir>] [--cases-dir <dir>] [--cache-dir <dir>] [--db <file>] [--no-open] [--json]",
    "  dd-eval mcp-server [--results-dir <dir>] [--cases-dir <dir>] [--cache-dir <dir>] [--db <file>]",
    "  dd-eval index [--results-dir <dir>] [--cache-dir <dir>] [--db <file>] [--rebuild] [--json]",
    "  dd-eval setup [--host antigravity] [--results-dir <dir>] [--cases-dir <dir>] [--dry-run] [--force] [--json]",
    "  dd-eval setup --host chatgpt [--results-dir <dir>] [--cases-dir <dir>] [--dry-run] [--json]  (--force is not supported)",
  ].join("\n");
}

function currentCliEntryPath(): string {
  return fileURLToPath(import.meta.url);
}

export function resolveShouldDetach(flags: Record<string, string | boolean>): boolean {
  if (flags.detach === true && flags["no-detach"] === true) {
    throw new Error("Cannot combine --detach with --no-detach");
  }
  if (flags["no-detach"] === true || flags.detach === false) {
    return false;
  }
  return true;
}

async function maybeHandleDetach(
  command: "run" | "rejudge" | "resume" | "audit",
  outDir: string,
  flags: Record<string, string | boolean>,
  argv: string[],
  asJson: boolean,
): Promise<boolean> {
  if (IS_DETACHED_CHILD || !resolveShouldDetach(flags)) {
    return false;
  }
  const job = await spawnDetachedEval({
    cliEntryPath: currentCliEntryPath(),
    rawArgs: argv,
    outDir,
    command,
  });
  if (asJson) {
    console.log(JSON.stringify(job, null, 2));
  } else {
    console.log(`Detached dd-eval ${command} started (pid=${job.pid})`);
    console.log(`  Out: ${job.outDir}`);
    console.log(`  Log: ${job.logPath}`);
    console.log(`  Status: dd-eval status ${job.outDir}`);
    console.log(`  Tip: pass --no-detach (or --detach=false) to run in foreground`);
  }
  return true;
}

async function withTrackedJob<T>(
  outDir: string,
  command: "run" | "rejudge" | "resume" | "audit",
  argv: string[],
  fn: () => Promise<T>,
): Promise<T> {
  const baseRecord = await withFileLock(jobLockPath(outDir), undefined, () => {
    assertNoActiveJob(outDir);
    const existing = readJobRecord(outDir);
    const now = new Date().toISOString();
    const isSameDetachedInstance =
      existing &&
      existing.pid === process.pid &&
      Boolean(DETACHED_JOB_TOKEN) &&
      existing.token === DETACHED_JOB_TOKEN;
    const record = isSameDetachedInstance
      ? { ...existing, command, status: "running" as const, updatedAt: now }
      : {
          version: 1 as const,
          pid: process.pid,
          ...(DETACHED_JOB_TOKEN ? { token: DETACHED_JOB_TOKEN } : {}),
          command,
          status: "running" as const,
          outDir: path.resolve(outDir),
          logPath: path.join(path.resolve(outDir), "eval.log"),
          args: argv,
          startedAt: now,
          updatedAt: now,
        };
    writeJobRecord(outDir, record);
    return record;
  });
  try {
    const res = await fn();
    const doneAt = new Date().toISOString();
    await withFileLock(jobLockPath(outDir), undefined, () => {
      writeJobRecord(outDir, {
        ...baseRecord,
        status: "completed",
        updatedAt: doneAt,
        finishedAt: doneAt,
      });
    });
    return res;
  } catch (err) {
    const failAt = new Date().toISOString();
    try {
      await withFileLock(jobLockPath(outDir), undefined, () => {
        writeJobRecord(outDir, {
          ...baseRecord,
          status: "failed",
          updatedAt: failAt,
          finishedAt: failAt,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } catch {
      // preserve original failure
    }
    throw err;
  }
}

function finalizeRunOutput(opts: {
  outDir: string;
  evalCase: EvalCase;
  report: MatrixEvalReport;
  additionalResults: BatchRejudgeItemResult[];
  archiveDir?: string;
  pruneRepos: boolean;
  benchmarksFile?: string;
  asJson: boolean;
}): void {
  let savedArchivePath: string | null = null;
  if (opts.archiveDir) {
    const arch = archiveEvalDir(opts.outDir, {
      outDir: path.resolve(opts.archiveDir),
      pruneRepos: opts.pruneRepos,
    });
    savedArchivePath = arch.archivePath;
  } else if (opts.pruneRepos) {
    const arch = archiveEvalDir(opts.outDir, { pruneRepos: true });
    savedArchivePath = arch.archivePath;
  }

  if (opts.benchmarksFile && opts.report.judgeMode !== "none") {
    const makeWarnSkipped = (evalId: string, judgeSlug: string) =>
      (skipped: Array<{ cellId: string; stages: string[] }>): void => {
        console.error(formatSkippedFailedCellsWarning(skipped, { evalId, judgeSlug }));
      };
    const primarySlug = `${opts.report.judgeHarness}${opts.report.judgeModel ? `:${opts.report.judgeModel}` : ""}`;
    const allEntries = [
      ...buildBenchmarkEntries(opts.report, opts.evalCase, savedArchivePath, {
        onSkippedFailedCells: makeWarnSkipped(opts.report.evalId, primarySlug),
      }),
      ...opts.additionalResults.flatMap((extra) =>
        extra.report
          ? buildBenchmarkEntries(extra.report, opts.evalCase, savedArchivePath, {
              onSkippedFailedCells: makeWarnSkipped(extra.report.evalId, extra.judgeSlug),
            })
          : [],
      ),
    ];
    recordBenchmarkEntries(opts.benchmarksFile, allEntries);
    maybeRefreshExistingProjection(path.dirname(path.resolve(opts.benchmarksFile)));
  }

  if (opts.asJson) {
    console.log(
      JSON.stringify(
        {
          outDir: opts.outDir,
          archivePath: savedArchivePath,
          ...(opts.report.executionSummary ? { executionSummary: opts.report.executionSummary } : {}),
          report: opts.report,
          ...(opts.additionalResults.length > 0
            ? {
                additionalReports: opts.additionalResults.map((r) => ({
                  judge: r.judgeSlug,
                  outDir: r.outDir,
                  error: r.error,
                  report: r.report,
                })),
              }
            : {}),
        },
        null,
        2,
      ),
    );
  } else if (opts.report.judgeMode === "none" && opts.report.executionSummary) {
    console.log(renderExecutionSummaryMarkdown(opts.report.executionSummary));
    console.log(
      `Saved execution summary to ${path.join(opts.outDir, "execution-summary.md")} and ${path.join(opts.outDir, "execution-summary.json")}`,
    );
    if (savedArchivePath) {
      console.log(`Archived eval to ${savedArchivePath}`);
    }
  } else {
    console.log(renderMarkdownReport(opts.report));
    console.log(`Saved report to ${path.join(opts.outDir, "report.md")} and ${path.join(opts.outDir, "report.json")}`);
    for (const extra of opts.additionalResults) {
      if (extra.error) {
        console.error(`Additional judge "${extra.judgeSlug}" failed: ${extra.error}`);
      } else if (extra.outDir) {
        console.log(`Saved additional judge "${extra.judgeSlug}" report to ${extra.outDir}`);
      }
    }
    if (savedArchivePath) {
      console.log(`Archived eval to ${savedArchivePath}`);
    }
  }
  const anyAdditionalFailed = opts.additionalResults.some((r) => r.error !== null);
  const allCellsFailed =
    opts.report.cells.length > 0 &&
    opts.report.cells.every((c) => Boolean(c.error) || c.flowMetrics.runStatus !== "completed");
  if (allCellsFailed || anyAdditionalFailed) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(usage());
    return;
  }

  const { positional, flags } = parseFlags(argv);
  const asJson = flags.json === true;
  const cmd = positional[0];
  validateCommandFlags(cmd, flags);

  if (cmd === "list") {
    const casesDir = positional[1] ? path.resolve(positional[1]) : defaultCasesDir();
    const cases = loadCaseCatalog(casesDir);
    if (asJson) {
      console.log(
        JSON.stringify(
          cases.map((c) => ({
            id: c.id,
            title: c.title ?? null,
            tier: c.tier ?? null,
            complexity: c.complexity ?? null,
            tags: c.tags ?? [],
            targetAspects: c.targetAspects ?? [],
            estimatedMinutes: c.estimatedMinutes ?? null,
            checks: c.checks.length,
            scopes: Object.keys(c.assessment.scopes),
          })),
          null,
          2,
        ),
      );
    } else {
      console.log("| Tier | Complexity | Case ID | Title | Est. Min | Tags |");
      console.log("|---|---:|---|---|---:|---|");
      for (const c of cases) {
        console.log(
          `| ${c.tier ?? "-"} | ${c.complexity ?? "-"} | ${c.id} | ${c.title ?? "-"} | ${c.estimatedMinutes ?? "-"} | ${(c.tags ?? []).join(", ")} |`,
        );
      }
    }
    return;
  }

  if (cmd === "validate") {
    const caseDir = positional[1];
    if (!caseDir) throw new Error("Usage: dd-eval validate <caseDir>");
    const c = loadEvalCase(caseDir);
    const summary = {
      ok: true,
      id: c.id,
      repo: c.repo,
      baseRef: c.baseRef,
      flow: c.flow,
      stopAfterStage: c.stopAfterStage ?? null,
      checks: c.checks.length,
      hitlRules: c.hitl.rules.length,
      scopes: Object.keys(c.assessment.scopes),
    };
    console.log(asJson ? JSON.stringify(summary, null, 2) : `VALID case "${c.id}" (scopes: ${summary.scopes.join(", ")})`);
    return;
  }

  if (cmd === "run") {
    const caseDir = positional[1];
    const matrixRaw = strFlag(flags, "matrix");
    if (!caseDir || !matrixRaw) {
      throw new Error("Usage: dd-eval run <caseDir> --matrix <codex,claude,...> [--judge <spec> | --judges <s1,s2> | --no-judge] [--out <dir>]");
    }
    const evalCase = loadEvalCase(caseDir);
    const cells = parseMatrixSpec(matrixRaw);
    const effort = parseEffortFlag(flags);
    const explicitProfiles = strFlag(flags, "profiles");
    const profiles =
      explicitProfiles || cells.some((c) => Boolean(c.profileName)) || judgeFlagsNeedProfiles(flags)
        ? loadMatrixProfiles(evalCase.caseDir, explicitProfiles)
        : undefined;
    // For `run`, --effort controls candidate cells; judges stay at default effort unless explicitly specified via @effort
    const { judges, judgeMode } = resolveRunJudgesAndMode(flags, undefined, profiles);
    const primaryJudge = judges[0];
    const additionalJudges = judges.slice(1);
    const benchmarksFile = strFlag(flags, "benchmarks-file");
    if (benchmarksFile && judgeMode === "none") {
      throw new Error(
        `Flag --benchmarks-file requires judging on "run" (pass --judge / --judges, or omit --benchmarks-file and pass it to "dd-eval rejudge")`,
      );
    }
    if (benchmarksFile && judges.length > 0) {
      assertDistinctBenchmarkJudgeKeys(judges);
    }
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const outDir = path.resolve(strFlag(flags, "out") ?? path.join(process.cwd(), "results", `${evalCase.id}-${ts}`));
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const judgeConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-concurrency"), "judge-concurrency");
    const providerConcurrency = parseProviderConcurrencyFlag(strFlag(flags, "provider-concurrency"));
    const judgeStageConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-stage-concurrency"), "judge-stage-concurrency");
    const hostMaxConcurrency = parsePositiveIntFlag(strFlag(flags, "host-max-concurrency"), "host-max-concurrency");
    const hostWaitTimeoutMs = parseNonNegativeIntFlag(strFlag(flags, "host-wait-timeout"), "host-wait-timeout");
    const noWaitHost = flags["no-wait-host"] === true;
    const libraryDir = path.resolve(strFlag(flags, "library-dir") ?? defaultLibraryDir());
    const archiveDir = strFlag(flags, "archive-dir");
    const pruneRepos = flags["prune-repos"] === true;
    const stopAfterStage = strFlag(flags, "until");
    const skipGrandJudge = flags["skip-grand-judge"] === true;

    if (await maybeHandleDetach("run", outDir, flags, argv, asJson)) {
      return;
    }

    const runConfig: SavedRunConfig = {
      ...(strFlag(flags, "judge") ? { judgeSpec: strFlag(flags, "judge") } : {}),
      ...(strFlag(flags, "judges") ? { judgesSpec: strFlag(flags, "judges") } : {}),
      ...(judgeMode ? { judgeMode } : {}),
      ...(effort ? { effort } : {}),
      ...(concurrency ? { concurrency } : {}),
      ...(judgeConcurrency ? { judgeConcurrency } : {}),
      ...(providerConcurrency ? { providerConcurrency: serializeProviderConcurrencySpec(providerConcurrency) } : {}),
      ...(judgeStageConcurrency ? { judgeStageConcurrency } : {}),
      ...(hostMaxConcurrency ? { hostMaxConcurrency } : {}),
      ...(hostWaitTimeoutMs !== undefined ? { hostWaitTimeoutMs } : {}),
      ...(noWaitHost ? { noWaitHost: true } : {}),
      ...(explicitProfiles ? { profilesPath: path.resolve(explicitProfiles) } : {}),
      libraryDir,
      ...(stopAfterStage ? { stopAfterStage } : {}),
      ...(archiveDir ? { archiveDir: path.resolve(archiveDir) } : {}),
      ...(pruneRepos ? { pruneRepos: true } : {}),
      ...(benchmarksFile ? { benchmarksFile: path.resolve(benchmarksFile) } : {}),
      ...(skipGrandJudge ? { skipGrandJudge: true } : {}),
    };

    const additionalResults: BatchRejudgeItemResult[] = [];
    const report = await withTrackedJob(outDir, "run", argv, async () => {
      const rep = await runMatrixEval({
        evalCase,
        cells,
        outDir,
        runConfig,
        libraryDir,
        ...(primaryJudge
          ? {
              judgeHarness: primaryJudge.harness,
              judgeModel: primaryJudge.model,
              judgeEffort: primaryJudge.effort,
              judgeProfile: primaryJudge.profile,
              judgeProfileName: primaryJudge.profileName,
            }
          : {}),
        additionalJudges,
        judgeMode,
        onAdditionalJudgeResult: (item) => additionalResults.push(item),
        effort,
        profiles,
        concurrency,
        judgeConcurrency,
        providerConcurrency,
        judgeStageConcurrency,
        hostMaxConcurrency,
        hostWaitTimeoutMs,
        noWaitHost,
        stopAfterStage,
        skipGrandJudge,
      });
      finalizeRunOutput({
        outDir,
        evalCase,
        report: rep,
        additionalResults,
        archiveDir,
        pruneRepos,
        benchmarksFile,
        asJson,
      });
      return rep;
    });
    void report;
    return;
  }

  if (cmd === "resume") {
    const targetDir = positional[1];
    if (!targetDir) {
      throw new Error("Usage: dd-eval resume <evalDir> [--detach] [--judge ...] [--no-judge] [--json]");
    }
    const evalDir = path.resolve(targetDir);
    const statePath = path.join(evalDir, "eval-state.json");
    if (!fs.existsSync(statePath)) {
      throw new Error(`Missing eval-state.json in ${evalDir}`);
    }
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8")) as SavedEvalState;
    const effort = parseEffortFlag(flags);
    const explicitMode = parseJudgeModeFlag(flags);
    const hasCustomJudge = flags.judge !== undefined || flags.judges !== undefined;
    if (explicitMode === "none" && hasCustomJudge) {
      throw new Error("Cannot combine --no-judge / --judge-mode none with --judge or --judges");
    }
    const explicitProfiles = strFlag(flags, "profiles") ?? saved.runConfig?.profilesPath;
    const cellsNeedProfiles =
      (saved.expectedCells ?? saved.artifacts.map((a) => a.cell)).some((c) => Boolean(c.profileName));
    const savedJudgeNeedsProfiles =
      /(?:^|,)\s*profile:/i.test([saved.runConfig?.judgeSpec, saved.runConfig?.judgesSpec].filter(Boolean).join(","));
    const profiles =
      explicitProfiles || cellsNeedProfiles || judgeFlagsNeedProfiles(flags) || savedJudgeNeedsProfiles
        ? loadMatrixProfiles(saved.caseDir, explicitProfiles)
        : undefined;
    const judges = hasCustomJudge ? resolveCliJudges(flags, undefined, profiles) : [];
    const primaryJudge = judges[0];
    const additionalJudges = judges.length > 1 ? judges.slice(1) : undefined;
    const effectiveMode = explicitMode ?? (hasCustomJudge ? "pipelined" : saved.runConfig?.judgeMode);
    if (strFlag(flags, "benchmarks-file") && effectiveMode === "none") {
      throw new Error(
        `Flag --benchmarks-file cannot be combined with --no-judge / --judge-mode none on "resume"`,
      );
    }
    if (
      (effectiveMode === "pipelined" || effectiveMode === "after-all") &&
      !hasCustomJudge &&
      !saved.runConfig?.judgeSpec &&
      !saved.runConfig?.judgesSpec
    ) {
      throw new Error(`Cannot resume with --judge-mode "${effectiveMode}" without --judge/--judges (saved run had no judge)`);
    }
    const benchmarksFile =
      effectiveMode === "none" ? undefined : (strFlag(flags, "benchmarks-file") ?? saved.runConfig?.benchmarksFile);
    if (benchmarksFile && judges.length > 0) {
      assertDistinctBenchmarkJudgeKeys(judges);
    }

    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const judgeConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-concurrency"), "judge-concurrency");
    const providerConcurrency = parseProviderConcurrencyFlag(strFlag(flags, "provider-concurrency"));
    const judgeStageConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-stage-concurrency"), "judge-stage-concurrency");
    const hostMaxConcurrency = parsePositiveIntFlag(strFlag(flags, "host-max-concurrency"), "host-max-concurrency");
    const hostWaitTimeoutMs = parseNonNegativeIntFlag(strFlag(flags, "host-wait-timeout"), "host-wait-timeout");
    const noWaitHost = flags["no-wait-host"] === true ? true : undefined;
    const forceRejudge = flags.force === true ? true : undefined;
    const explicitLibraryDir = strFlag(flags, "library-dir");
    const libraryDir = explicitLibraryDir
      ? path.resolve(explicitLibraryDir)
      : saved.runConfig?.libraryDir
        ? path.resolve(saved.runConfig.libraryDir)
        : defaultLibraryDir();

    if (await maybeHandleDetach("resume", evalDir, flags, argv, asJson)) {
      return;
    }

    const additionalResults: BatchRejudgeItemResult[] = [];
    await withTrackedJob(evalDir, "resume", argv, async () => {
      const { evalCase, savedConfig, report } = await resumeMatrixEval({
        evalDir,
        profiles,
        ...(explicitProfiles ? { profilesPath: path.resolve(explicitProfiles) } : {}),
        ...(primaryJudge ? { judgeHarness: primaryJudge.harness, judgeModel: primaryJudge.model, judgeEffort: primaryJudge.effort, judgeProfile: primaryJudge.profile, judgeProfileName: primaryJudge.profileName } : {}),
        ...(additionalJudges ? { additionalJudges } : {}),
        ...(effectiveMode ? { judgeMode: effectiveMode } : {}),
        onAdditionalJudgeResult: (item) => additionalResults.push(item),
        effort,
        libraryDir,
        concurrency,
        judgeConcurrency,
        providerConcurrency,
        judgeStageConcurrency,
        hostMaxConcurrency,
        hostWaitTimeoutMs,
        noWaitHost,
        forceRejudge,
        stopAfterStage: strFlag(flags, "until"),
        skipGrandJudge: flags["skip-grand-judge"] === true ? true : undefined,
      });

      finalizeRunOutput({
        outDir: evalDir,
        evalCase,
        report,
        additionalResults,
        archiveDir: strFlag(flags, "archive-dir") ?? savedConfig?.archiveDir,
        pruneRepos: flags["prune-repos"] === true || savedConfig?.pruneRepos === true,
        benchmarksFile,
        asJson,
      });
    });
    return;
  }

  if (cmd === "status") {
    const evalDir = positional[1];
    if (!evalDir) {
      throw new Error("Usage: dd-eval status <evalDir> [--json]");
    }
    const summary = inspectEvalStatus(evalDir);
    console.log(asJson ? JSON.stringify(summary, null, 2) : renderStatusReport(summary));
    return;
  }

  if (cmd === "archive") {
    const evalDir = positional[1];
    if (!evalDir) throw new Error("Usage: dd-eval archive <evalDir> [--out <file>] [--prune-repos] [--json]");
    const res = archiveEvalDir(evalDir, {
      outPath: strFlag(flags, "out"),
      pruneRepos: flags["prune-repos"] === true,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`Archived ${evalDir} -> ${res.archivePath} (${res.codec}, ${(res.sizeBytes / 1024).toFixed(1)} KB)`);
    }
    return;
  }

  if (cmd === "rejudge") {
    const targets = resolveRejudgeTargets(positional.slice(1), strFlag(flags, "targets-dir"));
    if (targets.length === 0) {
      throw new Error(
        "Usage: dd-eval rejudge <target1> [target2 ...] [--targets-dir <dir>] [--cells <id1,id2>] [--force] [--out <dir>] [--assessment <file>] [--judge <spec> | --judges <spec1,spec2,...>] [--effort <low|medium|high|xhigh|max>] [--concurrency <n>] [--provider-concurrency <n|p:n,...>] [--judge-stage-concurrency <n>] [--host-max-concurrency <n>] [--host-wait-timeout <ms>] [--no-wait-host] [--update-archive] [--benchmarks-file <file>] [--skip-grand-judge] [--json]",
      );
    }
    const effort = parseEffortFlag(flags);
    const profiles = judgeFlagsNeedProfiles(flags)
      ? loadMatrixProfiles(process.cwd(), strFlag(flags, "profiles"))
      : undefined;
    const judges = resolveCliJudges(flags, effort, profiles);
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const providerConcurrency = parseProviderConcurrencyFlag(strFlag(flags, "provider-concurrency"));
    const judgeStageConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-stage-concurrency"), "judge-stage-concurrency");
    const hostMaxConcurrency = parsePositiveIntFlag(strFlag(flags, "host-max-concurrency"), "host-max-concurrency");
    const hostWaitTimeoutMs = parseNonNegativeIntFlag(strFlag(flags, "host-wait-timeout"), "host-wait-timeout");
    const noWaitHost = flags["no-wait-host"] === true;
    const cells = parseCellsFlag(strFlag(flags, "cells"));
    const force = flags.force === true;
    const updateArchive = flags["update-archive"] === true;
    if (updateArchive && judges.length > 1) {
      throw new Error("Cannot combine --update-archive with multiple judges (use --out <dir> instead)");
    }
    if (updateArchive && cells && cells.length > 0) {
      throw new Error("Cannot combine --update-archive with partial --cells subset rejudge");
    }
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const isSingleDirTarget =
      targets.length === 1 && fs.existsSync(targets[0]!) && fs.statSync(targets[0]!).isDirectory();
    const jobOutDir = path.resolve(
      strFlag(flags, "out") ??
        (isSingleDirTarget
          ? cells
            ? path.join(targets[0]!, "rejudge-cells", `job-${ts}-${process.pid}`)
            : targets[0]!
          : path.join(process.cwd(), "results", `rejudge-${ts}`)),
    );

    if (await maybeHandleDetach("rejudge", jobOutDir, flags, argv, asJson)) {
      return;
    }

    const batch = await withTrackedJob(jobOutDir, "rejudge", argv, async () => {
      const res = await rejudgeBatch({
        targets,
        judges,
        assessmentPath: strFlag(flags, "assessment"),
        auditDir: strFlag(flags, "audit-dir"),
        outDir: strFlag(flags, "out"),
        updateArchive,
        benchmarksFile: strFlag(flags, "benchmarks-file"),
        concurrency,
        providerConcurrency,
        judgeStageConcurrency,
        cells,
        force,
        hostMaxConcurrency,
        hostWaitTimeoutMs,
        noWaitHost,
        skipGrandJudge: flags["skip-grand-judge"] === true,
      });

      if (targets.length === 1 && judges.length === 1) {
        const only = res.items[0]!;
        if (only.error || !only.report) {
          throw new Error(only.error ?? "Rejudge failed");
        }
        return res;
      }

      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(renderBatchRejudgeMarkdown(res));
      }
      if (res.failed > 0) {
        throw new Error(`${res.failed}/${res.totalJobs} rejudge job(s) failed`);
      }
      return res;
    });

    if (targets.length === 1 && judges.length === 1) {
      const only = batch.items[0]!;
      if (asJson) {
        console.log(JSON.stringify(only.report, null, 2));
      } else {
        console.log(renderMarkdownReport(only.report!));
      }
    }
    const benchFile = strFlag(flags, "benchmarks-file");
    if (benchFile) {
      maybeRefreshExistingProjection(path.dirname(path.resolve(benchFile)));
    }
    return;
  }

  if (cmd === "audit") {
    const target = positional[1];
    if (!target) {
      throw new Error(
        "Usage: dd-eval audit <evalDir|archive.tar.zst> [--auditor <spec>] [--effort <low|medium|high|xhigh|max>] [--catalog <dir>] [--domains <d1,d2>] [--cells <c1,c2>] [--out <dir>] [--concurrency <n>] [--force] [--no-detach | --detach=false] [--json]",
      );
    }
    const resolvedTarget = path.resolve(target);
    if (!fs.existsSync(resolvedTarget)) {
      throw new Error(`Audit target not found: ${resolvedTarget}`);
    }
    const effort = parseEffortFlag(flags);
    const rawAuditor = strFlag(flags, "auditor");
    const profiles = judgeFlagsNeedProfiles(flags)
      ? loadMatrixProfiles(process.cwd(), strFlag(flags, "profiles"))
      : undefined;
    const auditorSpec = rawAuditor
      ? parseJudgeSpec(rawAuditor, effort, profiles)
      : (() => {
          const def = parseJudgeSpec(DEFAULT_AUDITOR_SPEC);
          return { ...def, effort: effort ?? def.effort };
        })();
    const parseDomainsFlag = (raw: string | undefined): string[] | undefined => {
      if (raw === undefined) return undefined;
      const items = raw.split(",").map((s) => s.trim()).filter(Boolean);
      if (items.length === 0) throw new Error("Flag --domains requires at least one domain ID");
      return items;
    };
    const domains = parseDomainsFlag(strFlag(flags, "domains"));
    const cells = parseCellsFlag(strFlag(flags, "cells"));
    const explicitOut = strFlag(flags, "out");
    const auditOutDir = explicitOut
      ? path.resolve(explicitOut)
      : isEvalArchivePath(resolvedTarget)
        ? path.join(
            path.dirname(resolvedTarget),
            `audit-${path.basename(resolvedTarget).replace(/\.(tar\.zst|tzst|tar\.gz|tgz)$/i, "")}`,
          )
        : resolvedTarget;

    if (await maybeHandleDetach("audit", auditOutDir, flags, argv, asJson)) {
      return;
    }

    const res = await withTrackedJob(auditOutDir, "audit", argv, async () =>
      auditEvalTarget({
        target: resolvedTarget,
        outDir: auditOutDir,
        catalogDir: strFlag(flags, "catalog"),
        auditorSpec,
        effort,
        domains,
        cells,
        force: flags.force === true,
        concurrency: parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency"),
        providerConcurrency: parseProviderConcurrencyFlag(strFlag(flags, "provider-concurrency")),
        hostMaxConcurrency: parsePositiveIntFlag(strFlag(flags, "host-max-concurrency"), "host-max-concurrency"),
        hostWaitTimeoutMs: parseNonNegativeIntFlag(strFlag(flags, "host-wait-timeout"), "host-wait-timeout"),
        noWaitHost: flags["no-wait-host"] === true,
      }),
    );
    if (asJson) {
      console.log(JSON.stringify(res.summary, null, 2));
    } else {
      console.log(renderRiskAuditSummaryMarkdown(res.summary));
      console.log(`Saved domain risk audits to ${res.outDir}`);
      console.log(`Pass into judging: dd-eval rejudge ${target} --audit-dir ${res.outDir} --judges claude,codex,agy`);
    }
    if (res.summary.cells.some((c) => c.errorCount > 0)) {
      process.exitCode = 1;
    }
    const auditParent = path.dirname(auditOutDir);
    maybeRefreshExistingProjection(
      path.basename(auditParent) === "archives" ? path.dirname(auditParent) : auditParent,
    );
    return;
  }

  if (cmd === "extract-risks") {
    const targets = positional.slice(1).filter((s) => s.trim().length > 0);
    if (targets.length === 0) {
      throw new Error(
        "Usage: dd-eval extract-risks <target1> [target2 ...] [--case <caseId>] [--catalog <dir>] [--auditor <spec>] [--effort <low|medium|high|xhigh|max>] [--out <file.md>] [--json]",
      );
    }
    const effort = parseEffortFlag(flags);
    const rawAuditor = strFlag(flags, "auditor");
    const profiles = judgeFlagsNeedProfiles(flags)
      ? loadMatrixProfiles(process.cwd(), strFlag(flags, "profiles"))
      : undefined;
    const auditorSpec = rawAuditor
      ? parseJudgeSpec(rawAuditor, effort, profiles)
      : (() => {
          const def = parseJudgeSpec(DEFAULT_AUDITOR_SPEC);
          return { ...def, effort: effort ?? def.effort };
        })();
    const res = await extractRisksFromTargets({
      targets,
      caseId: strFlag(flags, "case"),
      catalogDir: strFlag(flags, "catalog"),
      auditorSpec,
      effort,
      outPath: strFlag(flags, "out"),
      providerConcurrency: parseProviderConcurrencyFlag(strFlag(flags, "provider-concurrency")),
      hostWaitTimeoutMs: parseNonNegativeIntFlag(strFlag(flags, "host-wait-timeout"), "host-wait-timeout"),
      noWaitHost: flags["no-wait-host"] === true,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(renderExtractRisksInboxMarkdown(res));
      console.log(`Wrote staging risk extraction report to ${res.inboxPath}`);
    }
    return;
  }

  if (cmd === "report") {
    const target = positional[1];
    if (!target) throw new Error("Usage: dd-eval report <evalDir|archive.tar.zst>");
    const extracted = isEvalArchivePath(target) ? extractEvalArchive(target) : null;
    const evalDir = extracted ? extracted.evalDir : path.resolve(target);
    try {
      const reportPath = path.join(evalDir, "report.json");
      if (!fs.existsSync(reportPath)) throw new Error(`Missing report.json in ${target}`);
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as MatrixEvalReport;
      console.log(renderMarkdownReport(report));
    } finally {
      extracted?.cleanup();
    }
    return;
  }

  if (cmd === "ui") {
    const rawPort = strFlag(flags, "port");
    let port: number | undefined;
    if (rawPort !== undefined) {
      if (!/^(0|[1-9]\d*)$/.test(rawPort.trim()) || Number(rawPort.trim()) > 65535) {
        throw new Error(`Invalid --port "${rawPort}": expected integer 0..65535`);
      }
      port = Number(rawPort.trim());
    }
    const handle = await startEvalUiServer({
      port,
      resultsDir: strFlag(flags, "results-dir"),
      casesDir: strFlag(flags, "cases-dir"),
      cacheDir: strFlag(flags, "cache-dir"),
      dbPath: strFlag(flags, "db"),
      open: flags["no-open"] !== true,
    });
    if (asJson) {
      console.log(JSON.stringify({ url: handle.url, host: handle.host, port: handle.port, resultsDir: handle.explorer.resultsDir }, null, 2));
    } else {
      console.log(`dd-eval Explorer listening at ${handle.url}`);
      console.log(`Results dir: ${handle.explorer.resultsDir}`);
      console.log("Press Ctrl+C to stop.");
    }
    await new Promise<void>((resolve) => {
      const stop = (): void => {
        void handle.close().finally(() => resolve());
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return;
  }

  if (cmd === "mcp-server") {
    await runDdEvalMcpServer({
      resultsDir: strFlag(flags, "results-dir"),
      casesDir: strFlag(flags, "cases-dir"),
      cacheDir: strFlag(flags, "cache-dir"),
      dbPath: strFlag(flags, "db"),
    });
    return;
  }

  if (cmd === "index") {
    const res = syncAnalyticsProjection({
      resultsDir: strFlag(flags, "results-dir"),
      cacheDir: strFlag(flags, "cache-dir"),
      dbPath: strFlag(flags, "db"),
      rebuild: flags.rebuild === true,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `SQLite projection ${res.rebuilt ? "rebuilt" : "synced"}: ${res.dbPath} (v${res.schemaVersion}, ${res.durationMs}ms)`,
      );
      console.log(
        `Files: ${res.updatedFiles} updated, ${res.reusedFiles} reused, ${res.removedFiles} removed | archives unpacked: ${res.unpackedArchives}`,
      );
      console.log(
        `Rows: ${res.stats.totalCells} cells, ${res.stats.totalStages} stages, ${res.stats.totalRisks} risks, ${res.stats.totalCriteria} criteria (${(res.stats.sizeBytes / 1024).toFixed(1)} KiB)`,
      );
      for (const w of res.warnings.slice(0, 10)) {
        console.error(`Warning: ${w}`);
      }
    }
    return;
  }

  if (cmd === "setup") {
    const host = strFlag(flags, "host");
    if (host !== undefined && host !== "chatgpt" && host !== "antigravity") throw new Error("Invalid --host: expected chatgpt or antigravity");
    if (host === "chatgpt") {
      if (flags.force === true) throw new Error("--force is not supported for ChatGPT setup");
      if (positional.length !== 1) throw new Error("Unexpected setup arguments");
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      const app = readApp(root, "dd-eval");
      let browserHtml: string;
      try { browserHtml = fs.realpathSync.native(path.join(root, "dist/ui/dd-eval-browser.html")); }
      catch { throw new Error("Missing or invalid dd-eval browser UI; run pnpm build"); }
      const relative = path.relative(fs.realpathSync.native(root), browserHtml), stat = fs.statSync(browserHtml);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Missing or invalid dd-eval browser UI; run pnpm build");
      const record = readInstallRecord(host, app.id);
      const explicit = [strFlag(flags, "results-dir"), strFlag(flags, "cases-dir")];
      const prior = record?.dataArgs ?? (explicit.every(Boolean) ? null : readAntigravityDataArgs(root, app, ["--results-dir", "--cases-dir"]));
      const dataArgs = ["--results-dir", "--cases-dir"].flatMap((flag, i) => [flag, path.resolve(explicit[i] ?? prior?.[i * 2 + 1] ?? path.join(root, i === 0 ? "results" : "cases"))]);
      const plan = await planInstall([{ host, root, app, dataArgs, extras: [] }]);
      const result = flags["dry-run"] === true ? plan.changes : await plan.apply();
      console.log(JSON.stringify(result, null, 2));
      if (result.some((item) => ("action" in item && item.action === "conflict") || ("status" in item && ["failed", "rolled-back", "pending"].includes(item.status)))) process.exitCode = 1;
      return;
    }
    const res = runDdEvalSetup({
      resultsDir: strFlag(flags, "results-dir"),
      casesDir: strFlag(flags, "cases-dir"),
      dryRun: flags["dry-run"] === true,
      force: flags.force === true,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`${res.dryRun ? "[dry-run] " : ""}dd-eval Antigravity plugin configured at ${res.pluginDir}`);
      console.log(`MCP config: ${res.mcpConfigPath}`);
      console.log(`Plugin link: ${res.antigravityPluginLink}`);
    }
    return;
  }

  throw new Error(`Unknown command: ${positional.join(" ")}`);
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntrypoint()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
