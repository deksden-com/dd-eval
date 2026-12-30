import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPublicAccountsReadOnly } from "../account-pool.js";
import { deriveCellJudgingScheme } from "../archive.js";
import { loadAssessmentFile } from "../case-loader.js";
import { readRecentEvalEvents } from "../events.js";
import { inspectHostSlots } from "../host-slots.js";
import { inspectEvalStatus, isPidAlive, readContainedLogTail, readJobRecord, readLogTail, resolveContainedLogPath } from "../job.js";
import { getEffectiveFindingSeverity, loadRiskCatalog } from "../risk-catalog.js";
import type {
  AssessmentSpec,
  CellEvalArtifact,
  CellRiskAuditReport,
  CheckResult,
  CriterionScore,
  DomainAuditFinding,
  MatrixEvalReport,
  RiskCatalog,
  RiskCatalogSeverity,
  StageJudgment,
} from "../types.js";
import {
  ALLOWED_ARTIFACT_EXTS,
  defaultUiCacheDir,
  ensureUnpackedArchive,
  readContainedTextFile,
} from "./archive-cache.js";
import {
  queryAnalyticsOverview,
  readProjectionCatalog,
  readProjectionCellStages,
  resolveAnalyticsDbPath,
  syncAnalyticsProjection,
} from "./analytics-db.js";
import {
  type ExplorerIndexSnapshot,
  type IndexedAuditRef,
  type IndexedCellInternal,
} from "./index-store.js";
import { readCellStageBreakdown } from "./sqlite-stages.js";
import {
  type AlignedCriterionCellScore,
  type AlignedCriterionRow,
  type AlignedRiskCellState,
  type AlignedRiskDispute,
  type AlignedRiskRow,
  type AnalyticsResponse,
  type ArtifactEntry,
  type ArtifactKind,
  type ArtifactReadResult,
  type CatalogQueryFilter,
  type CatalogResponse,
  type ComparisonResponse,
  type DeepCellComparison,
  ExplorerError,
  type ExplorerServiceOptions,
  type IndexSyncResult,
  type LiveCellDetailResponse,
  type LiveCellDetailSummary,
  type LiveEvalItem,
  type LiveSnapshotResponse,
} from "./types.js";

const CANONICAL_STAGE_ORDER = ["specify", "plan", "plan-review", "code", "code-review", "checks"];
const MAX_ARTIFACTS_LIST = 200;

function defaultPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function classifyArtifact(relPath: string): { kind: ArtifactKind; label: string } {
  const base = path.posix.basename(relPath).toLowerCase();
  if (relPath === "diff.patch" || base.endsWith(".patch") || base.endsWith(".diff")) {
    return { kind: "diff", label: "diff.patch" };
  }
  if (base === "spec.md" || base === "clarifications.md" || relPath.includes("/shared/specify/")) {
    return { kind: "spec", label: base };
  }
  if (base === "plan.json" || base === "plan.md" || relPath.includes("/shared/plan/")) {
    return { kind: "plan", label: base };
  }
  if (base.includes("review") || relPath.includes("-review/")) {
    return { kind: "review", label: relPath.split("/").slice(-2).join("/") };
  }
  if (relPath.includes("/stages/") && base === "output.json") {
    const parts = relPath.split("/");
    const stagePart = parts[parts.length - 2] ?? "stage";
    return { kind: "stage", label: `${stagePart}/output.json` };
  }
  return { kind: "other", label: relPath.split("/").slice(-2).join("/") };
}

function listCellArtifacts(cellDir: string): ArtifactEntry[] {
  const results: ArtifactEntry[] = [];
  const pushFile = (absPath: string): void => {
    if (results.length >= MAX_ARTIFACTS_LIST) return;
    const relPath = path.relative(cellDir, absPath).split(path.sep).join("/");
    const ext = path.posix.extname(relPath).toLowerCase();
    if (!ALLOWED_ARTIFACT_EXTS.has(ext)) return;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(absPath);
      if (!stat.isFile() || stat.isSymbolicLink()) return;
    } catch {
      return;
    }
    const { kind, label } = classifyArtifact(relPath);
    results.push({ relPath, kind, label, sizeBytes: stat.size });
  };

  pushFile(path.join(cellDir, "diff.patch"));
  pushFile(path.join(cellDir, "risk-audit.json"));

  const runsDir = path.join(cellDir, "flow-home", "runs");
  const flowHomeDir = path.join(cellDir, "flow-home");
  if (isContainedRealDir(cellDir, flowHomeDir) && isContainedRealDir(cellDir, runsDir)) {
    const walk = (dir: string, depth: number): void => {
      if (depth > 5 || results.length >= MAX_ARTIFACTS_LIST) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (results.length >= MAX_ARTIFACTS_LIST) break;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          const rel = path.relative(runsDir, full).split(path.sep).join("/");
          // Keep shared artifacts, run manifest/state, stage output/prepare json, and context packs
          const parts = rel.split("/");
          const isShared = parts[1] === "shared";
          const isTopMeta = parts.length === 2 && (entry.name === "manifest.json" || entry.name === "state.json");
          const isStageSummary =
            parts[1] === "stages" &&
            (parts.length === 4 || entry.name === "review.json" || entry.name === "review-summary.json");
          if (isShared || isTopMeta || isStageSummary) {
            pushFile(full);
          }
        }
      }
    };
    walk(runsDir, 0);
  }

  const order: Record<ArtifactKind, number> = { spec: 0, plan: 1, review: 2, diff: 3, stage: 4, other: 5 };
  return results.sort((a, b) => order[a.kind] - order[b.kind] || a.relPath.localeCompare(b.relPath));
}

