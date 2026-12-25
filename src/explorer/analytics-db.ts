import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { deriveCellJudgingScheme, type BenchmarkEntry } from "../archive.js";
import { withFileLockSync } from "../file-lock.js";
import { getEffectiveFindingSeverity } from "../risk-catalog.js";
import type {
  CellEvalArtifact,
  CellRiskAuditReport,
  MatrixEvalReport,
  RiskCatalogSeverity,
} from "../types.js";
import { defaultUiCacheDir, extractIntoDir } from "./archive-cache.js";
import type {
  ExplorerIndexSnapshot,
  IndexedAuditRef,
  IndexedCellInternal,
  IndexedReportRef,
} from "./index-store.js";
import { readCellStageBreakdown } from "./sqlite-stages.js";
import {
  type AnalyticsDbStats,
  type AnalyticsResponse,
  type CatalogCellSummary,
  type CatalogFacets,
  type CatalogQueryFilter,
  type IndexSyncResult,
  type JudgeScoreRow,
  type LeaderboardRow,
  makeCellKey,
  type RiskHeatmapRow,
  type StageBreakdown,
  type StageProfileRow,
} from "./types.js";

export const ANALYTICS_SCHEMA_VERSION = 4;
const ARCHIVE_RE = /\.(tar\.zst|tzst|tar\.gz|tgz)$/i;
const SKIP_SCAN_DIRS = new Set(["archives", "node_modules", "repo", "worktrees", ".git"]);

interface CompactRiskFinding {
  id: string;
  domain: string;
  severity: RiskCatalogSeverity;
  effectiveSeverity: RiskCatalogSeverity | null;
  status: string;
  stagesAffected: string[];
  summary: string;
}

interface CompactAuditMeta {
  ref: IndexedAuditRef;
  findings: CompactRiskFinding[];
}

interface CompactCriterionScore {
  stage: string;
  axis: "outcome" | "flow";
  id: string;
  score: number;
  weight: number;
  essential: boolean;
  passedEssential: boolean;
  attribution: string | null;
}

interface CompactReportCellData {
  cellId: string;
  judgingScheme: string;
  criteria: CompactCriterionScore[];
  disputeRiskIds: string[];
}

interface CompactReportMeta {
  createdAt: string;
  isStandalone: boolean;
  refs: IndexedReportRef[];
  cellsData: CompactReportCellData[];
  embeddedAudits: CompactAuditMeta[];
}

interface EvalStateLight {
  evalId: string;
  caseId: string;
  createdAt: string;
  dirPath: string;
  artifacts: Array<{
    cellId: string;
    label: string;
    harness: string;
    model: string | null;
    resolvedModel: string | null;
    effort: string | null;
    modelRevision: string | null;
    profileName: string | null;
    flow: string;
    flowVersion: string | null;
    flowCommit: string | null;
    flowHash: string | null;
    allChecksPassed: boolean;
    totalWorks: number;
    repairRounds: number;
    hitlTurns: number;
    durationSec: number;
    tokensTotal: number | null;
    tokensInput: number | null;
    tokensCached: number | null;
    tokensUncached: number | null;
    tokensOutput: number | null;
  }>;
}

interface CompactEvalStateMeta {
  state: EvalStateLight;
  stagesByCell: Record<string, StageBreakdown[]>;
  resolvedModelsByCell?: Record<string, string[]>;
}

interface CompactArchiveMeta {
  evalId: string;
  stagesByCell: Record<string, StageBreakdown[]>;
  resolvedModelsByCell?: Record<string, string[]>;
  audits: CompactAuditMeta[];
  reports: CompactReportMeta[];
  evalState: EvalStateLight | null;
}

interface CompactBenchmarksMeta {
  rows: BenchmarkEntry[];
  warnings: string[];
}

type SourceKind = "benchmarks" | "archive" | "risk-audit" | "report" | "eval-state" | "other";

interface SourceRow {
  file_path: string;
  mtime_ms: number;
  size_bytes: number;
  kind: SourceKind;
  meta_json: string;
}

function defaultPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function defaultResultsDir(): string {
  return path.resolve(process.env.DD_EVAL_RESULTS_DIR ?? path.join(defaultPackageRoot(), "results"));
}

