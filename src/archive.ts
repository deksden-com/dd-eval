import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withFileLock, withFileLockSync } from "./file-lock.js";
import { resolveCellJudgeFailure } from "./judgment-cache.js";
import type { AssessmentSpec, CellRiskAuditReport, EvalCase, MatrixEvalReport } from "./types.js";

export interface ArchiveResult {
  archivePath: string;
  codec: "zstd" | "gzip";
  sizeBytes: number;
  prunedRepos: string[];
}

export interface BenchmarkEntry {
  evalId: string;
  createdAt: string;
  caseId: string;
  tier: string | null;
  complexity: number | null;
  cellId: string;
  label: string;
  harness: string;
  model: string | null;
  resolvedModel?: string | null;
  effort?: string | null;
  modelRevision?: string | null;
  profileName: string | null;
  flow: string;
  flowVersion?: string | null;
  flowCommit?: string | null;
  flowHash?: string | null;
  judge: string;
  judgeEffort?: string | null;
  judgingScheme: string;
  assessmentVersion?: string | null;
  assessmentHash?: string | null;
  riskCatalogVersion?: string | null;
  riskCatalogHash?: string | null;
  auditor?: string | null;
  combinedScore: number;
  outcomeScore: number;
  flowScore: number;
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
  judgeFailed?: boolean;
  failedJudgeStages?: string[];
  totalWorks: number;
  repairRounds: number;
  hitlTurns: number;
  durationSec: number;
  tokensTotal: number | null;
  tokensInput: number | null;
  tokensCached: number | null;
  tokensUncached: number | null;
  tokensOutput: number | null;
  archivePath: string | null;
}