function judgeLabelFromReport(report: MatrixEvalReport): string {
  const base = `${report.judgeHarness}${report.judgeModel ? `:${report.judgeModel}` : ""}`;
  return report.judgeEffort ? `${base}@${report.judgeEffort}` : base;
}

function selectBestAuditRef(
  refs: IndexedAuditRef[],
  judgingScheme: string,
  hash: string | null,
  version: string | null,
): IndexedAuditRef | null {
  if (judgingScheme === "direct" || refs.length === 0) return null;
  if (hash) {
    const exact = refs
      .filter((r) => r.catalogHash && r.catalogHash.startsWith(hash))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (exact[0]) return exact[0];
  }
  const targetVer = version || (judgingScheme.startsWith("risk-audit:") ? judgingScheme.slice("risk-audit:".length) : null);
  if (targetVer) {
    const exact = refs
      .filter((r) => r.catalogVersion === targetVer)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (exact[0]) return exact[0];
  }
  if (judgingScheme === "unjudged") {
    return [...refs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  }
  return null;
}

function collectEmbeddedReports(evalDir: string): MatrixEvalReport[] {
  const out: MatrixEvalReport[] = [];
  const primary = readJsonSafe<MatrixEvalReport>(path.join(evalDir, "report.json"));
  if (primary?.evalId && Array.isArray(primary.cells)) {
    out.push(primary);
  }
  const reportsRoot = path.join(evalDir, "reports");
  if (fs.existsSync(reportsRoot)) {
    try {
      for (const entry of fs.readdirSync(reportsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rep = readJsonSafe<MatrixEvalReport>(path.join(reportsRoot, entry.name, "report.json"));
        if (rep?.evalId && Array.isArray(rep.cells)) {
          out.push(rep);
        }
      }
    } catch {
      // ignore
    }
  }
  return out;
}

function alignStages(cells: DeepCellComparison[]): string[] {
  const present = new Set<string>();
  for (const c of cells) {
    for (const s of c.stages) present.add(s.stageId);
    for (const s of Object.keys(c.stageJudgments)) present.add(s);
  }
  const ordered: string[] = [];
  for (const stage of CANONICAL_STAGE_ORDER) {
    if (present.has(stage)) {
      ordered.push(stage);
      present.delete(stage);
    }
  }
  for (const extra of Array.from(present).sort()) {
    ordered.push(extra);
  }
  return ordered;
}

function buildAlignedCriteria(
  cells: DeepCellComparison[],
  alignedStages: string[],
  assessment: AssessmentSpec | null,
): AlignedCriterionRow[] {
  const rows: AlignedCriterionRow[] = [];
  const seenKey = new Set<string>();

  const pushCriterion = (
    stage: string,
    axis: "outcome" | "flow",
    id: string,
    weight: number,
    essential: boolean,
    description?: string,
  ): void => {
    const rk = `${stage}::${axis}::${id}`;
    if (seenKey.has(rk)) return;
    seenKey.add(rk);

    const scoresByCell: Record<string, AlignedCriterionCellScore> = {};
    for (const cell of cells) {
      const byJudge: Record<string, CriterionScore> = {};
      const stageMap = cell.stageJudgments[stage] ?? {};
      const vals: number[] = [];
      let anyFailed = false;
      for (const [judgeKey, sj] of Object.entries(stageMap)) {
        const list = axis === "outcome" ? sj.outcomeScores : sj.flowScores;
        const found = list.find((s) => s.id === id);
        if (!found) continue;
        byJudge[judgeKey] = found;
        if (Number.isFinite(found.score)) vals.push(found.score);
        if (!found.passedEssential) anyFailed = true;
      }
      scoresByCell[cell.summary.key] = {
        mean: vals.length > 0 ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
        min: vals.length > 0 ? round1(Math.min(...vals)) : null,
        max: vals.length > 0 ? round1(Math.max(...vals)) : null,
        essentialPassed: vals.length > 0 ? !anyFailed : null,
        byJudge,
      };
    }

    rows.push({
      stage,
      axis,
      id,
      weight,
      essential,
      ...(description ? { description } : {}),
      scoresByCell,
    });
  };

  for (const stage of alignedStages) {
    const spec = assessment?.scopes[stage];
    if (spec) {
      for (const c of spec.outcome) pushCriterion(stage, "outcome", c.id, c.weight, c.essential, c.description);
      for (const c of spec.flow) pushCriterion(stage, "flow", c.id, c.weight, c.essential, c.description);
    }
    // Include any criterion IDs present in reports that were not in current assessment.yaml
    for (const cell of cells) {
      const stageMap = cell.stageJudgments[stage] ?? {};
      for (const sj of Object.values(stageMap)) {
        for (const s of sj.outcomeScores) pushCriterion(stage, "outcome", s.id, s.weight, s.essential);
        for (const s of sj.flowScores) pushCriterion(stage, "flow", s.id, s.weight, s.essential);
      }
    }
  }

  return rows;
}

function buildAlignedRisks(
  cells: DeepCellComparison[],
  catalog: RiskCatalog | null,
): { alignedRisks: AlignedRiskRow[]; riskDomains: Array<{ id: string; title: string; count: number }> } {
  const domainTitles = new Map<string, string>();
  const metaMap = new Map<
    string,
    {
      id: string;
      domain: string;
      catalogSeverity: RiskCatalogSeverity;
      stages: string[];
      title: string;
      bodyPreview: string;
    }
  >();

  if (catalog) {
    for (const d of catalog.domains) {
      domainTitles.set(d.id, d.title);
      for (const e of d.entries) {
        metaMap.set(e.id, {
          id: e.id,
          domain: e.domain,
          catalogSeverity: e.severity,
          stages: e.stages,
          title: e.title,
          bodyPreview: e.body.slice(0, 600),
        });
      }
    }
  }

  for (const cell of cells) {
    const audit = cell.riskAudit;
    if (!audit) continue;
    for (const dom of audit.domains) {
      if (!domainTitles.has(dom.domain)) {
        domainTitles.set(dom.domain, dom.title || dom.domain);
      }
      for (const f of dom.findings) {
        if (!metaMap.has(f.id)) {
          metaMap.set(f.id, {
            id: f.id,
            domain: f.domain || dom.domain,
            catalogSeverity: f.severity,
            stages: f.stagesAffected ?? [],
            title: f.summary ? f.summary.slice(0, 120) : f.id,
            bodyPreview: "",
          });
        }
      }
    }
  }

  const alignedRisks: AlignedRiskRow[] = [];
  const domainCounts = new Map<string, number>();

  for (const meta of metaMap.values()) {
    const byCell: Record<string, AlignedRiskCellState> = {};
    const signatures = new Set<string>();
    let anyTriggered = false;

    for (const cell of cells) {
      let finding: DomainAuditFinding | null = null;
      if (cell.riskAudit) {
        for (const dom of cell.riskAudit.domains) {
          const f = dom.findings.find((item) => item.id === meta.id);
          if (f) {
            finding = f;
            break;
          }
        }
      }
      const effectiveSeverity =
        finding && finding.status === "triggered"
          ? getEffectiveFindingSeverity(finding)
          : null;
      if (finding?.status === "triggered") anyTriggered = true;

      const disputes: AlignedRiskDispute[] = [];
      for (const [stage, judgeMap] of Object.entries(cell.stageJudgments)) {
        for (const [judge, sj] of Object.entries(judgeMap)) {
          for (const d of sj.auditDisputes ?? []) {
            if (d.id === meta.id) {
              disputes.push({ judge, stage, reason: d.reason, evidence: d.evidence });
            }
          }
        }
      }

      const sig = finding ? `${finding.status}:${effectiveSeverity ?? ""}` : "missing";
      signatures.add(sig);
      byCell[cell.summary.key] = { finding, effectiveSeverity, disputes };
    }

    const domainTitle = domainTitles.get(meta.domain) ?? meta.domain;
    domainCounts.set(meta.domain, (domainCounts.get(meta.domain) ?? 0) + 1);
    alignedRisks.push({
      id: meta.id,
      domain: meta.domain,
      domainTitle,
      catalogSeverity: meta.catalogSeverity,
      stages: meta.stages,
      title: meta.title,
      bodyPreview: meta.bodyPreview,
      hasDiff: cells.length > 1 && signatures.size > 1,
      anyTriggered,
      byCell,
    });
  }

  const sevRank: Record<RiskCatalogSeverity, number> = { critical: 3, material: 2, strong: 1 };
  alignedRisks.sort((a, b) => {
    const domCmp = a.domain.localeCompare(b.domain);
    if (domCmp !== 0) return domCmp;
    const sevDiff = sevRank[b.catalogSeverity] - sevRank[a.catalogSeverity];
    if (sevDiff !== 0) return sevDiff;
    return a.id.localeCompare(b.id);
  });

  const riskDomains = Array.from(domainCounts.entries())
    .map(([id, count]) => ({ id, title: domainTitles.get(id) ?? id, count }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return { alignedRisks, riskDomains };
}

function isContainedRealDir(baseDir: string, candidateDir: string): boolean {
  const rel = path.relative(baseDir, candidateDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  try {
    if (!fs.existsSync(candidateDir)) return false;
    const lstat = fs.lstatSync(candidateDir);
    if (!lstat.isDirectory() || lstat.isSymbolicLink()) return false;
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(candidateDir);
    const realRel = path.relative(realBase, realTarget);
    return realRel !== "" && !realRel.startsWith("..") && !path.isAbsolute(realRel);
  } catch {
    return false;
  }
}

function isContainedRealFile(baseDir: string, candidateFile: string): boolean {
  const rel = path.relative(baseDir, candidateFile);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  try {
    const lstat = fs.lstatSync(candidateFile);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return false;
    const realBase = fs.realpathSync(baseDir);
    const realFile = fs.realpathSync(candidateFile);
    const realRel = path.relative(realBase, realFile);
    return realRel !== "" && !realRel.startsWith("..") && !path.isAbsolute(realRel);
  } catch {
    return false;
  }
}

function assertSafeSingleSegment(raw: string, fieldName: string): void {
  if (
    !raw ||
    raw === "." ||
    raw === ".." ||
    raw.includes("/") ||
    raw.includes("\\") ||
    raw.includes("\0") ||
    path.isAbsolute(raw)
  ) {
    throw new ExplorerError(`Invalid ${fieldName}: "${raw}"`, 400);
  }
}

function resolveContainedLiveDir(evalDirOrId: string, resultsDir: string, slotsFile?: string): string {
  const raw = evalDirOrId.trim();
  if (!raw || raw.includes("\0")) {
    throw new ExplorerError("Live eval identifier is required", 400);
  }

  // 1. Exact match against active host-slot holders
  const hostSlots = inspectHostSlots(slotsFile);
  const resolvedCandidate = path.resolve(raw);
  const resultsBase = path.resolve(resultsDir);
  for (const holder of hostSlots.holders) {
    const holderDir = path.resolve(holder.evalDir);
    const holderRel = path.relative(resultsBase, holderDir);
    const holderInResults = holderRel !== "" && !holderRel.startsWith("..") && !path.isAbsolute(holderRel);
    const matches =
      holderDir === resolvedCandidate ||
      holder.evalId === raw ||
      (holderInResults && path.basename(holderDir) === raw);
    if (matches) {
      try {
        const st = fs.lstatSync(holderDir);
        if (st.isDirectory() && !st.isSymbolicLink()) return holderDir;
      } catch {
        // continue checking
      }
    }
  }

  // 2. Direct non-symlink child directory inside resultsDir containing job.json or eval-state.json
  const hasPathSep = raw.includes("/") || raw.includes("\\") || path.isAbsolute(raw);
  if (hasPathSep) {
    let candidatePath = resolvedCandidate;
    if (!path.isAbsolute(raw)) {
      const normalizedParts = raw.replace(/\\/g, "/").split("/").filter(Boolean);
      const resultsName = path.basename(resultsBase);
      if (normalizedParts.length === 2 && normalizedParts[0] === resultsName) {
        candidatePath = path.resolve(path.dirname(resultsBase), normalizedParts[0]!, normalizedParts[1]!);
      }
    }
    const rel = path.relative(resultsBase, candidatePath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.includes(path.sep)) {
      throw new ExplorerError("Live eval directory escapes results root", 403);
    }
    if (!fs.existsSync(candidatePath)) {
      throw new ExplorerError(`Live eval directory not found: ${raw}`, 404);
    }
    const st = fs.lstatSync(candidatePath);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new ExplorerError("Live eval directory must be a non-symlink directory", 403);
    }
    if (
      !fs.existsSync(path.join(candidatePath, "job.json")) &&
      !fs.existsSync(path.join(candidatePath, "eval-state.json"))
    ) {
      throw new ExplorerError(`Directory does not contain job.json or eval-state.json: ${raw}`, 404);
    }
    return candidatePath;
  }

  assertSafeSingleSegment(raw, "evalDir");
  const direct = path.join(resultsDir, raw);
  if (fs.existsSync(direct)) {
    const st = fs.lstatSync(direct);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      if (
        fs.existsSync(path.join(direct, "job.json")) ||
        fs.existsSync(path.join(direct, "eval-state.json"))
      ) {
        return direct;
      }
    }
  }

  // 3. Match by evalId inside direct child dirs of resultsDir
  if (fs.existsSync(resultsDir)) {
    for (const entry of fs.readdirSync(resultsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "archives") continue;
      const full = path.join(resultsDir, entry.name);
      try {
        if (fs.lstatSync(full).isSymbolicLink()) continue;
      } catch {
        continue;
      }
      const evState = readJsonSafe<{ evalId?: string }>(path.join(full, "eval-state.json"));
      if (evState?.evalId === raw) return path.resolve(full);
    }
  }

  throw new ExplorerError(`Live eval not found: ${raw}`, 404);
}

export interface EvalExplorerService {
  readonly resultsDir: string;
  readonly casesDir: string;
  readonly cacheDir: string;
  readonly dbPath: string;
  syncIndex(opts?: { rebuild?: boolean }): IndexSyncResult;
  getCatalog(opts?: { rescan?: boolean; rebuild?: boolean } & CatalogQueryFilter): CatalogResponse;
  getAnalytics(filter?: { tier?: string; caseId?: string; judgingScheme?: string; rebuild?: boolean }): AnalyticsResponse;
  getLiveSnapshot(): LiveSnapshotResponse;
  getLiveEvalDetail(evalDirOrId: string, cellId?: string): LiveCellDetailResponse;
  readLiveArtifact(evalDirOrId: string, relPath: string, cellId?: string, maxBytes?: number): ArtifactReadResult;
  compareCells(cellKeys: string[]): Promise<ComparisonResponse>;
  readCellArtifact(cellKey: string, relPath: string, maxBytes?: number): Promise<ArtifactReadResult>;
}

export function createEvalExplorerService(opts?: ExplorerServiceOptions): EvalExplorerService {
  const pkgRoot = defaultPackageRoot();
  const resultsDir = path.resolve(opts?.resultsDir ?? process.env.DD_EVAL_RESULTS_DIR ?? path.join(pkgRoot, "results"));
  const casesDir = path.resolve(opts?.casesDir ?? process.env.DD_EVAL_CASES_DIR ?? path.join(pkgRoot, "cases"));
  const cacheDir = path.resolve(opts?.cacheDir ?? defaultUiCacheDir());
  const dbPath = resolveAnalyticsDbPath({ dbPath: opts?.dbPath, resultsDir, cacheDir: opts?.cacheDir });
  const slotsFile = opts?.slotsFile;

  let cachedIndex: ExplorerIndexSnapshot | null = null;
  let lastBuildMs = 0;

  const ensureSynced = (optsSync?: { rescan?: boolean; rebuild?: boolean }): void => {
    const now = Date.now();
    if (!optsSync?.rebuild && !optsSync?.rescan && cachedIndex && now - lastBuildMs < 5_000) {
      return;
    }
    syncAnalyticsProjection({ resultsDir, dbPath, rebuild: optsSync?.rebuild });
    cachedIndex = readProjectionCatalog(dbPath);
    lastBuildMs = now;
  };

  const ensureIndex = (optsSync?: { rescan?: boolean; rebuild?: boolean }, filter?: CatalogQueryFilter): ExplorerIndexSnapshot => {
    ensureSynced(optsSync);
    if (filter?.riskId?.trim() || filter?.failedCriterionId?.trim()) {
      return readProjectionCatalog(dbPath, filter);
    }
    return cachedIndex!;
  };

  const resolveEvalRootDir = async (entry: IndexedCellInternal): Promise<string | null> => {
    if (entry.archivePath && fs.existsSync(entry.archivePath)) {
      return ensureUnpackedArchive(entry.archivePath, cacheDir);
    }
    if (entry.evalDirPath && fs.existsSync(entry.evalDirPath)) {
      return entry.evalDirPath;
    }
    return null;
  };

  const resolveCellDir = async (entry: IndexedCellInternal): Promise<string | null> => {
    const evalRoot = await resolveEvalRootDir(entry);
    if (!evalRoot) return null;
    const candidate = path.join(evalRoot, "cells", entry.summary.cellId);
    return fs.existsSync(candidate) ? candidate : null;
  };

  const loadCellDeep = async (entry: IndexedCellInternal): Promise<DeepCellComparison> => {
    const warnings: string[] = [];
    const evalRoot = await resolveEvalRootDir(entry);
    const cellDir = evalRoot ? path.join(evalRoot, "cells", entry.summary.cellId) : null;
    const hasCellDir = Boolean(cellDir && fs.existsSync(cellDir));

    let stages: DeepCellComparison["stages"] = [];
    try {
      stages = readProjectionCellStages(dbPath, entry.summary.key);
    } catch {
      stages = [];
    }
    let checks: CheckResult[] = [];
    let artifacts: ArtifactEntry[] = [];
    let embeddedRiskAudit: CellRiskAuditReport | null = null;
    const stageJudgments: Record<string, Record<string, StageJudgment>> = {};

    const recordJudgmentMap = (judgeKey: string, map: Record<string, StageJudgment>): void => {
      for (const [stage, sj] of Object.entries(map)) {
        const bucket = stageJudgments[stage] ?? {};
        bucket[judgeKey] = sj;
        stageJudgments[stage] = bucket;
      }
    };

    if (evalRoot) {
      const evalState = readJsonSafe<{ artifacts?: CellEvalArtifact[] }>(path.join(evalRoot, "eval-state.json"));
      const stateArt = evalState?.artifacts?.find((a) => a.cell?.id === entry.summary.cellId);
      if (stateArt && Array.isArray(stateArt.checks)) {
        checks = stateArt.checks;
      }

      const embeddedReports = collectEmbeddedReports(evalRoot);
      const cellScheme = entry.summary.judgingScheme;
      for (const rep of embeddedReports) {
        const cell = rep.cells.find((c) => c.cell?.id === entry.summary.cellId);
        if (!cell) continue;
        if (checks.length === 0 && Array.isArray(cell.checks)) checks = cell.checks;
        const repScheme = cell.riskAudit
          ? deriveCellJudgingScheme(cell.riskAudit)
          : (typeof rep.judgingScheme === "string" && rep.judgingScheme.trim() ? rep.judgingScheme.trim() : "direct");
        if (cellScheme !== "unjudged" && repScheme !== cellScheme) continue;
        if (!embeddedRiskAudit && cellScheme !== "direct" && cell.riskAudit) embeddedRiskAudit = cell.riskAudit;
        const jKey = judgeLabelFromReport(rep);
        if (cell.judgments) recordJudgmentMap(jKey, cell.judgments);
      }
    }

    let accountTelemetry: DeepCellComparison["accountTelemetry"] = null;
    if (hasCellDir && cellDir) {
      const dbPath = path.join(cellDir, "flow-home", "coordinator.sqlite");
      if (fs.existsSync(dbPath)) {
        try {
          const parsed = readCellStageBreakdown(dbPath);
          if (stages.length === 0) stages = parsed.stages;
          accountTelemetry = parsed.accountTelemetry;
        } catch (err) {
          warnings.push(
            `Failed reading coordinator.sqlite for ${entry.summary.cellId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (!embeddedRiskAudit && entry.summary.judgingScheme !== "direct") {
        const candidateAudit = readJsonSafe<CellRiskAuditReport>(path.join(cellDir, "risk-audit.json"));
        if (candidateAudit) {
          const schemeVer = entry.summary.judgingScheme.startsWith("risk-audit:")
            ? entry.summary.judgingScheme.slice("risk-audit:".length)
            : null;
          if (!schemeVer || candidateAudit.catalogVersion === schemeVer) {
            embeddedRiskAudit = candidateAudit;
          }
        }
      }
      artifacts = listCellArtifacts(cellDir);
    } else if (entry.summary.hasArchive || entry.summary.hasLocalDir) {
      warnings.push(`Cell directory not found for ${entry.summary.cellId} inside eval root`);
    }

    // Merge standalone indexed reports (for --no-judge archives or newer rejudge runs)
    const sortedReportRefs = [...entry.reportRefs].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const ref of sortedReportRefs) {
      if (entry.summary.judgingScheme !== "unjudged" && ref.judgingScheme !== entry.summary.judgingScheme) continue;
      const rep = readJsonSafe<MatrixEvalReport>(ref.filePath);
      if (!rep) continue;
      const cell = rep.cells.find((c) => c.cell?.id === entry.summary.cellId);
      if (!cell) continue;
      if (checks.length === 0 && Array.isArray(cell.checks)) checks = cell.checks;
      if (!embeddedRiskAudit && entry.summary.judgingScheme !== "direct" && cell.riskAudit) {
        embeddedRiskAudit = cell.riskAudit;
      }
      if (cell.judgments) recordJudgmentMap(judgeLabelFromReport(rep), cell.judgments);
    }

    // Resolve best risk audit strictly within matching judgingScheme
    const bestAuditRef = selectBestAuditRef(
      entry.riskAuditPaths,
      entry.summary.judgingScheme,
      entry.summary.riskCatalogHash,
      entry.summary.riskCatalogVersion,
    );
    let riskAudit: CellRiskAuditReport | null = embeddedRiskAudit;
    if (bestAuditRef) {
      const standalone = readJsonSafe<CellRiskAuditReport>(bestAuditRef.filePath);
      const embeddedMatchesHash =
        Boolean(entry.summary.riskCatalogHash && embeddedRiskAudit?.catalogHash?.startsWith(entry.summary.riskCatalogHash));
      const standaloneMatchesHash =
        Boolean(entry.summary.riskCatalogHash && standalone?.catalogHash?.startsWith(entry.summary.riskCatalogHash));
      if (standalone && (!riskAudit || (standaloneMatchesHash && !embeddedMatchesHash))) {
        riskAudit = standalone;
      }
    }

    return {
      summary: {
        ...entry.summary,
        hasRiskAudit: Boolean(riskAudit),
        riskSummary: riskAudit?.summary ?? entry.summary.riskSummary,
      },
      ...(accountTelemetry ? { accountTelemetry } : {}),
      stages,
      stageJudgments,
      riskAudit,
      checks,
      artifacts,
      warnings,
    };
  };

  return {
    resultsDir,
    casesDir,
    cacheDir,
    dbPath,

    syncIndex(syncOpts) {
      const res = syncAnalyticsProjection({ resultsDir, dbPath, rebuild: syncOpts?.rebuild });
      cachedIndex = readProjectionCatalog(dbPath);
      lastBuildMs = Date.now();
      return res;
    },

    getCatalog(catOpts) {
      return ensureIndex(
        { rescan: catOpts?.rescan === true, rebuild: catOpts?.rebuild === true },
        {
          riskId: catOpts?.riskId,
          riskStatus: catOpts?.riskStatus,
          failedCriterionId: catOpts?.failedCriterionId,
        },
      ).response;
    },

    getAnalytics(filter) {
      ensureSynced({ rebuild: filter?.rebuild === true });
      return queryAnalyticsOverview(dbPath, {
        tier: filter?.tier,
        caseId: filter?.caseId,
        judgingScheme: filter?.judgingScheme,
      });
    },

    getLiveSnapshot() {
      const nowMs = Date.now();
      const hostSlots = inspectHostSlots(slotsFile);
      const warnings: string[] = [];
      const activeByDir = new Map<string, { evalId: string; pids: Set<number> }>();

      for (const holder of hostSlots.holders) {
        const dir = path.resolve(holder.evalDir);
        const cur = activeByDir.get(dir) ?? { evalId: holder.evalId, pids: new Set<number>() };
        cur.pids.add(holder.pid);
        activeByDir.set(dir, cur);
      }

      // Also discover active detached run/resume/audit/rejudge jobs via job.json
      if (fs.existsSync(resultsDir)) {
        try {
          for (const entry of fs.readdirSync(resultsDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name === "archives") continue;
            const full = path.join(resultsDir, entry.name);
            try {
              if (fs.lstatSync(full).isSymbolicLink()) continue;
            } catch {
              continue;
            }
            const job = readJobRecord(full);
            if (!job || job.status !== "running") continue;
            if (job.pid !== process.pid && !isPidAlive(job.pid)) continue;
            const resolved = path.resolve(full);
            const cur = activeByDir.get(resolved) ?? { evalId: path.basename(resolved), pids: new Set<number>() };
            cur.pids.add(job.pid);
            activeByDir.set(resolved, cur);
          }
        } catch (err) {
          warnings.push(`Unable to scan live jobs in ${resultsDir}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const activeEvals: LiveEvalItem[] = [];
      for (const [evalDir, info] of activeByDir.entries()) {
        try {
          const status = inspectEvalStatus(evalDir, { slotsFile });
          const startedAt = status.job?.startedAt ?? null;
          const startedMs = startedAt ? Date.parse(startedAt) : NaN;
          const elapsedSec = Number.isFinite(startedMs) ? Math.max(0, (nowMs - startedMs) / 1000) : null;
          activeEvals.push({
            evalId: status.evalId ?? info.evalId,
            evalDir,
            pids: Array.from(info.pids).sort((a, b) => a - b),
            command: status.job?.command ?? null,
            startedAt,
            elapsedSec,
            status,
          });
        } catch (err) {
          warnings.push(
            `Unable to inspect live eval ${evalDir}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      activeEvals.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? "") || a.evalDir.localeCompare(b.evalDir));

      return {
        updatedAt: new Date(nowMs).toISOString(),
        hostSlots,
        accounts: loadPublicAccountsReadOnly(),
        activeEvals,
        warnings,
      };
    },

    getLiveEvalDetail(evalDirOrId, cellId) {
      const target = resolveContainedLiveDir(evalDirOrId, resultsDir, slotsFile);
      const nowMs = Date.now();
      const status = inspectEvalStatus(target, { slotsFile });
      const warnings: string[] = [];
      const evalState = readJsonSafe<{
        evalId?: string;
        caseId?: string;
        caseTier?: string | null;
        createdAt?: string;
        artifacts?: CellEvalArtifact[];
      }>(path.join(target, "eval-state.json"));

      const command = status.job?.command ?? null;
      const startedAt = status.job?.startedAt ?? evalState?.createdAt ?? null;
      const startedMs = startedAt ? Date.parse(startedAt) : NaN;
      const elapsedSec = Number.isFinite(startedMs) ? Math.max(0, (nowMs - startedMs) / 1000) : null;
      const pidSet = new Set<number>();
      if (status.job && status.job.status === "running" && isPidAlive(status.job.pid)) {
        pidSet.add(status.job.pid);
      }
      let matchingHolderEvalId: string | null = null;
      for (const h of status.hostSlots.holders) {
        if (path.resolve(h.evalDir) === target) {
          pidSet.add(h.pid);
          if (!matchingHolderEvalId && h.evalId) matchingHolderEvalId = h.evalId;
        }
      }

      const trimmedCellId = cellId?.trim() || "";
      if (trimmedCellId) {
        assertSafeSingleSegment(trimmedCellId, "cellId");
      }
      const selectedCellMeta = trimmedCellId
        ? status.cells.find((c) => c.cellId === trimmedCellId) ?? null
        : command === "audit" || command === "rejudge"
          ? null
          : status.cells[0] ?? null;

      if (trimmedCellId && !selectedCellMeta) {
        throw new ExplorerError(`Unknown live cell "${trimmedCellId}" in ${target}`, 404);
      }
      const selectedCellId = selectedCellMeta?.cellId ?? null;

      let stages: LiveCellDetailResponse["stages"] = [];
      let activeWorks: LiveCellDetailResponse["activeWorks"] = [];
      let checks: CheckResult[] = [];
      const artifacts: ArtifactEntry[] = [];
      let cellSummary: LiveCellDetailSummary | null = null;

      const safeLogPath = resolveContainedLogPath(target, status.job?.logPath);
      if (status.job?.logPath && !safeLogPath) {
        warnings.push("Eval log path escapes eval directory and was omitted.");
      }
      if (safeLogPath && fs.existsSync(safeLogPath)) {
        try {
          const st = fs.lstatSync(safeLogPath);
          if (st.isFile() && !st.isSymbolicLink()) {
            artifacts.push({ relPath: "__eval__/eval.log", kind: "other", label: "eval.log", sizeBytes: st.size });
          }
        } catch {
          // ignore
        }
      }

      let liveAccountTelemetry: LiveCellDetailSummary["accountTelemetry"] = null;
      if (selectedCellMeta && selectedCellId) {
        assertSafeSingleSegment(selectedCellId, "cellId");
        const cellDir = path.join(target, "cells", selectedCellId);
        const cellDirSafe = isContainedRealDir(target, cellDir);

        if (cellDirSafe) {
          const flowHomeDir = path.join(cellDir, "flow-home");
          const dbPath = path.join(flowHomeDir, "coordinator.sqlite");
          if (isContainedRealDir(cellDir, flowHomeDir) && isContainedRealFile(cellDir, dbPath)) {
            try {
              const isCellRunning =
                status.evalStatus === "running" &&
                (selectedCellMeta.runStatus === "running" || selectedCellMeta.runStatus === "waiting_quota");
              const parsed = readCellStageBreakdown(dbPath, isCellRunning ? { liveNowMs: nowMs } : undefined);
              stages = parsed.stages;
              liveAccountTelemetry = parsed.accountTelemetry;
              activeWorks = stages
                .flatMap((s) => s.works)
                .filter((w) => w.status === "running" || w.status === "waiting_children" || w.status === "waiting_quota")
                .sort((a, b) => a.seq - b.seq);
            } catch (err) {
              warnings.push(
                `Failed reading coordinator.sqlite for ${selectedCellId}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
          artifacts.push(...listCellArtifacts(cellDir));
        }

        const stateArt = evalState?.artifacts?.find((a) => a.cell?.id === selectedCellId);
        if (stateArt && Array.isArray(stateArt.checks)) {
          checks = stateArt.checks;
        }

        let tokensTotal: number | null = null;
        let tokensInput: number | null = null;
        let tokensCached: number | null = null;
        let tokensUncached: number | null = null;
        let tokensOutput: number | null = null;
        let repairRounds = 0;
        let stageDurMs = 0;
        for (const st of stages) {
          stageDurMs += st.durationMs;
          repairRounds += st.repairRounds;
          if (st.tokensTotal !== null) tokensTotal = (tokensTotal ?? 0) + st.tokensTotal;
          if (st.tokensInput !== null) tokensInput = (tokensInput ?? 0) + st.tokensInput;
          if (st.tokensCached !== null) tokensCached = (tokensCached ?? 0) + st.tokensCached;
          if (st.tokensUncached !== null) tokensUncached = (tokensUncached ?? 0) + st.tokensUncached;
          if (st.tokensOutput !== null) tokensOutput = (tokensOutput ?? 0) + st.tokensOutput;
        }
        const cacheHitPct =
          tokensInput !== null && tokensInput > 0 && tokensCached !== null
            ? round1((tokensCached / tokensInput) * 100)
            : null;
        const durationSec = stageDurMs > 0 ? round1(stageDurMs / 1000) : null;

        cellSummary = {
          cellId: selectedCellMeta.cellId,
          label: selectedCellMeta.label,
          harness: selectedCellMeta.harness ?? null,
          model: selectedCellMeta.model ?? null,
          effort: selectedCellMeta.effort ?? null,
          modelRevision: selectedCellMeta.modelRevision ?? null,
          profileName: selectedCellMeta.profileName ?? null,
          flow: selectedCellMeta.flow ?? null,
          stage: selectedCellMeta.stage,
          runStatus: selectedCellMeta.runStatus,
          worksDone: selectedCellMeta.worksDone,
          worksRunning: selectedCellMeta.worksRunning,
          worksPending: selectedCellMeta.worksPending,
          worksFailed: selectedCellMeta.worksFailed,
          ...(selectedCellMeta.worksWaitingQuota ? { worksWaitingQuota: selectedCellMeta.worksWaitingQuota } : {}),
          ...(selectedCellMeta.quotaResumeAfter ? { quotaResumeAfter: selectedCellMeta.quotaResumeAfter } : {}),
          ...(liveAccountTelemetry ? { accountTelemetry: liveAccountTelemetry } : {}),
          repairRounds,
          checksPassed: selectedCellMeta.checksPassed,
          checksTotal: selectedCellMeta.checksTotal,
          durationSec,
          tokensTotal,
          tokensInput,
          tokensCached,
          tokensUncached,
          tokensOutput,
          cacheHitPct,
          ...(selectedCellMeta.error ? { error: selectedCellMeta.error } : {}),
        };
      }

      return {
        updatedAt: new Date(nowMs).toISOString(),
        evalId: status.evalId ?? evalState?.evalId ?? matchingHolderEvalId ?? null,
        evalDir: target,
        command,
        evalStatus: status.evalStatus,
        caseId: status.caseId ?? evalState?.caseId ?? null,
        tier: evalState?.caseTier ?? null,
        pids: Array.from(pidSet).sort((a, b) => a - b),
        startedAt,
        elapsedSec: elapsedSec !== null ? round1(elapsedSec) : null,
        expectedCells: status.expectedCells,
        completedCells: status.completedCells,
        cellId: selectedCellId,
        cell: cellSummary,
        allCells: status.cells,
        stages,
        activeWorks,
        checks,
        judging: status.judging,
        recentEvents: readRecentEvalEvents(target, 30),
        artifacts,
        logTail: safeLogPath ? readLogTail(safeLogPath, 80) : [],
        warnings,
      };
    },

    readLiveArtifact(evalDirOrId, relPath, cellId, maxBytes = 64 * 1024) {
      const target = resolveContainedLiveDir(evalDirOrId, resultsDir, slotsFile);
      if (relPath === "__eval__/eval.log") {
        const job = readJobRecord(target);
        const logPath = resolveContainedLogPath(target, job?.logPath);
        if (!logPath) {
          throw new ExplorerError("Eval log path escapes eval directory", 403);
        }
        const read = readContainedLogTail(logPath, maxBytes);
        return {
          cellKey: `live::${path.basename(target)}`,
          relPath: "__eval__/eval.log",
          sizeBytes: read.sizeBytes,
          truncated: read.truncated,
          content: read.content,
        };
      }
      const trimmedCellId = cellId?.trim() ?? "";
      if (!trimmedCellId) {
        throw new ExplorerError("cellId is required for cell artifacts", 400);
      }
      assertSafeSingleSegment(trimmedCellId, "cellId");
      const cellDir = path.join(target, "cells", trimmedCellId);
      if (!isContainedRealDir(target, cellDir)) {
        throw new ExplorerError(`Live cell artifacts unavailable for ${trimmedCellId}`, 404);
      }
      const read = readContainedTextFile(cellDir, relPath, maxBytes);
      return {
        cellKey: `live::${path.basename(target)}::${trimmedCellId}`,
        relPath: read.relPath,
        sizeBytes: read.sizeBytes,
        truncated: read.truncated,
        content: read.content,
      };
    },

    async compareCells(cellKeys: string[]) {
      const uniqueKeys = Array.from(new Set(cellKeys.map((k) => k.trim()).filter(Boolean)));
      if (uniqueKeys.length === 0) {
        throw new ExplorerError("Select at least 1 run to compare", 400);
      }
      if (uniqueKeys.length > 6) {
        throw new ExplorerError("Cannot compare more than 6 runs at once", 400);
      }

      const idx = ensureIndex();
      const entries: IndexedCellInternal[] = [];
      for (const key of uniqueKeys) {
        const found = idx.byKey.get(key);
        if (!found) {
          throw new ExplorerError(`Unknown run key: ${key}`, 404);
        }
        entries.push(found);
      }

      const cells = await Promise.all(entries.map((entry) => loadCellDeep(entry)));
      const warnings = cells.flatMap((c) => c.warnings);
      const caseIds = Array.from(new Set(cells.map((c) => c.summary.caseId).filter(Boolean)));
      const sameCase = caseIds.length === 1;

      let assessment: AssessmentSpec | null = null;
      let catalog: RiskCatalog | null = null;
      if (sameCase && caseIds[0]) {
        const caseDir = path.join(casesDir, caseIds[0]);
        const assessmentPath = path.join(caseDir, "assessment.yaml");
        if (fs.existsSync(assessmentPath)) {
          try {
            assessment = loadAssessmentFile(assessmentPath, caseIds[0]);
          } catch (err) {
            warnings.push(
              `Could not load assessment.yaml for ${caseIds[0]}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        try {
          catalog = loadRiskCatalog(caseDir, caseIds[0]);
        } catch (err) {
          warnings.push(
            `Could not load risk catalog for ${caseIds[0]}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const alignedStages = alignStages(cells);
      const alignedCriteria = buildAlignedCriteria(cells, alignedStages, assessment);
      const { alignedRisks, riskDomains } = buildAlignedRisks(cells, catalog);

      return {
        generatedAt: new Date().toISOString(),
        cellKeys: uniqueKeys,
        sameCase,
        caseIds,
        cells,
        alignedStages,
        alignedCriteria,
        alignedRisks,
        riskDomains,
        warnings,
      };
    },

    async readCellArtifact(cellKey: string, relPath: string, maxBytes = 256 * 1024) {
      const idx = ensureIndex();
      const entry = idx.byKey.get(cellKey);
      if (!entry) {
        throw new ExplorerError(`Unknown run key: ${cellKey}`, 404);
      }
      const cellDir = await resolveCellDir(entry);
      if (!cellDir) {
        throw new ExplorerError(`Artifacts directory unavailable for run ${cellKey}`, 404);
      }
      const read = readContainedTextFile(cellDir, relPath, maxBytes);
      return {
        cellKey,
        relPath: read.relPath,
        sizeBytes: read.sizeBytes,
        truncated: read.truncated,
        content: read.content,
      };
    },
  };
}