export function resolveAnalyticsDbPath(opts?: {
  dbPath?: string;
  resultsDir?: string;
  cacheDir?: string;
}): string {
  if (opts?.dbPath?.trim()) return path.resolve(opts.dbPath.trim());
  const envDb = process.env.DD_EVAL_ANALYTICS_DB?.trim();
  if (envDb) return path.resolve(envDb);
  if (opts?.cacheDir?.trim()) {
    return path.join(path.resolve(opts.cacheDir.trim()), "analytics.sqlite");
  }
  const resultsDir = path.resolve(opts?.resultsDir ?? defaultResultsDir());
  if (resultsDir === defaultResultsDir()) {
    return path.join(os.homedir(), ".dd-eval", "analytics.sqlite");
  }
  const hash = crypto.createHash("sha256").update(resultsDir).digest("hex").slice(0, 10);
  return path.join(defaultUiCacheDir(), `analytics-${hash}.sqlite`);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computeCacheHitPct(inputTokens: number | null, cachedTokens: number | null): number | null {
  if (typeof inputTokens !== "number" || inputTokens <= 0 || typeof cachedTokens !== "number") {
    return null;
  }
  return round1((cachedTokens / inputTokens) * 100);
}

function pickPreferredString(values: Array<string | null | undefined>): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function computeModelGroup(opts: {
  profileName: string | null | undefined;
  model: string | null | undefined;
  resolvedModel: string | null | undefined;
  modelRevision: string | null | undefined;
  harness: string;
}): string {
  const base =
    pickPreferredString([opts.profileName, opts.resolvedModel, opts.model]) ??
    opts.harness;
  const rev = pickPreferredString([opts.modelRevision]);
  if (!rev) return base;
  const alreadyPresent = new RegExp(`(?<![a-z0-9])${escapeRegExp(rev)}(?![a-z0-9])`, "i").test(base);
  return alreadyPresent ? base : `${base} (rev ${rev})`;
}

function isFailedEntry(e: BenchmarkEntry): boolean {
  return e.judgeFailed === true || (Array.isArray(e.failedJudgeStages) && e.failedJudgeStages.length > 0);
}

function initSchema(db: DatabaseSync, resultsDir: string): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS source_files (
      file_path TEXT PRIMARY KEY,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      kind TEXT NOT NULL,
      meta_json TEXT NOT NULL,
      warning TEXT
    );

    CREATE TABLE IF NOT EXISTS cells (
      cell_key TEXT PRIMARY KEY,
      eval_id TEXT NOT NULL,
      cell_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      tier TEXT,
      complexity INTEGER,
      label TEXT NOT NULL,
      harness TEXT NOT NULL,
      model TEXT,
      resolved_model TEXT,
      effort TEXT,
      model_revision TEXT,
      profile_name TEXT,
      model_group TEXT NOT NULL,
      flow TEXT NOT NULL,
      flow_version TEXT,
      flow_label TEXT NOT NULL,
      flow_commit TEXT,
      flow_hash TEXT,
      judging_scheme TEXT NOT NULL,
      assessment_version TEXT,
      assessment_hash TEXT,
      risk_catalog_version TEXT,
      risk_catalog_hash TEXT,
      auditor TEXT,
      created_at TEXT NOT NULL,
      judge_count INTEGER NOT NULL,
      mean_combined REAL,
      mean_outcome REAL,
      mean_flow REAL,
      min_combined REAL,
      max_combined REAL,
      judge_spread REAL,
      all_checks_passed INTEGER NOT NULL,
      all_essential_passed INTEGER,
      any_judge_failed INTEGER NOT NULL,
      total_works INTEGER NOT NULL,
      repair_rounds INTEGER NOT NULL,
      hitl_turns INTEGER NOT NULL,
      duration_sec REAL NOT NULL,
      tokens_total REAL,
      tokens_input REAL,
      tokens_cached REAL,
      tokens_uncached REAL,
      tokens_output REAL,
      cache_hit_pct REAL,
      has_archive INTEGER NOT NULL,
      has_local_dir INTEGER NOT NULL,
      has_risk_audit INTEGER NOT NULL,
      risk_total INTEGER,
      risk_triggered INTEGER,
      risk_mitigated INTEGER,
      risk_not_applicable INTEGER,
      risk_not_evaluated INTEGER,
      risk_critical_triggered INTEGER,
      risk_material_triggered INTEGER,
      risk_strong_triggered INTEGER,
      archive_path TEXT,
      eval_dir_path TEXT,
      judges_json TEXT NOT NULL,
      risk_audit_paths_json TEXT NOT NULL,
      report_refs_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cell_stages (
      cell_key TEXT NOT NULL,
      stage_id TEXT NOT NULL,
      stage_order INTEGER NOT NULL,
      visits INTEGER NOT NULL,
      stage_seqs_json TEXT NOT NULL,
      duration_ms REAL NOT NULL,
      work_count INTEGER NOT NULL,
      works_done INTEGER NOT NULL,
      works_failed INTEGER NOT NULL,
      repair_rounds INTEGER NOT NULL,
      harnesses_json TEXT NOT NULL,
      models_json TEXT NOT NULL,
      tokens_total REAL,
      tokens_input REAL,
      tokens_cached REAL,
      tokens_uncached REAL,
      tokens_output REAL,
      cache_hit_pct REAL,
      works_json TEXT NOT NULL,
      PRIMARY KEY (cell_key, stage_id),
      FOREIGN KEY (cell_key) REFERENCES cells(cell_key) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cell_judgments (
      cell_key TEXT NOT NULL,
      judge TEXT NOT NULL,
      judge_effort TEXT NOT NULL DEFAULT '',
      combined_score REAL,
      outcome_score REAL,
      flow_score REAL,
      all_essential_passed INTEGER NOT NULL,
      judge_failed INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (cell_key, judge, judge_effort),
      FOREIGN KEY (cell_key) REFERENCES cells(cell_key) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cell_criteria (
      cell_key TEXT NOT NULL,
      judge TEXT NOT NULL,
      stage TEXT NOT NULL,
      axis TEXT NOT NULL,
      criterion_id TEXT NOT NULL,
      score REAL,
      weight REAL,
      essential INTEGER NOT NULL,
      passed_essential INTEGER NOT NULL,
      attribution TEXT,
      PRIMARY KEY (cell_key, judge, stage, axis, criterion_id),
      FOREIGN KEY (cell_key) REFERENCES cells(cell_key) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cell_risks (
      cell_key TEXT NOT NULL,
      risk_id TEXT NOT NULL,
      domain TEXT NOT NULL,
      catalog_severity TEXT NOT NULL,
      effective_severity TEXT,
      status TEXT NOT NULL,
      stages_affected_json TEXT NOT NULL,
      summary TEXT NOT NULL,
      has_dispute INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (cell_key, risk_id),
      FOREIGN KEY (cell_key) REFERENCES cells(cell_key) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_cells_case_model_flow ON cells(case_id, model_group, flow_label);
    CREATE INDEX IF NOT EXISTS idx_cells_tier_scheme ON cells(tier, judging_scheme);
    CREATE INDEX IF NOT EXISTS idx_cell_risks_risk_status ON cell_risks(risk_id, status);
    CREATE INDEX IF NOT EXISTS idx_cell_criteria_lookup ON cell_criteria(criterion_id, passed_essential);
    CREATE INDEX IF NOT EXISTS idx_cell_stages_stage ON cell_stages(stage_id);
  `);
  db.exec(`PRAGMA user_version = ${ANALYTICS_SCHEMA_VERSION};`);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('results_dir', ?)").run(resultsDir);
}

function compactFindingsFromAudit(raw: Partial<CellRiskAuditReport>): CompactRiskFinding[] {
  const out: CompactRiskFinding[] = [];
  for (const dom of raw.domains ?? []) {
    for (const f of dom.findings ?? []) {
      const eff = f.status === "triggered" ? getEffectiveFindingSeverity(f) : null;
      out.push({
        id: f.id,
        domain: f.domain || dom.domain,
        severity: f.severity,
        effectiveSeverity: eff,
        status: f.status,
        stagesAffected: Array.isArray(f.stagesAffected) ? f.stagesAffected : [],
        summary: typeof f.summary === "string" ? f.summary.slice(0, 240) : "",
      });
    }
  }
  return out;
}

function parseAuditFile(filePath: string): CompactAuditMeta | null {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<CellRiskAuditReport>;
  if (!raw || typeof raw.evalId !== "string" || typeof raw.cellId !== "string" || !raw.summary) {
    return null;
  }
  return {
    ref: {
      filePath,
      evalId: raw.evalId,
      caseId: typeof raw.caseId === "string" ? raw.caseId : "",
      cellId: raw.cellId,
      catalogVersion: typeof raw.catalogVersion === "string" ? raw.catalogVersion : "v1",
      catalogHash: typeof raw.catalogHash === "string" ? raw.catalogHash : "",
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
      summary: raw.summary,
    },
    findings: compactFindingsFromAudit(raw),
  };
}

function parseReportFile(filePath: string, refPath = filePath): CompactReportMeta | null {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<MatrixEvalReport>;
  if (!raw || typeof raw.evalId !== "string" || !Array.isArray(raw.cells) || !raw.judgeHarness) {
    return null;
  }
  const baseJudge = `${raw.judgeHarness}${raw.judgeModel ? `:${raw.judgeModel}` : ""}`;
  const judgeKey = raw.judgeEffort ? `${baseJudge}@${raw.judgeEffort}` : baseJudge;
  const fallbackScheme =
    typeof raw.judgingScheme === "string" && raw.judgingScheme.trim()
      ? raw.judgingScheme.trim()
      : "direct";
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : "";
  const isStandalone = !refPath.includes("#");
  const byScheme = new Map<string, string[]>();
  const cellsData: CompactReportCellData[] = [];
  const embeddedAudits: CompactAuditMeta[] = [];

  for (const c of raw.cells) {
    const cid = c?.cell?.id;
    if (!cid) continue;
    const scheme = c.riskAudit ? deriveCellJudgingScheme(c.riskAudit) : fallbackScheme;
    const arr = byScheme.get(scheme) ?? [];
    arr.push(cid);
    byScheme.set(scheme, arr);

    if (c.riskAudit?.evalId && c.riskAudit.cellId && c.riskAudit.summary) {
      embeddedAudits.push({
        ref: {
          filePath: `${refPath}#embedded-report:${c.cell.id}`,
          evalId: c.riskAudit.evalId,
          caseId: c.riskAudit.caseId ?? raw.caseId ?? "",
          cellId: c.riskAudit.cellId,
          catalogVersion: c.riskAudit.catalogVersion ?? "v1",
          catalogHash: c.riskAudit.catalogHash ?? "",
          createdAt: c.riskAudit.createdAt ?? "",
          summary: c.riskAudit.summary,
        },
        findings: compactFindingsFromAudit(c.riskAudit),
      });
    }

    const criteria: CompactCriterionScore[] = [];
    const disputes = new Set<string>();
    for (const [stage, sj] of Object.entries(c.judgments ?? {})) {
      if (sj?.judgeFailed === true) continue;
      for (const s of sj.outcomeScores ?? []) {
        criteria.push({
          stage,
          axis: "outcome",
          id: s.id,
          score: s.score,
          weight: s.weight,
          essential: s.essential === true,
          passedEssential: s.passedEssential !== false,
          attribution: s.attribution ?? null,
        });
      }
      for (const s of sj.flowScores ?? []) {
        criteria.push({
          stage,
          axis: "flow",
          id: s.id,
          score: s.score,
          weight: s.weight,
          essential: s.essential === true,
          passedEssential: s.passedEssential !== false,
          attribution: s.attribution ?? null,
        });
      }
      for (const d of sj.auditDisputes ?? []) {
        if (d?.id) disputes.add(d.id);
      }
    }
    cellsData.push({
      cellId: cid,
      judgingScheme: scheme,
      criteria,
      disputeRiskIds: Array.from(disputes),
    });
  }

  const refs: IndexedReportRef[] = [];
  for (const [judgingScheme, cellIds] of byScheme.entries()) {
    refs.push({
      filePath: refPath,
      evalId: raw.evalId,
      caseId: typeof raw.caseId === "string" ? raw.caseId : "",
      judgeKey,
      judgeEffort: raw.judgeEffort ?? null,
      judgingScheme,
      createdAt,
      cellIds,
    });
  }
  return { createdAt, isStandalone, refs, cellsData, embeddedAudits };
}

function parseEvalStateFile(filePath: string, overrideDirPath?: string): EvalStateLight | null {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    evalId?: string;
    caseId?: string;
    createdAt?: string;
    artifacts?: CellEvalArtifact[];
  };
  if (!raw || typeof raw.evalId !== "string" || !Array.isArray(raw.artifacts)) {
    return null;
  }
  const dirPath = overrideDirPath ?? path.dirname(filePath);
  const artifacts = raw.artifacts
    .filter((a): a is CellEvalArtifact => Boolean(a && a.cell && typeof a.cell.id === "string"))
    .map((a) => {
      const u = a.flowMetrics?.usage ?? null;
      const uncached =
        u && typeof u.inputTokens === "number"
          ? typeof u.cacheReadTokens === "number"
            ? Math.max(0, u.inputTokens - u.cacheReadTokens)
            : u.inputTokens
          : null;
      return {
        cellId: a.cell.id,
        label: a.cell.label || a.cell.id,
        harness: a.cell.harness,
        model: a.cell.model ?? null,
        resolvedModel: a.cell.resolvedModel ?? null,
        effort: a.cell.effort ?? null,
        modelRevision: a.cell.modelRevision ?? null,
        profileName: a.cell.profileName ?? null,
        flow: a.cell.flow ?? "sdlc-free",
        flowVersion: a.flowVersion ?? null,
        flowCommit: a.flowCommit ?? null,
        flowHash: a.flowHash ?? null,
        allChecksPassed: Array.isArray(a.checks) && a.checks.length > 0 ? a.checks.every((ch) => ch.ok) : false,
        totalWorks: a.flowMetrics?.totalWorks ?? 0,
        repairRounds: a.flowMetrics?.repairRounds ?? 0,
        hitlTurns: a.flowMetrics?.hitlTurns ?? 0,
        durationSec: round1((a.flowMetrics?.durationMs ?? 0) / 1000),
        tokensTotal: u?.totalTokens ?? null,
        tokensInput: u?.inputTokens ?? null,
        tokensCached: u?.cacheReadTokens ?? null,
        tokensUncached: uncached,
        tokensOutput: u?.outputTokens ?? null,
      };
    });
  return {
    evalId: raw.evalId,
    caseId: typeof raw.caseId === "string" ? raw.caseId : "",
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(fs.statSync(filePath).mtimeMs).toISOString(),
    dirPath,
    artifacts,
  };
}