function hasZstd(): boolean {
  try {
    execFileSync("zstd", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function isEvalArchivePath(targetPath: string): boolean {
  try {
    return (
      fs.existsSync(targetPath) &&
      fs.statSync(targetPath).isFile() &&
      /\.(tar\.zst|tzst|tar\.gz|tgz)$/i.test(targetPath)
    );
  } catch {
    return false;
  }
}

function resolveEvalId(evalDir: string): string {
  for (const name of ["report.json", "eval-state.json"]) {
    const p = path.join(evalDir, name);
    if (!fs.existsSync(p)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as { evalId?: unknown };
      if (typeof parsed.evalId === "string" && parsed.evalId.trim()) {
        return parsed.evalId.trim();
      }
    } catch {
      // ignore
    }
  }
  return path.basename(evalDir);
}

function collectArchiveExcludes(evalDir: string): string[] {
  const excludes = [
    "--exclude=cells/*/repo",
    "--exclude=./cells/*/repo",
    "--exclude=cells/*/flow-home/worktrees",
    "--exclude=./cells/*/flow-home/worktrees",
    "--exclude=.DS_Store",
    "--exclude=*/.DS_Store",
    "--exclude=*.tar.zst",
    "--exclude=*.tzst",
    "--exclude=*.tar.gz",
    "--exclude=*.tgz",
  ];
  const cellsDir = path.join(evalDir, "cells");
  if (!fs.existsSync(cellsDir)) return excludes;
  for (const cell of fs.readdirSync(cellsDir, { withFileTypes: true })) {
    if (!cell.isDirectory()) continue;
    const flowHome = path.join(cellsDir, cell.name, "flow-home");
    if (!fs.existsSync(flowHome) || !fs.statSync(flowHome).isDirectory()) continue;
    for (const entry of fs.readdirSync(flowHome, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith("-homes")) {
        const rel = `cells/${cell.name}/flow-home/${entry.name}`;
        excludes.push(`--exclude=${rel}`, `--exclude=./${rel}`);
      } else if (entry.name !== "runs" && entry.name !== "worktrees") {
        const cacheDir =
          entry.name === "plugins"
            ? path.join(flowHome, "plugins", "cache")
            : path.join(flowHome, entry.name, "plugins", "cache");
        if (fs.existsSync(cacheDir)) {
          const rel = path.relative(evalDir, cacheDir).split(path.sep).join("/");
          excludes.push(`--exclude=${rel}`, `--exclude=./${rel}`);
        }
      }
    }
  }
  return excludes;
}

function prepareArchiveStage(
  evalDirInput: string,
  opts?: { outPath?: string; outDir?: string },
): {
  evalDir: string;
  archivePath: string;
  codec: "zstd" | "gzip";
  destTmp: string;
  cleanupStage: () => void;
} {
  const evalDir = path.resolve(evalDirInput);
  if (!fs.existsSync(evalDir) || !fs.statSync(evalDir).isDirectory()) {
    throw new Error(`Eval directory not found: ${evalDir}`);
  }
  const evalId = resolveEvalId(evalDir);
  const useGzip = opts?.outPath ? /\.(tar\.gz|tgz)$/i.test(opts.outPath) : !hasZstd();
  const codec: ArchiveResult["codec"] = useGzip ? "gzip" : "zstd";
  const ext = codec === "zstd" ? ".tar.zst" : ".tar.gz";
  const archivePath = path.resolve(
    opts?.outPath ?? path.join(opts?.outDir ? path.resolve(opts.outDir) : evalDir, `${evalId}${ext}`),
  );
  const archiveDir = path.dirname(archivePath);
  fs.mkdirSync(archiveDir, { recursive: true });

  const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-pack-"));
  const tmpTar = path.join(tmpStage, "archive.tar");
  const destTmp = path.join(
    archiveDir,
    `.${path.basename(archivePath)}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
  );
  try {
    execFileSync(
      "tar",
      ["-cf", tmpTar, "-C", evalDir, ...collectArchiveExcludes(evalDir), "."],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    if (codec === "zstd") {
      execFileSync("zstd", ["-19", "-q", "-f", tmpTar, "-o", destTmp], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } else {
      const outFd = fs.openSync(destTmp, "w");
      let gz;
      try {
        gz = spawnSync("gzip", ["-9", "-c", tmpTar], { stdio: ["ignore", outFd, "pipe"] });
      } finally {
        fs.closeSync(outFd);
      }
      if (gz.status !== 0 || gz.error) {
        throw new Error(`gzip failed: ${gz.error?.message ?? gz.stderr?.toString("utf8")}`);
      }
    }

    const tmpStat = fs.statSync(destTmp);
    if (!tmpStat.isFile() || tmpStat.size === 0) {
      throw new Error(`Created archive is empty: ${destTmp}`);
    }
  } catch (err) {
    fs.rmSync(tmpStage, { recursive: true, force: true });
    if (fs.existsSync(destTmp)) {
      fs.rmSync(destTmp, { force: true });
    }
    throw err;
  }

  return {
    evalDir,
    archivePath,
    codec,
    destTmp,
    cleanupStage: () => {
      fs.rmSync(tmpStage, { recursive: true, force: true });
      if (fs.existsSync(destTmp)) {
        fs.rmSync(destTmp, { force: true });
      }
    },
  };
}

function finalizeArchivePrune(
  evalDir: string,
  archivePath: string,
  codec: ArchiveResult["codec"],
  pruneRepos?: boolean,
): ArchiveResult {
  const stat = fs.statSync(archivePath);
  const prunedRepos: string[] = [];
  if (pruneRepos) {
    const cellsDir = path.join(evalDir, "cells");
    if (fs.existsSync(cellsDir)) {
      for (const entry of fs.readdirSync(cellsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const repoDir = path.join(cellsDir, entry.name, "repo");
        if (fs.existsSync(repoDir)) {
          fs.rmSync(repoDir, { recursive: true, force: true });
          prunedRepos.push(repoDir);
        }
      }
    }
  }
  return { archivePath, codec, sizeBytes: stat.size, prunedRepos };
}

/**
 * Compresses an eval run directory (report.*, eval-state.json, coordinator.sqlite, runs/**, diff.patch, result.bundle)
 * while excluding disposable `cells/<id>/repo` checkouts, `flow-home/worktrees`, `flow-home/*-homes` (e.g. `codex-homes`),
 * `plugins/cache`, and `.DS_Store`. Defaults to `zstd -19` (`.tar.zst`).
 */
export function archiveEvalDir(
  evalDirInput: string,
  opts?: { outPath?: string; outDir?: string; pruneRepos?: boolean },
): ArchiveResult {
  const staged = prepareArchiveStage(evalDirInput, opts);
  try {
    withFileLockSync(staged.archivePath, { leaseMs: 60_000 }, () => {
      fs.renameSync(staged.destTmp, staged.archivePath);
    });
  } finally {
    staged.cleanupStage();
  }
  return finalizeArchivePrune(staged.evalDir, staged.archivePath, staged.codec, opts?.pruneRepos);
}

/** Async variant of `archiveEvalDir` that waits for any lock without blocking the Node event loop. */
export async function archiveEvalDirAsync(
  evalDirInput: string,
  opts?: { outPath?: string; outDir?: string; pruneRepos?: boolean },
): Promise<ArchiveResult> {
  const staged = prepareArchiveStage(evalDirInput, opts);
  try {
    await withFileLock(staged.archivePath, { leaseMs: 60_000 }, () => {
      fs.renameSync(staged.destTmp, staged.archivePath);
    });
  } finally {
    staged.cleanupStage();
  }
  return finalizeArchivePrune(staged.evalDir, staged.archivePath, staged.codec, opts?.pruneRepos);
}

export function extractEvalArchive(archivePathInput: string): {
  evalDir: string;
  cleanup: () => void;
} {
  const archivePath = path.resolve(archivePathInput);
  if (!fs.existsSync(archivePath) || !fs.statSync(archivePath).isFile()) {
    throw new Error(`Archive not found: ${archivePath}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-unpack-"));
  const isZst = /\.(tar\.zst|tzst)$/i.test(archivePath);
  try {
    if (isZst) {
      const tmpTarDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-untar-"));
      const tmpTar = path.join(tmpTarDir, "archive.tar");
      try {
        execFileSync("zstd", ["-d", "-q", "-f", archivePath, "-o", tmpTar], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        execFileSync("tar", ["-xf", tmpTar, "-C", tmpDir], {
          stdio: ["ignore", "pipe", "pipe"],
        });
      } finally {
        fs.rmSync(tmpTarDir, { recursive: true, force: true });
      }
    } else {
      execFileSync("tar", ["-xzf", archivePath, "-C", tmpDir], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
  return {
    evalDir: tmpDir,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

export function formatAuditorSpec(audit?: CellRiskAuditReport): string | null {
  if (!audit) return null;
  return `${audit.auditorHarness}${audit.auditorModel ? `:${audit.auditorModel}` : ""}${audit.auditorEffort ? `@${audit.auditorEffort}` : ""}`;
}

export function deriveCellJudgingScheme(riskAudit?: CellRiskAuditReport): string {
  if (!riskAudit) return "direct";
  const ver = typeof riskAudit.catalogVersion === "string" ? riskAudit.catalogVersion.trim() : "";
  return `risk-audit:${ver || "unknown"}`;
}

export function deriveReportJudgingScheme(cells: Array<{ riskAudit?: CellRiskAuditReport }>): string {
  const schemes = Array.from(new Set(cells.map((c) => deriveCellJudgingScheme(c.riskAudit)))).sort();
  return schemes.length > 0 ? schemes.join(", ") : "direct";
}

export interface BuildBenchmarkEntriesOptions {
  includeFailedJudgments?: boolean;
  onSkippedFailedCells?: (skipped: Array<{ cellId: string; stages: string[] }>) => void;
}

function isFailedBenchmarkEntry(e: Pick<BenchmarkEntry, "judgeFailed" | "failedJudgeStages">): boolean {
  return e.judgeFailed === true || (Array.isArray(e.failedJudgeStages) && e.failedJudgeStages.length > 0);
}

export function buildBenchmarkEntries(
  report: MatrixEvalReport,
  evalCase:
    | (Pick<EvalCase, "flow" | "tier" | "complexity"> & { assessment?: Pick<AssessmentSpec, "assessmentVersion"> })
    | null,
  archivePath: string | null = null,
  opts?: BuildBenchmarkEntriesOptions,
): BenchmarkEntry[] {
  const skipped: Array<{ cellId: string; stages: string[] }> = [];
  const entries: BenchmarkEntry[] = [];
  for (const c of report.cells) {
    const { judgeFailed: isFailed, failedStages } = resolveCellJudgeFailure(c);
    if (isFailed && !opts?.includeFailedJudgments) {
      skipped.push({ cellId: c.cell.id, stages: failedStages });
      continue;
    }
    const u = c.flowMetrics.usage;
    const uncached =
      u && typeof u.inputTokens === "number"
        ? typeof u.cacheReadTokens === "number"
          ? Math.max(0, u.inputTokens - u.cacheReadTokens)
          : u.inputTokens
        : null;
    entries.push({
      evalId: report.evalId,
      createdAt: report.createdAt,
      caseId: report.caseId,
      tier: evalCase?.tier ?? report.caseTier ?? null,
      complexity: evalCase?.complexity ?? report.caseComplexity ?? null,
      cellId: c.cell.id,
      label: c.cell.label,
      harness: c.cell.harness,
      model: c.cell.model ?? null,
      resolvedModel: c.cell.resolvedModel ?? null,
      effort: c.cell.effort ?? null,
      modelRevision: c.cell.modelRevision ?? null,
      profileName: c.cell.profileName ?? null,
      flow: c.cell.flow ?? evalCase?.flow ?? report.caseFlow ?? "sdlc-free",
      flowVersion: c.flowVersion ?? null,
      flowCommit: c.flowCommit ?? null,
      flowHash: c.flowHash ?? null,
      judge: `${report.judgeHarness}${report.judgeModel ? `:${report.judgeModel}` : ""}`,
      judgeEffort: report.judgeEffort ?? null,
      judgingScheme: deriveCellJudgingScheme(c.riskAudit),
      assessmentVersion:
        report.assessmentVersion !== undefined
          ? report.assessmentVersion
          : (evalCase?.assessment?.assessmentVersion ?? null),
      assessmentHash: report.assessmentHash ? report.assessmentHash.slice(0, 12) : null,
      riskCatalogVersion: c.riskAudit?.catalogVersion ?? null,
      riskCatalogHash: c.riskAudit?.catalogHash ? c.riskAudit.catalogHash.slice(0, 12) : null,
      auditor: formatAuditorSpec(c.riskAudit),
      combinedScore: c.combinedScore,
      outcomeScore: c.overallOutcomeScore,
      flowScore: c.overallFlowScore,
      allChecksPassed: c.allChecksPassed,
      allEssentialPassed: c.allEssentialPassed,
      ...(isFailed ? { judgeFailed: true, failedJudgeStages: failedStages } : {}),
      totalWorks: c.flowMetrics.totalWorks,
      repairRounds: c.flowMetrics.repairRounds,
      hitlTurns: c.flowMetrics.hitlTurns,
      durationSec: Number((c.flowMetrics.durationMs / 1000).toFixed(1)),
      tokensTotal: u?.totalTokens ?? null,
      tokensInput: u?.inputTokens ?? null,
      tokensCached: u?.cacheReadTokens ?? null,
      tokensUncached: uncached,
      tokensOutput: u?.outputTokens ?? null,
      archivePath,
    });
  }
  if (skipped.length > 0) {
    opts?.onSkippedFailedCells?.(skipped);
  }
  return entries;
}

function upsertBenchmarkEntriesUnsafe(abs: string, entries: BenchmarkEntry[]): void {
  const dir = path.dirname(abs);
  const existing: BenchmarkEntry[] = [];
  if (fs.existsSync(abs)) {
    const lines = fs.readFileSync(abs, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i]!.trim();
      if (!trimmed) continue;
      try {
        existing.push(JSON.parse(trimmed) as BenchmarkEntry);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid JSONL entry in ${abs} at line ${i + 1}: ${msg}`);
      }
    }
  }
  const entryKey = (e: BenchmarkEntry): string =>
    `${e.evalId}::${e.cellId}::${e.judge}::${e.judgingScheme ?? "direct"}`;
  const existingCleanKeys = new Set(
    existing.filter((e) => !isFailedBenchmarkEntry(e)).map(entryKey),
  );
  // Deduplicate incoming batch per key, preferring a clean entry over a failed entry
  const dedupedIncoming = new Map<string, BenchmarkEntry>();
  for (const e of entries) {
    const k = entryKey(e);
    if (isFailedBenchmarkEntry(e) && existingCleanKeys.has(k)) continue;
    const prev = dedupedIncoming.get(k);
    if (prev && !isFailedBenchmarkEntry(prev) && isFailedBenchmarkEntry(e)) continue;
    dedupedIncoming.set(k, e);
  }
  const accepted = [...dedupedIncoming.values()];
  if (accepted.length === 0) return;
  const incomingKeys = new Set(dedupedIncoming.keys());
  const merged = [...existing.filter((e) => !incomingKeys.has(entryKey(e))), ...accepted];
  const tmpFile = path.join(
    dir,
    `.${path.basename(abs)}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
  );
  try {
    fs.writeFileSync(tmpFile, merged.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
    fs.renameSync(tmpFile, abs);
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.rmSync(tmpFile, { force: true });
    }
  }
}

/** Upserts benchmark rows keyed by `(evalId, cellId, judge, judgingScheme)` into a JSONL ledger atomically under a lease lock. */
export function recordBenchmarkEntries(benchmarksPath: string, entries: BenchmarkEntry[]): void {
  if (entries.length === 0) return;
  const abs = path.resolve(benchmarksPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  withFileLockSync(abs, undefined, () => upsertBenchmarkEntriesUnsafe(abs, entries));
}

/** Async variant of `recordBenchmarkEntries` that yields to the event loop while waiting on lock contention. */
export async function recordBenchmarkEntriesAsync(benchmarksPath: string, entries: BenchmarkEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const abs = path.resolve(benchmarksPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  await withFileLock(abs, undefined, () => upsertBenchmarkEntriesUnsafe(abs, entries));
}