function isSafeRegularFileInside(rootDir: string, candidate: string): boolean {
  try {
    const lstat = fs.lstatSync(candidate);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return false;
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(candidate);
    const rel = path.relative(realRoot, realTarget);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function parseArchiveFile(archivePath: string): CompactArchiveMeta {
  const stemEvalId = path.basename(archivePath).replace(ARCHIVE_RE, "");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-idx-"));
  try {
    extractIntoDir(archivePath, tmpDir);
    const evalStatePath = path.join(tmpDir, "eval-state.json");
    const evalState = isSafeRegularFileInside(tmpDir, evalStatePath)
      ? parseEvalStateFile(evalStatePath, "")
      : null;
    const evalId = evalState?.evalId || stemEvalId;

    const stagesByCell: Record<string, StageBreakdown[]> = {};
    const resolvedModelsByCell: Record<string, string[]> = {};
    const audits: CompactAuditMeta[] = [];
    const reports: CompactReportMeta[] = [];

    const cellsDir = path.join(tmpDir, "cells");
    if (fs.existsSync(cellsDir) && !fs.lstatSync(cellsDir).isSymbolicLink()) {
      for (const entry of fs.readdirSync(cellsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const cellId = entry.name;
        const dbPath = path.join(cellsDir, cellId, "flow-home", "coordinator.sqlite");
        if (isSafeRegularFileInside(tmpDir, dbPath)) {
          try {
            const parsedStages = readCellStageBreakdown(dbPath);
            stagesByCell[cellId] = parsedStages.stages;
            if (parsedStages.resolvedModels.length > 0) {
              resolvedModelsByCell[cellId] = parsedStages.resolvedModels;
            }
          } catch {
            // ignore corrupt cell sqlite inside archive
          }
        }
        const auditPath = path.join(cellsDir, cellId, "risk-audit.json");
        if (isSafeRegularFileInside(tmpDir, auditPath)) {
          try {
            const parsed = parseAuditFile(auditPath);
            if (parsed) {
              parsed.ref.filePath = `${archivePath}#cells/${cellId}/risk-audit.json`;
              audits.push(parsed);
            }
          } catch {
            // ignore
          }
        }
      }
    }

    const reportCandidates: string[] = [];
    const rootRep = path.join(tmpDir, "report.json");
    if (isSafeRegularFileInside(tmpDir, rootRep)) reportCandidates.push(rootRep);
    const reportsDir = path.join(tmpDir, "reports");
    if (fs.existsSync(reportsDir) && !fs.lstatSync(reportsDir).isSymbolicLink()) {
      for (const entry of fs.readdirSync(reportsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rp = path.join(reportsDir, entry.name, "report.json");
        if (isSafeRegularFileInside(tmpDir, rp)) reportCandidates.push(rp);
      }
    }
    for (const rp of reportCandidates) {
      try {
        const parsed = parseReportFile(rp, `${archivePath}#${path.relative(tmpDir, rp).split(path.sep).join("/")}`);
        if (parsed) {
          audits.push(...parsed.embeddedAudits);
          reports.push(parsed);
        }
      } catch {
        // ignore corrupt embedded report
      }
    }

    return { evalId, stagesByCell, resolvedModelsByCell, audits, reports, evalState };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseBenchmarksFile(filePath: string): CompactBenchmarksMeta {
  const rows: BenchmarkEntry[] = [];
  const warnings: string[] = [];
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      const entry = JSON.parse(line) as BenchmarkEntry;
      if (entry && typeof entry.evalId === "string" && typeof entry.cellId === "string") {
        rows.push(entry);
      }
    } catch (err) {
      warnings.push(`benchmarks.jsonl line ${i + 1} skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { rows, warnings };
}

function computeEvalStateCompositeStat(evalStatePath: string, baseStat: fs.Stats): { mtimeMs: number; sizeBytes: number } {
  let maxMtime = baseStat.mtimeMs;
  let totalSize = baseStat.size;
  const cellsDir = path.join(path.dirname(evalStatePath), "cells");
  try {
    if (fs.existsSync(cellsDir)) {
      for (const entry of fs.readdirSync(cellsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        for (const suffix of ["coordinator.sqlite", "coordinator.sqlite-wal"]) {
          const p = path.join(cellsDir, entry.name, "flow-home", suffix);
          try {
            const st = fs.statSync(p);
            if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
            totalSize += st.size;
          } catch {
            // missing sqlite/wal is normal
          }
        }
      }
    }
  } catch {
    // ignore
  }
  return { mtimeMs: maxMtime, sizeBytes: totalSize };
}

function discoverSourceFiles(resultsDir: string): Array<{ filePath: string; kind: SourceKind; mtimeMs: number; sizeBytes: number }> {
  const found: Array<{ filePath: string; kind: SourceKind; mtimeMs: number; sizeBytes: number }> = [];
  if (!fs.existsSync(resultsDir)) return found;

  const benchPath = path.join(resultsDir, "benchmarks.jsonl");
  if (fs.existsSync(benchPath)) {
    const st = fs.statSync(benchPath);
    if (st.isFile()) found.push({ filePath: benchPath, kind: "benchmarks", mtimeMs: st.mtimeMs, sizeBytes: st.size });
  }

  const walk = (dir: string, depth: number): void => {
    if (depth > 5) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name) || entry.name.endsWith("-homes") || entry.name.startsWith(".")) continue;
        walk(fp, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      let kind: SourceKind | null = null;
      if (entry.name === "risk-audit.json") kind = "risk-audit";
      else if (entry.name === "report.json") kind = "report";
      else if (entry.name === "eval-state.json") kind = "eval-state";
      if (!kind) continue;
      try {
        const st = fs.statSync(fp);
        if (kind === "eval-state") {
          const comp = computeEvalStateCompositeStat(fp, st);
          found.push({ filePath: fp, kind, mtimeMs: comp.mtimeMs, sizeBytes: comp.sizeBytes });
        } else {
          found.push({ filePath: fp, kind, mtimeMs: st.mtimeMs, sizeBytes: st.size });
        }
      } catch {
        // ignore vanished file
      }
    }
  };

  const archivesDir = path.join(resultsDir, "archives");
  if (fs.existsSync(archivesDir)) {
    for (const entry of fs.readdirSync(archivesDir, { withFileTypes: true })) {
      const fp = path.join(archivesDir, entry.name);
      if (entry.isFile() && ARCHIVE_RE.test(entry.name)) {
        try {
          const st = fs.statSync(fp);
          found.push({ filePath: fp, kind: "archive", mtimeMs: st.mtimeMs, sizeBytes: st.size });
        } catch {
          // ignore vanished file
        }
      } else if (entry.isDirectory() && entry.name.startsWith("audit-")) {
        // Default `dd-eval audit <archive>` writes to <resultsDir>/archives/audit-<evalId>/
        walk(fp, 1);
      }
    }
  }

  walk(resultsDir, 0);
  return found;
}

function pickBestAudit(
  items: CompactAuditMeta[],
  judgingScheme: string,
  riskCatalogHash: string | null,
  riskCatalogVersion: string | null,
): CompactAuditMeta | null {
  if (judgingScheme === "direct" || items.length === 0) return null;
  if (riskCatalogHash) {
    const exactHash = items
      .filter((r) => r.ref.catalogHash && r.ref.catalogHash.startsWith(riskCatalogHash))
      .sort((a, b) => b.ref.createdAt.localeCompare(a.ref.createdAt));
    if (exactHash[0]) return exactHash[0];
  }
  const targetVer =
    riskCatalogVersion ||
    (judgingScheme.startsWith("risk-audit:") ? judgingScheme.slice("risk-audit:".length) : null);
  if (targetVer) {
    const exactVer = items
      .filter((r) => r.ref.catalogVersion === targetVer)
      .sort((a, b) => b.ref.createdAt.localeCompare(a.ref.createdAt));
    if (exactVer[0]) return exactVer[0];
  }
  if (judgingScheme === "unjudged") {
    return [...items].sort((a, b) => b.ref.createdAt.localeCompare(a.ref.createdAt))[0] ?? null;
  }
  return null;
}

function readDbStats(db: DatabaseSync, dbPath: string): AnalyticsDbStats {
  const count = (table: string): number =>
    Number((db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt?: number })?.cnt ?? 0);
  const syncedRow = db.prepare("SELECT value FROM meta WHERE key = 'last_synced_at'").get() as { value?: string } | undefined;
  const verRow = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(dbPath).size;
  } catch {
    sizeBytes = 0;
  }
  return {
    dbPath,
    sizeBytes,
    schemaVersion: Number(verRow?.user_version ?? ANALYTICS_SCHEMA_VERSION),
    syncedAt: syncedRow?.value ?? "",
    totalCells: count("cells"),
    totalStages: count("cell_stages"),
    totalRisks: count("cell_risks"),
    totalCriteria: count("cell_criteria"),
  };
}

function rebuildProjectionTablesInTx(db: DatabaseSync, syncedAt: string): string[] {
  const rows = db.prepare("SELECT file_path, kind, meta_json, warning FROM source_files ORDER BY file_path ASC").all() as unknown as Array<{
    file_path: string;
    kind: SourceKind;
    meta_json: string;
    warning: string | null;
  }>;

  let benchRows: BenchmarkEntry[] = [];
  const warnings: string[] = [];
  const audits: CompactAuditMeta[] = [];
  const reports: CompactReportMeta[] = [];
  const evalStates: EvalStateLight[] = [];
  const archiveByEvalId = new Map<string, string>();
  const stagesByEvalCell = new Map<string, StageBreakdown[]>();
  const resolvedModelsByEvalCell = new Map<string, string[]>();

  for (const row of rows) {
    if (row.warning) warnings.push(row.warning);
    let data: unknown;
    try {
      data = JSON.parse(row.meta_json) as unknown;
    } catch {
      continue;
    }
    if (!data) continue;
    if (row.kind === "benchmarks") {
      const b = data as CompactBenchmarksMeta;
      benchRows = b.rows ?? [];
      if (Array.isArray(b.warnings)) warnings.push(...b.warnings);
    } else if (row.kind === "risk-audit") {
      audits.push(data as CompactAuditMeta);
    } else if (row.kind === "report") {
      const rep = data as CompactReportMeta;
      if (Array.isArray(rep.embeddedAudits)) audits.push(...rep.embeddedAudits);
      reports.push(rep);
    } else if (row.kind === "eval-state") {
      const es = data as CompactEvalStateMeta;
      if (es.state) {
        evalStates.push(es.state);
        for (const [cid, stages] of Object.entries(es.stagesByCell ?? {})) {
          if (stages.length > 0) stagesByEvalCell.set(`${es.state.evalId}::${cid}`, stages);
        }
        for (const [cid, rms] of Object.entries(es.resolvedModelsByCell ?? {})) {
          if (rms.length > 0) resolvedModelsByEvalCell.set(`${es.state.evalId}::${cid}`, rms);
        }
      }
    } else if (row.kind === "archive") {
      const arch = data as CompactArchiveMeta;
      if (arch.evalId) archiveByEvalId.set(arch.evalId, row.file_path);
      for (const [cid, stages] of Object.entries(arch.stagesByCell ?? {})) {
        if (stages.length > 0) stagesByEvalCell.set(`${arch.evalId}::${cid}`, stages);
      }
      for (const [cid, rms] of Object.entries(arch.resolvedModelsByCell ?? {})) {
        if (rms.length > 0) resolvedModelsByEvalCell.set(`${arch.evalId}::${cid}`, rms);
      }
      if (Array.isArray(arch.audits)) audits.push(...arch.audits);
      if (Array.isArray(arch.reports)) reports.push(...arch.reports);
      if (arch.evalState) evalStates.push(arch.evalState);
    }
  }

  // Sort reports chronologically, preferring standalone over archive-embedded on equal timestamp
  reports.sort((a, b) => {
    const cmp = (a.createdAt || "").localeCompare(b.createdAt || "");
    if (cmp !== 0) return cmp;
    if (a.isStandalone !== b.isStandalone) return a.isStandalone ? 1 : -1;
    return 0;
  });

  const auditsByEvalCell = new Map<string, CompactAuditMeta[]>();
  for (const a of audits) {
    const k = `${a.ref.evalId}::${a.ref.cellId}`;
    const list = auditsByEvalCell.get(k) ?? [];
    list.push(a);
    auditsByEvalCell.set(k, list);
  }

  const reportRefsByKey = new Map<string, IndexedReportRef[]>();
  const reportDataByKey = new Map<string, Array<{ judgeKey: string; criteria: CompactCriterionScore[]; disputes: string[] }>>();
  for (const rep of reports) {
    for (const ref of rep.refs) {
      if (ref.filePath.includes("#")) continue; // standalone ref only for service.ts merge
      for (const cid of ref.cellIds) {
        const k = makeCellKey(ref.evalId, cid, ref.judgingScheme);
        const list = reportRefsByKey.get(k) ?? [];
        list.push(ref);
        reportRefsByKey.set(k, list);
      }
    }
    const judgeKey = rep.refs[0]?.judgeKey ?? "unknown";
    const evalId = rep.refs[0]?.evalId;
    if (!evalId) continue;
    for (const cd of rep.cellsData ?? []) {
      const k = makeCellKey(evalId, cd.cellId, cd.judgingScheme);
      const list = reportDataByKey.get(k) ?? [];
      list.push({ judgeKey, criteria: cd.criteria, disputes: cd.disputeRiskIds });
      reportDataByKey.set(k, list);
    }
  }

  const evalDirByEvalId = new Map<string, string>();
  const evalStateMetaByEvalCell = new Map<
    string,
    { resolvedModel: string | null; effort: string | null; modelRevision: string | null }
  >();
  for (const es of evalStates) {
    if (es.dirPath && !evalDirByEvalId.has(es.evalId)) {
      evalDirByEvalId.set(es.evalId, es.dirPath);
    }
    for (const art of es.artifacts) {
      const k = `${es.evalId}::${art.cellId}`;
      const prev = evalStateMetaByEvalCell.get(k);
      evalStateMetaByEvalCell.set(k, {
        resolvedModel: pickPreferredString([prev?.resolvedModel, art.resolvedModel]),
        effort: pickPreferredString([prev?.effort, art.effort]),
        modelRevision: pickPreferredString([prev?.modelRevision, art.modelRevision]),
      });
    }
  }

  const grouped = new Map<string, BenchmarkEntry[]>();
  for (const entry of benchRows) {
    const scheme = entry.judgingScheme?.trim() || "direct";
    const key = makeCellKey(entry.evalId, entry.cellId, scheme);
    const list = grouped.get(key) ?? [];
    list.push(entry);
    grouped.set(key, list);
  }

  const insertCell = db.prepare(`
    INSERT INTO cells (
      cell_key, eval_id, cell_id, case_id, tier, complexity, label, harness, model, resolved_model, effort, model_revision, profile_name,
      model_group, flow, flow_version, flow_label, flow_commit, flow_hash, judging_scheme,
      assessment_version, assessment_hash, risk_catalog_version, risk_catalog_hash, auditor,
      created_at, judge_count, mean_combined, mean_outcome, mean_flow, min_combined, max_combined,
      judge_spread, all_checks_passed, all_essential_passed, any_judge_failed, total_works,
      repair_rounds, hitl_turns, duration_sec, tokens_total, tokens_input, tokens_cached,
      tokens_uncached, tokens_output, cache_hit_pct, has_archive, has_local_dir, has_risk_audit,
      risk_total, risk_triggered, risk_mitigated, risk_not_applicable, risk_not_evaluated,
      risk_critical_triggered, risk_material_triggered, risk_strong_triggered, archive_path,
      eval_dir_path, judges_json, risk_audit_paths_json, report_refs_json
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?
    )
  `);
  const insertStage = db.prepare(`
    INSERT INTO cell_stages (
      cell_key, stage_id, stage_order, visits, stage_seqs_json, duration_ms, work_count,
      works_done, works_failed, repair_rounds, harnesses_json, models_json, tokens_total,
      tokens_input, tokens_cached, tokens_uncached, tokens_output, cache_hit_pct, works_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertJudgment = db.prepare(`
    INSERT OR REPLACE INTO cell_judgments (
      cell_key, judge, judge_effort, combined_score, outcome_score, flow_score,
      all_essential_passed, judge_failed, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertCriterion = db.prepare(`
    INSERT OR REPLACE INTO cell_criteria (
      cell_key, judge, stage, axis, criterion_id, score, weight, essential, passed_essential, attribution
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRisk = db.prepare(`
    INSERT OR REPLACE INTO cell_risks (
      cell_key, risk_id, domain, catalog_severity, effective_severity, status,
      stages_affected_json, summary, has_dispute
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const writeCellChildren = (
    key: string,
    evalId: string,
    cellId: string,
    judges: JudgeScoreRow[],
    bestAudit: CompactAuditMeta | null,
  ): void => {
    const stages = stagesByEvalCell.get(`${evalId}::${cellId}`) ?? [];
    for (let i = 0; i < stages.length; i++) {
      const s = stages[i]!;
      insertStage.run(
        key,
        s.stageId,
        i,
        s.visits,
        JSON.stringify(s.stageSeqs),
        s.durationMs,
        s.workCount,
        s.worksDone,
        s.worksFailed,
        s.repairRounds,
        JSON.stringify(s.harnesses),
        JSON.stringify(s.models),
        s.tokensTotal,
        s.tokensInput,
        s.tokensCached,
        s.tokensUncached,
        s.tokensOutput,
        s.cacheHitPct,
        JSON.stringify(s.works),
      );
    }

    for (const j of judges) {
      insertJudgment.run(
        key,
        j.judge,
        j.judgeEffort ?? "",
        j.combinedScore,
        j.outcomeScore,
        j.flowScore,
        j.allEssentialPassed ? 1 : 0,
        j.judgeFailed ? 1 : 0,
        j.createdAt,
      );
    }

    const repData = reportDataByKey.get(key) ?? [];
    const disputedIds = new Set<string>();
    for (const rd of repData) {
      for (const id of rd.disputes) disputedIds.add(id);
      for (const cr of rd.criteria) {
        insertCriterion.run(
          key,
          rd.judgeKey,
          cr.stage,
          cr.axis,
          cr.id,
          cr.score,
          cr.weight,
          cr.essential ? 1 : 0,
          cr.passedEssential ? 1 : 0,
          cr.attribution,
        );
      }
    }

    if (bestAudit) {
      for (const f of bestAudit.findings) {
        insertRisk.run(
          key,
          f.id,
          f.domain,
          f.severity,
          f.effectiveSeverity,
          f.status,
          JSON.stringify(f.stagesAffected),
          f.summary,
          disputedIds.has(f.id) ? 1 : 0,
        );
      }
    }
  };

  db.exec("DELETE FROM cell_risks; DELETE FROM cell_criteria; DELETE FROM cell_judgments; DELETE FROM cell_stages; DELETE FROM cells;");

  const judgedEvalCells = new Set<string>();

  for (const [key, rawRows] of grouped.entries()) {
    const perJudge = new Map<string, BenchmarkEntry>();
    const sorted = [...rawRows].sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    for (const row of sorted) {
      perJudge.set(`${row.judge}::${row.judgeEffort ?? ""}`, row);
    }
    const rowsForCell = Array.from(perJudge.values());
    const latest = rowsForCell[rowsForCell.length - 1]!;
    const cellScheme = latest.judgingScheme?.trim() || "direct";
    judgedEvalCells.add(`${latest.evalId}::${latest.cellId}`);

    const cleanRows = rowsForCell.filter((r) => !isFailedEntry(r));
    const scoreRows = cleanRows.length > 0 ? cleanRows : rowsForCell;
    const avg = (vals: number[]): number | null =>
      vals.length === 0 ? null : round1(vals.reduce((a, b) => a + b, 0) / vals.length);

    const combinedVals = scoreRows.map((r) => r.combinedScore).filter((n) => Number.isFinite(n));
    const outcomeVals = scoreRows.map((r) => r.outcomeScore).filter((n) => Number.isFinite(n));
    const flowVals = scoreRows.map((r) => r.flowScore).filter((n) => Number.isFinite(n));
    const minCombined = combinedVals.length > 0 ? round1(Math.min(...combinedVals)) : null;
    const maxCombined = combinedVals.length > 0 ? round1(Math.max(...combinedVals)) : null;
    const judgeSpread = minCombined !== null && maxCombined !== null ? round1(maxCombined - minCombined) : null;

    const archivePath = pickPreferredString(
      rowsForCell
        .map((r) => (r.archivePath && fs.existsSync(r.archivePath) ? r.archivePath : null))
        .concat(archiveByEvalId.get(latest.evalId) ?? null),
    );
    const evalDirPath = evalDirByEvalId.get(latest.evalId) ?? null;
    const matchingAudits = auditsByEvalCell.get(`${latest.evalId}::${latest.cellId}`) ?? [];
    const standaloneAuditRefs = matchingAudits
      .filter((a) => !a.ref.filePath.includes("#"))
      .map((a) => a.ref);
    const riskCatalogHash = pickPreferredString([...rowsForCell].reverse().map((r) => r.riskCatalogHash));
    const riskCatalogVersion = pickPreferredString([...rowsForCell].reverse().map((r) => r.riskCatalogVersion));
    const bestAudit = pickBestAudit(matchingAudits, cellScheme, riskCatalogHash, riskCatalogVersion);

    const judges: JudgeScoreRow[] = rowsForCell
      .map((r) => ({
        judge: r.judge,
        judgeEffort: r.judgeEffort ?? null,
        combinedScore: r.combinedScore,
        outcomeScore: r.outcomeScore,
        flowScore: r.flowScore,
        allEssentialPassed: r.allEssentialPassed,
        judgeFailed: isFailedEntry(r),
        ...(r.failedJudgeStages ? { failedJudgeStages: r.failedJudgeStages } : {}),
        createdAt: r.createdAt,
      }))
      .sort((a, b) => a.judge.localeCompare(b.judge));

    const tokensInput = latest.tokensInput ?? null;
    const tokensCached = latest.tokensCached ?? null;
    const flowVersion = pickPreferredString([...rowsForCell].reverse().map((r) => r.flowVersion));
    const flowLabel = flowVersion ? `${latest.flow}@${flowVersion}` : latest.flow;
    const latestCreated = rowsForCell.map((r) => r.createdAt || "").sort().at(-1) ?? latest.createdAt;
    const rs = bestAudit?.ref.summary ?? null;
    const esMeta = evalStateMetaByEvalCell.get(`${latest.evalId}::${latest.cellId}`);
    const cellResolvedFromEvents = resolvedModelsByEvalCell.get(`${latest.evalId}::${latest.cellId}`) ?? [];
    const stageResolvedFallback =
      cellResolvedFromEvents.length === 1 ? cellResolvedFromEvents[0]! : null;
    const cellResolvedModel = pickPreferredString(
      [...rowsForCell].reverse().map((r) => r.resolvedModel).concat(esMeta?.resolvedModel ?? null, stageResolvedFallback),
    );
    const cellEffort = pickPreferredString([...rowsForCell].reverse().map((r) => r.effort).concat(esMeta?.effort ?? null));
    const cellModelRevision = pickPreferredString(
      [...rowsForCell].reverse().map((r) => r.modelRevision).concat(esMeta?.modelRevision ?? null),
    );
    const modelGroup = computeModelGroup({
      profileName: latest.profileName,
      model: latest.model,
      resolvedModel: cellResolvedModel,
      modelRevision: cellModelRevision,
      harness: latest.harness,
    });

    insertCell.run(
      key,
      latest.evalId,
      latest.cellId,
      latest.caseId,
      latest.tier ?? null,
      latest.complexity ?? null,
      latest.label,
      latest.harness,
      latest.model ?? null,
      cellResolvedModel,
      cellEffort,
      cellModelRevision,
      latest.profileName ?? null,
      modelGroup,
      latest.flow,
      flowVersion,
      flowLabel,
      pickPreferredString([...rowsForCell].reverse().map((r) => r.flowCommit)),
      pickPreferredString([...rowsForCell].reverse().map((r) => r.flowHash)),
      cellScheme,
      pickPreferredString([...rowsForCell].reverse().map((r) => r.assessmentVersion)),
      pickPreferredString([...rowsForCell].reverse().map((r) => r.assessmentHash)),
      riskCatalogVersion,
      riskCatalogHash,
      pickPreferredString([...rowsForCell].reverse().map((r) => r.auditor)),
      latestCreated,
      rowsForCell.length,
      avg(combinedVals),
      avg(outcomeVals),
      avg(flowVals),
      minCombined,
      maxCombined,
      judgeSpread,
      rowsForCell.every((r) => r.allChecksPassed) ? 1 : 0,
      scoreRows.every((r) => r.allEssentialPassed) ? 1 : 0,
      rowsForCell.some((r) => isFailedEntry(r)) ? 1 : 0,
      latest.totalWorks ?? 0,
      latest.repairRounds ?? 0,
      latest.hitlTurns ?? 0,
      latest.durationSec ?? 0,
      latest.tokensTotal ?? null,
      tokensInput,
      tokensCached,
      latest.tokensUncached ?? null,
      latest.tokensOutput ?? null,
      computeCacheHitPct(tokensInput, tokensCached),
      archivePath ? 1 : 0,
      evalDirPath ? 1 : 0,
      bestAudit ? 1 : 0,
      rs?.total ?? null,
      rs?.triggered ?? null,
      rs?.mitigated ?? null,
      rs?.notApplicable ?? null,
      rs?.notEvaluated ?? null,
      rs?.criticalTriggered ?? null,
      rs?.materialTriggered ?? null,
      rs?.strongTriggered ?? null,
      archivePath,
      evalDirPath,
      JSON.stringify(judges),
      JSON.stringify(standaloneAuditRefs),
      JSON.stringify(reportRefsByKey.get(key) ?? []),
    );

    writeCellChildren(key, latest.evalId, latest.cellId, judges, bestAudit);
  }

  // Unjudged cells from eval-state.json
  const seenUnjudged = new Set<string>();
  for (const es of evalStates) {
    for (const art of es.artifacts) {
      if (judgedEvalCells.has(`${es.evalId}::${art.cellId}`)) continue;
      const key = makeCellKey(es.evalId, art.cellId, "unjudged");
      if (seenUnjudged.has(key)) continue;
      seenUnjudged.add(key);

      const archivePath = archiveByEvalId.get(es.evalId) ?? null;
      const evalDirPath = es.dirPath || evalDirByEvalId.get(es.evalId) || null;
      const matchingAudits = auditsByEvalCell.get(`${es.evalId}::${art.cellId}`) ?? [];
      const standaloneAuditRefs = matchingAudits
        .filter((a) => !a.ref.filePath.includes("#"))
        .map((a) => a.ref);
      const bestAudit = pickBestAudit(matchingAudits, "unjudged", null, null);
      const artResolvedFromEvents = resolvedModelsByEvalCell.get(`${es.evalId}::${art.cellId}`) ?? [];
      const artStageResolvedFallback =
        artResolvedFromEvents.length === 1 ? artResolvedFromEvents[0]! : null;
      const artResolvedModel = pickPreferredString([art.resolvedModel, artStageResolvedFallback]);
      const artEffort = pickPreferredString([art.effort]);
      const artModelRevision = pickPreferredString([art.modelRevision]);
      const modelGroup = computeModelGroup({
        profileName: art.profileName,
        model: art.model,
        resolvedModel: artResolvedModel,
        modelRevision: artModelRevision,
        harness: art.harness,
      });
      const flowLabel = art.flowVersion ? `${art.flow}@${art.flowVersion}` : art.flow;
      const rs = bestAudit?.ref.summary ?? null;

      insertCell.run(
        key,
        es.evalId,
        art.cellId,
        es.caseId,
        null,
        null,
        art.label,
        art.harness,
        art.model,
        artResolvedModel,
        artEffort,
        artModelRevision,
        art.profileName,
        modelGroup,
        art.flow,
        art.flowVersion,
        flowLabel,
        art.flowCommit,
        art.flowHash,
        "unjudged",
        null,
        null,
        bestAudit?.ref.catalogVersion ?? null,
        bestAudit?.ref.catalogHash ? bestAudit.ref.catalogHash.slice(0, 12) : null,
        null,
        es.createdAt,
        0,
        null,
        null,
        null,
        null,
        null,
        null,
        art.allChecksPassed ? 1 : 0,
        null,
        0,
        art.totalWorks,
        art.repairRounds,
        art.hitlTurns,
        art.durationSec,
        art.tokensTotal,
        art.tokensInput,
        art.tokensCached,
        art.tokensUncached,
        art.tokensOutput,
        computeCacheHitPct(art.tokensInput, art.tokensCached),
        archivePath ? 1 : 0,
        evalDirPath ? 1 : 0,
        bestAudit ? 1 : 0,
        rs?.total ?? null,
        rs?.triggered ?? null,
        rs?.mitigated ?? null,
        rs?.notApplicable ?? null,
        rs?.notEvaluated ?? null,
        rs?.criticalTriggered ?? null,
        rs?.materialTriggered ?? null,
        rs?.strongTriggered ?? null,
        archivePath,
        evalDirPath,
        "[]",
        JSON.stringify(standaloneAuditRefs),
        "[]",
      );

      writeCellChildren(key, es.evalId, art.cellId, [], bestAudit);
    }
  }

  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_synced_at', ?)").run(syncedAt);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('warnings_json', ?)").run(JSON.stringify(warnings));
  return warnings;
}

function parseSourceFile(file: { filePath: string; kind: SourceKind }): {
  metaJson: string;
  unpackedArchive: boolean;
  warning?: string;
} {
  try {
    if (file.kind === "benchmarks") {
      return { metaJson: JSON.stringify(parseBenchmarksFile(file.filePath)), unpackedArchive: false };
    }
    if (file.kind === "risk-audit") {
      return { metaJson: JSON.stringify(parseAuditFile(file.filePath)), unpackedArchive: false };
    }
    if (file.kind === "report") {
      return { metaJson: JSON.stringify(parseReportFile(file.filePath)), unpackedArchive: false };
    }
    if (file.kind === "eval-state") {
      const state = parseEvalStateFile(file.filePath);
      const stagesByCell: Record<string, StageBreakdown[]> = {};
      const resolvedModelsByCell: Record<string, string[]> = {};
      if (state) {
        const cellsDir = path.join(state.dirPath, "cells");
        if (fs.existsSync(cellsDir)) {
          for (const art of state.artifacts) {
            const dbPath = path.join(cellsDir, art.cellId, "flow-home", "coordinator.sqlite");
            if (fs.existsSync(dbPath)) {
              try {
                const parsedStages = readCellStageBreakdown(dbPath);
                stagesByCell[art.cellId] = parsedStages.stages;
                if (parsedStages.resolvedModels.length > 0) {
                  resolvedModelsByCell[art.cellId] = parsedStages.resolvedModels;
                }
              } catch {
                // ignore unreadable live sqlite
              }
            }
          }
        }
      }
      const meta: CompactEvalStateMeta | null = state ? { state, stagesByCell, resolvedModelsByCell } : null;
      return { metaJson: JSON.stringify(meta), unpackedArchive: false };
    }
    if (file.kind === "archive") {
      return { metaJson: JSON.stringify(parseArchiveFile(file.filePath)), unpackedArchive: true };
    }
    return { metaJson: "null", unpackedArchive: false };
  } catch (err) {
    return {
      metaJson: "null",
      unpackedArchive: file.kind === "archive",
      warning: `Skipped unreadable ${file.filePath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function removeDbSidecars(dbPath: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const p = `${dbPath}${suffix}`;
    if (fs.existsSync(p)) {
      try {
        fs.rmSync(p, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

function needsSchemaReplacement(dbPath: string, resultsDir: string): boolean {
  if (!fs.existsSync(dbPath)) return true;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const verRow = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    if (Number(verRow?.user_version ?? 0) !== ANALYTICS_SCHEMA_VERSION) return true;
    const dirRow = db.prepare("SELECT value FROM meta WHERE key = 'results_dir'").get() as { value?: string } | undefined;
    if (dirRow?.value !== resultsDir) return true;
    return false;
  } catch {
    return true;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Incrementally syncs (or atomically rebuilds) the SQLite analytical projection for `resultsDir`.
 */
export function syncAnalyticsProjection(opts?: {
  resultsDir?: string;
  cacheDir?: string;
  dbPath?: string;
  rebuild?: boolean;
}): IndexSyncResult {
  const startMs = Date.now();
  const resultsDir = path.resolve(opts?.resultsDir ?? defaultResultsDir());
  const dbPath = resolveAnalyticsDbPath({ dbPath: opts?.dbPath, resultsDir, cacheDir: opts?.cacheDir });
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  return withFileLockSync(dbPath, { leaseMs: 180_000, timeoutMs: 20_000 }, () => {
    const replaceFile = needsSchemaReplacement(dbPath, resultsDir);
    const inPlaceRebuild = !replaceFile && opts?.rebuild === true;
    const currentFiles = discoverSourceFiles(resultsDir);
    const currentByPath = new Map(currentFiles.map((f) => [f.filePath, f]));

    let reusedFiles = 0;
    let updatedFiles = 0;
    let removedFiles = 0;
    let unpackedArchives = 0;
    let warnings: string[] = [];
    const syncedAt = new Date().toISOString();

    if (replaceFile) {
      const tmpDb = path.join(
        path.dirname(dbPath),
        `.${path.basename(dbPath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
      );
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(tmpDb);
        initSchema(db, resultsDir);
        const upsertSrc = db.prepare(
          "INSERT OR REPLACE INTO source_files (file_path, mtime_ms, size_bytes, kind, meta_json, warning) VALUES (?, ?, ?, ?, ?, ?)",
        );
        const parsedBatch = currentFiles.map((f) => {
          const parsed = parseSourceFile(f);
          if (parsed.unpackedArchive) unpackedArchives += 1;
          updatedFiles += 1;
          return { f, parsed };
        });
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const { f, parsed } of parsedBatch) {
            upsertSrc.run(f.filePath, f.mtimeMs, f.sizeBytes, f.kind, parsed.metaJson, parsed.warning ?? null);
          }
          warnings = rebuildProjectionTablesInTx(db, syncedAt);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        // Switch temp DB to DELETE mode so zero sidecar files remain prior to rename
        db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;");
        db.close();
        db = null;
        removeDbSidecars(tmpDb);
        fs.renameSync(tmpDb, dbPath);
      } finally {
        try {
          db?.close();
        } catch {
          // ignore
        }
        if (fs.existsSync(tmpDb)) fs.rmSync(tmpDb, { force: true });
        removeDbSidecars(tmpDb);
      }

      const readDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return {
          dbPath,
          resultsDir,
          schemaVersion: ANALYTICS_SCHEMA_VERSION,
          rebuilt: true,
          reusedFiles: 0,
          updatedFiles,
          removedFiles: 0,
          unpackedArchives,
          durationMs: Date.now() - startMs,
          stats: readDbStats(readDb, dbPath),
          warnings,
        };
      } finally {
        readDb.close();
      }
    }

    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
      const existing = inPlaceRebuild
        ? []
        : (db
            .prepare("SELECT file_path, mtime_ms, size_bytes, kind, meta_json FROM source_files")
            .all() as unknown as SourceRow[]);
      const existingByPath = new Map(existing.map((r) => [r.file_path, r]));

      const toParse: typeof currentFiles = [];
      for (const f of currentFiles) {
        const prev = existingByPath.get(f.filePath);
        if (!inPlaceRebuild && prev && prev.mtime_ms === f.mtimeMs && prev.size_bytes === f.sizeBytes && prev.kind === f.kind) {
          reusedFiles += 1;
        } else {
          toParse.push(f);
        }
      }
      const toRemove = inPlaceRebuild ? [] : existing.filter((r) => !currentByPath.has(r.file_path)).map((r) => r.file_path);
      removedFiles = toRemove.length;

      if (inPlaceRebuild || toParse.length > 0 || toRemove.length > 0) {
        const parsedBatch = toParse.map((f) => {
          const parsed = parseSourceFile(f);
          if (parsed.unpackedArchive) unpackedArchives += 1;
          updatedFiles += 1;
          return { f, parsed };
        });

        const upsertSrc = db.prepare(
          "INSERT OR REPLACE INTO source_files (file_path, mtime_ms, size_bytes, kind, meta_json, warning) VALUES (?, ?, ?, ?, ?, ?)",
        );
        const delSrc = db.prepare("DELETE FROM source_files WHERE file_path = ?");
        db.exec("BEGIN IMMEDIATE");
        try {
          if (inPlaceRebuild) {
            db.exec("DELETE FROM source_files;");
          }
          for (const { f, parsed } of parsedBatch) {
            upsertSrc.run(f.filePath, f.mtimeMs, f.sizeBytes, f.kind, parsed.metaJson, parsed.warning ?? null);
          }
          for (const fp of toRemove) {
            delSrc.run(fp);
          }
          warnings = rebuildProjectionTablesInTx(db, syncedAt);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      } else {
        const wRow = db.prepare("SELECT value FROM meta WHERE key = 'warnings_json'").get() as { value?: string } | undefined;
        if (wRow?.value) {
          try {
            const parsed = JSON.parse(wRow.value) as string[];
            if (Array.isArray(parsed)) warnings.push(...parsed);
          } catch {
            // ignore
          }
        }
      }

      return {
        dbPath,
        resultsDir,
        schemaVersion: ANALYTICS_SCHEMA_VERSION,
        rebuilt: inPlaceRebuild,
        reusedFiles,
        updatedFiles,
        removedFiles,
        unpackedArchives,
        durationMs: Date.now() - startMs,
        stats: readDbStats(db, dbPath),
        warnings,
      };
    } finally {
      db.close();
    }
  });
}

interface RawCellDbRow {
  cell_key: string;
  eval_id: string;
  cell_id: string;
  case_id: string;
  tier: string | null;
  complexity: number | null;
  label: string;
  harness: string;
  model: string | null;
  resolved_model: string | null;
  effort: string | null;
  model_revision: string | null;
  profile_name: string | null;
  model_group: string;
  flow: string;
  flow_version: string | null;
  flow_commit: string | null;
  flow_hash: string | null;
  judging_scheme: string;
  assessment_version: string | null;
  assessment_hash: string | null;
  risk_catalog_version: string | null;
  risk_catalog_hash: string | null;
  auditor: string | null;
  created_at: string;
  judge_count: number;
  mean_combined: number | null;
  mean_outcome: number | null;
  mean_flow: number | null;
  min_combined: number | null;
  max_combined: number | null;
  judge_spread: number | null;
  all_checks_passed: number;
  all_essential_passed: number | null;
  any_judge_failed: number;
  total_works: number;
  repair_rounds: number;
  hitl_turns: number;
  duration_sec: number;
  tokens_total: number | null;
  tokens_input: number | null;
  tokens_cached: number | null;
  tokens_uncached: number | null;
  tokens_output: number | null;
  cache_hit_pct: number | null;
  has_archive: number;
  has_local_dir: number;
  has_risk_audit: number;
  risk_total: number | null;
  risk_triggered: number | null;
  risk_mitigated: number | null;
  risk_not_applicable: number | null;
  risk_not_evaluated: number | null;
  risk_critical_triggered: number | null;
  risk_material_triggered: number | null;
  risk_strong_triggered: number | null;
  archive_path: string | null;
  eval_dir_path: string | null;
  judges_json: string;
  risk_audit_paths_json: string;
  report_refs_json: string;
}

export function readProjectionCatalog(
  dbPath: string,
  filter?: CatalogQueryFilter,
): ExplorerIndexSnapshot {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const dirRow = db.prepare("SELECT value FROM meta WHERE key = 'results_dir'").get() as { value?: string } | undefined;
    const warnRow = db.prepare("SELECT value FROM meta WHERE key = 'warnings_json'").get() as { value?: string } | undefined;
    const resultsDir = dirRow?.value ?? defaultResultsDir();
    let warnings: string[] = [];
    if (warnRow?.value) {
      try {
        warnings = JSON.parse(warnRow.value) as string[];
      } catch {
        warnings = [];
      }
    }

    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter?.riskId?.trim()) {
      const riskStatus = filter.riskStatus?.trim() || "triggered";
      where.push("EXISTS (SELECT 1 FROM cell_risks r WHERE r.cell_key = cells.cell_key AND r.risk_id = ? AND r.status = ?)");
      params.push(filter.riskId.trim(), riskStatus);
    }
    if (filter?.failedCriterionId?.trim()) {
      where.push(
        "EXISTS (SELECT 1 FROM cell_criteria cr WHERE cr.cell_key = cells.cell_key AND cr.criterion_id = ? AND cr.passed_essential = 0)",
      );
      params.push(filter.failedCriterionId.trim());
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    const rows = db
      .prepare(`SELECT * FROM cells ${whereSql} ORDER BY created_at DESC`)
      .all(...params) as unknown as RawCellDbRow[];

    const byKey = new Map<string, IndexedCellInternal>();
    const cells: CatalogCellSummary[] = [];

    for (const r of rows) {
      const judges = JSON.parse(r.judges_json) as JudgeScoreRow[];
      const riskAuditPaths = JSON.parse(r.risk_audit_paths_json) as IndexedAuditRef[];
      const reportRefs = JSON.parse(r.report_refs_json) as IndexedReportRef[];
      const summary: CatalogCellSummary = {
        key: r.cell_key,
        evalId: r.eval_id,
        cellId: r.cell_id,
        caseId: r.case_id,
        tier: r.tier,
        complexity: r.complexity,
        label: r.label,
        harness: r.harness,
        model: r.model,
        resolvedModel: r.resolved_model,
        modelGroup: r.model_group,
        effort: r.effort,
        modelRevision: r.model_revision,
        profileName: r.profile_name,
        flow: r.flow,
        flowVersion: r.flow_version,
        flowCommit: r.flow_commit,
        flowHash: r.flow_hash,
        judgingScheme: r.judging_scheme,
        assessmentVersion: r.assessment_version,
        assessmentHash: r.assessment_hash,
        riskCatalogVersion: r.risk_catalog_version,
        riskCatalogHash: r.risk_catalog_hash,
        auditor: r.auditor,
        createdAt: r.created_at,
        judgeCount: r.judge_count,
        meanCombined: r.mean_combined,
        meanOutcome: r.mean_outcome,
        meanFlow: r.mean_flow,
        minCombined: r.min_combined,
        maxCombined: r.max_combined,
        judgeSpread: r.judge_spread,
        allChecksPassed: r.all_checks_passed === 1,
        allEssentialPassed: r.all_essential_passed === 1,
        anyJudgeFailed: r.any_judge_failed === 1,
        totalWorks: r.total_works,
        repairRounds: r.repair_rounds,
        hitlTurns: r.hitl_turns,
        durationSec: r.duration_sec,
        tokensTotal: r.tokens_total,
        tokensInput: r.tokens_input,
        tokensCached: r.tokens_cached,
        tokensUncached: r.tokens_uncached,
        tokensOutput: r.tokens_output,
        cacheHitPct: r.cache_hit_pct,
        judges,
        hasArchive: r.has_archive === 1,
        hasLocalDir: r.has_local_dir === 1,
        hasRiskAudit: r.has_risk_audit === 1,
        riskSummary:
          r.risk_total !== null
            ? {
                total: r.risk_total,
                triggered: r.risk_triggered ?? 0,
                mitigated: r.risk_mitigated ?? 0,
                notApplicable: r.risk_not_applicable ?? 0,
                notEvaluated: r.risk_not_evaluated ?? 0,
                criticalTriggered: r.risk_critical_triggered ?? 0,
                materialTriggered: r.risk_material_triggered ?? 0,
                strongTriggered: r.risk_strong_triggered ?? 0,
              }
            : null,
      };
      cells.push(summary);
      byKey.set(r.cell_key, {
        summary,
        archivePath: r.archive_path,
        evalDirPath: r.eval_dir_path,
        riskAuditPaths,
        reportRefs,
      });
    }

    const colDistinct = (sql: string): string[] =>
      (db.prepare(sql).all() as Array<{ v?: string | null }>)
        .map((row) => row.v)
        .filter((v): v is string => Boolean(v && v.trim()))
        .sort((a, b) => a.localeCompare(b));

    const facets: CatalogFacets = {
      tiers: colDistinct("SELECT DISTINCT tier AS v FROM cells WHERE tier IS NOT NULL"),
      cases: colDistinct("SELECT DISTINCT case_id AS v FROM cells WHERE case_id != ''"),
      models: colDistinct("SELECT DISTINCT model_group AS v FROM cells WHERE model_group != ''"),
      harnesses: colDistinct("SELECT DISTINCT harness AS v FROM cells WHERE harness != ''"),
      flows: colDistinct("SELECT DISTINCT flow_label AS v FROM cells WHERE flow_label != ''"),
      judgingSchemes: colDistinct("SELECT DISTINCT judging_scheme AS v FROM cells WHERE judging_scheme != ''"),
      riskIds: colDistinct("SELECT DISTINCT risk_id AS v FROM cell_risks WHERE status = 'triggered'"),
    };

    const dbStats = readDbStats(db, dbPath);
    const scannedAt = dbStats.syncedAt || new Date().toISOString();
    return {
      resultsDir,
      scannedAt,
      byKey,
      response: {
        resultsDir,
        scannedAt,
        totalCells: cells.length,
        cells,
        facets,
        dbStats,
        warnings,
      },
    };
  } finally {
    db.close();
  }
}

export function readProjectionCellStages(dbPath: string, cellKey: string): StageBreakdown[] {
  if (!fs.existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT * FROM cell_stages WHERE cell_key = ? ORDER BY stage_order ASC")
      .all(cellKey) as unknown as Array<{
      stage_id: string;
      visits: number;
      stage_seqs_json: string;
      duration_ms: number;
      work_count: number;
      works_done: number;
      works_failed: number;
      repair_rounds: number;
      harnesses_json: string;
      models_json: string;
      tokens_total: number | null;
      tokens_input: number | null;
      tokens_cached: number | null;
      tokens_uncached: number | null;
      tokens_output: number | null;
      cache_hit_pct: number | null;
      works_json: string;
    }>;

    return rows.map((r) => ({
      stageId: r.stage_id,
      visits: r.visits,
      stageSeqs: JSON.parse(r.stage_seqs_json) as number[],
      durationMs: r.duration_ms,
      workCount: r.work_count,
      worksDone: r.works_done,
      worksFailed: r.works_failed,
      repairRounds: r.repair_rounds,
      harnesses: JSON.parse(r.harnesses_json) as string[],
      models: JSON.parse(r.models_json) as string[],
      tokensTotal: r.tokens_total,
      tokensInput: r.tokens_input,
      tokensCached: r.tokens_cached,
      tokensUncached: r.tokens_uncached,
      tokensOutput: r.tokens_output,
      cacheHitPct: r.cache_hit_pct,
      works: JSON.parse(r.works_json) as StageBreakdown["works"],
    }));
  } finally {
    db.close();
  }
}

export function queryAnalyticsOverview(
  dbPath: string,
  filter?: { tier?: string; caseId?: string; judgingScheme?: string },
): AnalyticsResponse {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const where: string[] = [];
    const params: string[] = [];
    if (filter?.tier?.trim()) {
      where.push("c.tier = ?");
      params.push(filter.tier.trim());
    }
    if (filter?.caseId?.trim()) {
      where.push("c.case_id = ?");
      params.push(filter.caseId.trim());
    }
    if (filter?.judgingScheme?.trim()) {
      where.push("c.judging_scheme = ?");
      params.push(filter.judgingScheme.trim());
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    const lbRows = db
      .prepare(`
        SELECT
          c.case_id, c.tier, c.model_group, c.flow_label, c.judging_scheme,
          COUNT(*) AS samples,
          AVG(c.mean_combined) AS mean_combined,
          MIN(c.mean_combined) AS min_combined,
          MAX(c.mean_combined) AS max_combined,
          AVG(c.mean_outcome) AS mean_outcome,
          AVG(c.mean_flow) AS mean_flow,
          AVG(c.tokens_uncached) AS mean_uncached,
          AVG(c.tokens_total) AS mean_total,
          AVG(c.cache_hit_pct) AS mean_cache_hit,
          AVG(c.duration_sec) AS mean_dur,
          SUM(c.all_checks_passed) AS checks_pass,
          COALESCE(SUM(CASE WHEN c.all_essential_passed = 1 THEN 1 ELSE 0 END), 0) AS ess_pass,
          AVG(c.risk_critical_triggered) AS avg_crit,
          AVG(c.risk_material_triggered) AS avg_mat,
          json_group_array(c.cell_key) AS cell_keys
        FROM cells c
        ${whereSql}
        GROUP BY c.case_id, c.tier, c.model_group, c.flow_label, c.judging_scheme
        ORDER BY c.case_id ASC, c.tier ASC, COALESCE(AVG(c.mean_combined), -1) DESC
      `)
      .all(...params) as unknown as Array<Record<string, unknown>>;

    const r1OrNull = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? round1(v) : null;
    const r2OrNull = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? round2(v) : null;

    const leaderboard: LeaderboardRow[] = lbRows.map((r) => ({
      caseId: String(r.case_id ?? ""),
      tier: typeof r.tier === "string" ? r.tier : null,
      modelGroup: String(r.model_group ?? ""),
      flowLabel: String(r.flow_label ?? ""),
      judgingScheme: String(r.judging_scheme ?? ""),
      samples: Number(r.samples ?? 0),
      meanCombined: r1OrNull(r.mean_combined),
      minCombined: r1OrNull(r.min_combined),
      maxCombined: r1OrNull(r.max_combined),
      meanOutcome: r1OrNull(r.mean_outcome),
      meanFlow: r1OrNull(r.mean_flow),
      meanUncached: typeof r.mean_uncached === "number" ? Math.round(r.mean_uncached) : null,
      meanTotalTokens: typeof r.mean_total === "number" ? Math.round(r.mean_total) : null,
      meanCacheHitPct: r1OrNull(r.mean_cache_hit),
      meanDurationSec: r1OrNull(r.mean_dur),
      checksPassCount: Number(r.checks_pass ?? 0),
      essentialPassCount: Number(r.ess_pass ?? 0),
      avgCriticalRisks: r2OrNull(r.avg_crit),
      avgMaterialRisks: r2OrNull(r.avg_mat),
      cellKeys:
        typeof r.cell_keys === "string"
          ? (JSON.parse(r.cell_keys) as string[]).filter(Boolean)
          : [],
    }));

    const stRows = db
      .prepare(`
        SELECT
          c.model_group, c.flow_label, s.stage_id,
          COUNT(*) AS samples,
          AVG(s.duration_ms) / 1000.0 AS avg_dur_sec,
          AVG(s.tokens_uncached) AS avg_uncached,
          AVG(s.tokens_total) AS avg_total,
          CASE WHEN SUM(s.tokens_input) > 0 THEN (SUM(s.tokens_cached) * 100.0) / SUM(s.tokens_input) ELSE NULL END AS avg_hit,
          AVG(s.repair_rounds) AS avg_repairs
        FROM cell_stages s
        JOIN cells c ON c.cell_key = s.cell_key
        ${whereSql}
        GROUP BY c.model_group, c.flow_label, s.stage_id
        ORDER BY c.model_group ASC, c.flow_label ASC, MIN(s.stage_order) ASC
      `)
      .all(...params) as unknown as Array<Record<string, unknown>>;

    const stageProfile: StageProfileRow[] = stRows.map((r) => ({
      modelGroup: String(r.model_group ?? ""),
      flowLabel: String(r.flow_label ?? ""),
      stageId: String(r.stage_id ?? ""),
      samples: Number(r.samples ?? 0),
      avgDurationSec: round1(Number(r.avg_dur_sec ?? 0)),
      avgUncached: typeof r.avg_uncached === "number" ? Math.round(r.avg_uncached) : null,
      avgTotalTokens: typeof r.avg_total === "number" ? Math.round(r.avg_total) : null,
      avgCacheHitPct: r1OrNull(r.avg_hit),
      avgRepairs: round2(Number(r.avg_repairs ?? 0)),
    }));

    const riskRows = db
      .prepare(`
        SELECT
          r.risk_id, r.domain, r.catalog_severity, r.status, c.model_group, r.cell_key,
          c.eval_id, c.cell_id, c.judging_scheme
        FROM cell_risks r
        JOIN cells c ON c.cell_key = r.cell_key
        ${whereSql ? `${whereSql} AND r.status != 'not_evaluated'` : "WHERE r.status != 'not_evaluated'"}
      `)
      .all(...params) as unknown as Array<{
      risk_id: string;
      domain: string;
      catalog_severity: RiskCatalogSeverity;
      status: string;
      model_group: string;
      cell_key: string;
      eval_id: string;
      cell_id: string;
      judging_scheme: string;
    }>;

    // Deduplicate physical (eval_id, cell_id) across schemes when no explicit judgingScheme filter is set
    const schemeRank = (s: string): number =>
      s === "risk-audit:v2.1" ? 4 : s === "risk-audit:v2" ? 3 : s.startsWith("risk-audit:") ? 2 : s === "unjudged" ? 1 : 0;
    const bestSchemeByEvalCell = new Map<string, string>();
    if (!filter?.judgingScheme?.trim()) {
      for (const rr of riskRows) {
        const pk = `${rr.eval_id}::${rr.cell_id}`;
        const prev = bestSchemeByEvalCell.get(pk);
        if (!prev || schemeRank(rr.judging_scheme) > schemeRank(prev)) {
          bestSchemeByEvalCell.set(pk, rr.judging_scheme);
        }
      }
    }

    const riskMap = new Map<
      string,
      {
        riskId: string;
        domain: string;
        catalogSeverity: RiskCatalogSeverity;
        triggeredCount: number;
        auditedCount: number;
        byModel: Record<string, { triggered: number; audited: number }>;
        triggeredCellKeys: Set<string>;
      }
    >();
    for (const rr of riskRows) {
      if (!filter?.judgingScheme?.trim()) {
        const winner = bestSchemeByEvalCell.get(`${rr.eval_id}::${rr.cell_id}`);
        if (winner && rr.judging_scheme !== winner) continue;
      }
      let bucket = riskMap.get(rr.risk_id);
      if (!bucket) {
        bucket = {
          riskId: rr.risk_id,
          domain: rr.domain,
          catalogSeverity: rr.catalog_severity,
          triggeredCount: 0,
          auditedCount: 0,
          byModel: {},
          triggeredCellKeys: new Set<string>(),
        };
        riskMap.set(rr.risk_id, bucket);
      }
      bucket.auditedCount += 1;
      const m = bucket.byModel[rr.model_group] ?? { triggered: 0, audited: 0 };
      m.audited += 1;
      if (rr.status === "triggered") {
        bucket.triggeredCount += 1;
        m.triggered += 1;
        bucket.triggeredCellKeys.add(rr.cell_key);
      }
      bucket.byModel[rr.model_group] = m;
    }

    const riskHeatmap: RiskHeatmapRow[] = Array.from(riskMap.values())
      .map((b) => ({
        riskId: b.riskId,
        domain: b.domain,
        catalogSeverity: b.catalogSeverity,
        triggeredCount: b.triggeredCount,
        auditedCount: b.auditedCount,
        triggerRatePct: b.auditedCount > 0 ? round1((b.triggeredCount / b.auditedCount) * 100) : 0,
        byModel: b.byModel,
        triggeredCellKeys: Array.from(b.triggeredCellKeys),
      }))
      .sort((a, b) => b.triggeredCount - a.triggeredCount || b.triggerRatePct - a.triggerRatePct || a.riskId.localeCompare(b.riskId));

    return {
      generatedAt: new Date().toISOString(),
      filter: {
        tier: filter?.tier?.trim() || null,
        caseId: filter?.caseId?.trim() || null,
        judgingScheme: filter?.judgingScheme?.trim() || null,
      },
      dbStats: readDbStats(db, dbPath),
      leaderboard,
      stageProfile,
      riskHeatmap,
    };
  } finally {
    db.close();
  }
}

/**
 * Best-effort incremental refresh if a projection DB for `resultsDir` already exists on disk.
 * Never creates a new DB unexpectedly and never throws into CLI caller workflows.
 */
export function maybeRefreshExistingProjection(resultsDir: string): void {
  try {
    const resolved = path.resolve(resultsDir);
    const dbPath = resolveAnalyticsDbPath({ resultsDir: resolved });
    if (!fs.existsSync(dbPath)) return;
    // Never overwrite a DB belonging to a different resultsDir (e.g. via DD_EVAL_ANALYTICS_DB)
    let ro: DatabaseSync | null = null;
    try {
      ro = new DatabaseSync(dbPath, { readOnly: true });
      const dirRow = ro.prepare("SELECT value FROM meta WHERE key = 'results_dir'").get() as { value?: string } | undefined;
      if (dirRow?.value !== resolved) return;
    } catch {
      return;
    } finally {
      try {
        ro?.close();
      } catch {
        // ignore
      }
    }
    syncAnalyticsProjection({ resultsDir: resolved, dbPath });
  } catch {
    // non-fatal best-effort projection refresh
  }
}
