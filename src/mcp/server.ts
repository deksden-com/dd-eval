import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { consoleMeta, readApp } from "@deksden/dd-mcp-apps";
import { type EvalUiServerHandle, startEvalUiServer } from "../explorer/http-server.js";
import { createEvalExplorerService, type EvalExplorerService } from "../explorer/service.js";
import type {
  AnalyticsResponse,
  CatalogCellSummary,
  ComparisonResponse,
  ExplorerServiceOptions,
  LiveCellDetailResponse,
  LiveSnapshotResponse,
} from "../explorer/types.js";

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const product = readApp(productRoot, "dd-eval");
export const DD_EVAL_APP_URI = product.console.resourceUri;
export const DD_EVAL_APP_MIME = "text/html;profile=mcp-app";
export const DD_EVAL_CLAUDE_DOMAIN = `${crypto
  .createHash("sha256")
  .update("dd-eval-mcp-server")
  .digest("hex")
  .slice(0, 32)}.claudemcpcontent.com`;

const DD_EVAL_VERSION = "3.0.0-alpha.1";
const MAX_CATALOG_ITEMS = 100;
const MAX_EVIDENCE_CHARS = 400;
const VALID_BROWSER_TABS = new Set(["overview", "stages", "risks", "artifacts", "analytics", "live"]);
const MAX_TOOL_RESULT_BYTES = 900_000;

function enforceToolPayloadCap(payload: Record<string, unknown>): Record<string, unknown> {
  const byteSize = (obj: unknown): number => Buffer.byteLength(JSON.stringify(obj), "utf8");
  let size = byteSize(payload);
  if (size <= MAX_TOOL_RESULT_BYTES) return payload;
  const trimmed = structuredClone(payload) as Record<string, unknown>;
  const refreshSize = () => {
    size = byteSize(trimmed);
  };

  const cat = trimmed.catalog as { cells?: unknown[] } | undefined;
  if (cat?.cells && Array.isArray(cat.cells)) {
    while (cat.cells.length > 5 && size > MAX_TOOL_RESULT_BYTES) {
      cat.cells.length = Math.max(5, Math.floor(cat.cells.length * 0.7));
      refreshSize();
    }
  }

  const cmp = trimmed.comparison as {
    riskDiffs?: unknown[];
    allRisks?: unknown[];
    cells?: Array<{
      stages?: Array<{ works?: unknown[] }>;
      checks?: Array<{ outputTail?: string }>;
      criticalDefects?: unknown[];
      stageSummaries?: unknown[];
      artifacts?: unknown[];
    }>;
  } | undefined;
  if (cmp?.cells && size > MAX_TOOL_RESULT_BYTES) {
    for (const c of cmp.cells) {
      for (const s of c.stages ?? []) {
        if (s.works && s.works.length > 10) s.works.length = 10;
      }
      for (const ch of c.checks ?? []) {
        if (ch.outputTail && ch.outputTail.length > 160) ch.outputTail = ch.outputTail.slice(0, 160);
      }
      if (c.criticalDefects && c.criticalDefects.length > 8) c.criticalDefects.length = 8;
      if (c.stageSummaries && c.stageSummaries.length > 8) c.stageSummaries.length = 8;
      if (c.artifacts && c.artifacts.length > 12) c.artifacts.length = 12;
    }
    refreshSize();
  }
  if (cmp?.allRisks && Array.isArray(cmp.allRisks)) {
    while (cmp.allRisks.length > 10 && size > MAX_TOOL_RESULT_BYTES) {
      cmp.allRisks.length = Math.max(10, Math.floor(cmp.allRisks.length * 0.7));
      refreshSize();
    }
  }
  if (cmp?.riskDiffs && Array.isArray(cmp.riskDiffs)) {
    while (cmp.riskDiffs.length > 5 && size > MAX_TOOL_RESULT_BYTES) {
      cmp.riskDiffs.length = Math.max(5, Math.floor(cmp.riskDiffs.length * 0.7));
      refreshSize();
    }
  }
  if (cmp?.cells && size > MAX_TOOL_RESULT_BYTES) {
    for (const c of cmp.cells) {
      for (const s of c.stages ?? []) {
        if (s.works) s.works.length = 0;
      }
      if (c.criticalDefects) c.criticalDefects.length = 0;
      if (c.stageSummaries) c.stageSummaries.length = 0;
      if (c.artifacts) c.artifacts.length = 0;
    }
    refreshSize();
  }

  const detail = trimmed.detail as {
    risks?: unknown[];
    criticalDefects?: unknown[];
    stageSummaries?: unknown[];
    stages?: Array<{ works?: unknown[] }>;
    artifacts?: unknown[];
  } | undefined;
  if (detail && size > MAX_TOOL_RESULT_BYTES) {
    for (const s of detail.stages ?? []) {
      if (s.works && s.works.length > 10) s.works.length = 10;
    }
    if (detail.stageSummaries && detail.stageSummaries.length > 10) detail.stageSummaries.length = 10;
    if (detail.artifacts && detail.artifacts.length > 15) detail.artifacts.length = 15;
    refreshSize();
    while (detail.risks && detail.risks.length > 10 && size > MAX_TOOL_RESULT_BYTES) {
      detail.risks.length = Math.max(10, Math.floor(detail.risks.length * 0.7));
      refreshSize();
    }
    while (detail.criticalDefects && detail.criticalDefects.length > 5 && size > MAX_TOOL_RESULT_BYTES) {
      detail.criticalDefects.length = Math.max(5, Math.floor(detail.criticalDefects.length * 0.7));
      refreshSize();
    }
  }

  const livePayload = trimmed.live as {
    activeEvals?: Array<{
      status?: {
        cells?: unknown[];
        recentEvents?: unknown[];
        logTail?: string[];
      };
    }>;
  } | undefined;
  if (livePayload && size > MAX_TOOL_RESULT_BYTES) {
    for (const ev of livePayload.activeEvals ?? []) {
      if (ev.status?.logTail && ev.status.logTail.length > 5) {
        ev.status.logTail = ev.status.logTail.slice(-5);
      }
      if (ev.status?.recentEvents && ev.status.recentEvents.length > 5) {
        ev.status.recentEvents = ev.status.recentEvents.slice(-5);
      }
      if (ev.status?.cells && ev.status.cells.length > 8) {
        ev.status.cells.length = 8;
      }
    }
    refreshSize();
    while (livePayload.activeEvals && livePayload.activeEvals.length > 1 && size > MAX_TOOL_RESULT_BYTES) {
      livePayload.activeEvals.length = Math.max(1, Math.floor(livePayload.activeEvals.length * 0.7));
      refreshSize();
    }
  }

  const liveDetail = trimmed.liveDetail as {
    stages?: Array<{ works?: unknown[] }>;
    activeWorks?: unknown[];
    checks?: Array<{ outputTail?: string }>;
    artifacts?: unknown[];
    recentEvents?: unknown[];
    logTail?: string[];
  } | undefined;
  if (liveDetail && size > MAX_TOOL_RESULT_BYTES) {
    for (const s of liveDetail.stages ?? []) {
      if (s.works && s.works.length > 10) s.works.length = 10;
    }
    for (const ch of liveDetail.checks ?? []) {
      if (ch.outputTail && ch.outputTail.length > 160) ch.outputTail = ch.outputTail.slice(0, 160);
    }
    if (liveDetail.activeWorks && liveDetail.activeWorks.length > 8) liveDetail.activeWorks.length = 8;
    if (liveDetail.artifacts && liveDetail.artifacts.length > 15) liveDetail.artifacts.length = 15;
    if (liveDetail.recentEvents && liveDetail.recentEvents.length > 10) liveDetail.recentEvents.length = 10;
    if (liveDetail.logTail && liveDetail.logTail.length > 30) {
      liveDetail.logTail = liveDetail.logTail.slice(-30);
    }
    refreshSize();
    if (size > MAX_TOOL_RESULT_BYTES) {
      for (const s of liveDetail.stages ?? []) {
        if (s.works) s.works = [];
      }
      if (liveDetail.artifacts) liveDetail.artifacts = [];
      if (liveDetail.logTail) liveDetail.logTail = liveDetail.logTail.slice(-10);
      if (liveDetail.recentEvents) liveDetail.recentEvents = liveDetail.recentEvents.slice(-5);
      refreshSize();
    }
    while (liveDetail.stages && liveDetail.stages.length > 5 && size > MAX_TOOL_RESULT_BYTES) {
      liveDetail.stages.length = Math.max(5, Math.floor(liveDetail.stages.length * 0.7));
      refreshSize();
    }
  }

  if (Array.isArray(trimmed.stageProfile)) {
    while (trimmed.stageProfile.length > 10 && size > MAX_TOOL_RESULT_BYTES) {
      trimmed.stageProfile.length = Math.max(10, Math.floor(trimmed.stageProfile.length * 0.7));
      refreshSize();
    }
  }
  if (Array.isArray(trimmed.riskHeatmap)) {
    while (trimmed.riskHeatmap.length > 10 && size > MAX_TOOL_RESULT_BYTES) {
      trimmed.riskHeatmap.length = Math.max(10, Math.floor(trimmed.riskHeatmap.length * 0.7));
      refreshSize();
    }
  }
  return trimmed;
}

export function resolveMcpAppHtmlPath(): string {
  const envOverride = process.env.DD_EVAL_MCP_APP_HTML?.trim();
  if (envOverride) return path.resolve(envOverride);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const builtRelative = path.join(__dirname, "ui", "dd-eval-app.html");
  if (fs.existsSync(builtRelative)) return builtRelative;
  const distFallback = path.resolve(__dirname, "..", "..", "dist", "mcp", "ui", "dd-eval-app.html");
  if (fs.existsSync(distFallback)) return distFallback;
  return builtRelative;
}

export function loadMcpAppHtml(): string {
  const htmlPath = resolveMcpAppHtmlPath();
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`dd-eval MCP App UI bundle not found at ${htmlPath}. Run \`pnpm run build\`.`);
  }
  return fs.readFileSync(htmlPath, "utf8");
}

function truncateText(text: string | null | undefined, maxLen = MAX_EVIDENCE_CHARS): string {
  if (!text) return "";
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

interface CatalogFilterArgs {
  tier?: string;
  caseId?: string;
  model?: string;
  harness?: string;
  flow?: string;
  judgingScheme?: string;
  search?: string;
  limit?: number;
}

function filterCatalogRows(
  cells: CatalogCellSummary[],
  filter: CatalogFilterArgs,
): { cells: CatalogCellSummary[]; matchedCount: number } {
  const limit = Math.max(1, Math.min(100, filter.limit ?? MAX_CATALOG_ITEMS));
  const modelNeedle = filter.model?.trim().toLowerCase();
  const harnessNeedle = filter.harness?.trim().toLowerCase();
  const flowNeedle = filter.flow?.trim().toLowerCase();
  const searchNeedle = filter.search?.trim().toLowerCase();
  const matched = cells.filter((c) => {
    if (filter.tier && c.tier !== filter.tier) return false;
    if (filter.caseId && c.caseId !== filter.caseId) return false;
    if (filter.judgingScheme && c.judgingScheme !== filter.judgingScheme) return false;
    if (harnessNeedle && c.harness.toLowerCase() !== harnessNeedle) return false;
    if (modelNeedle) {
      const hay = `${c.modelGroup} ${c.profileName ?? ""} ${c.model ?? ""} ${c.resolvedModel ?? ""} ${c.modelRevision ?? ""} ${c.harness}`.toLowerCase();
      if (!hay.includes(modelNeedle)) return false;
    }
    if (flowNeedle) {
      const hay = `${c.flow}${c.flowVersion ? `@${c.flowVersion}` : ""}`.toLowerCase();
      if (!hay.includes(flowNeedle)) return false;
    }
    if (searchNeedle) {
      const flowTok = c.flowVersion ? `${c.flow}@${c.flowVersion}` : c.flow;
      const hay = `${c.evalId} ${c.cellId} ${c.caseId} ${c.label} ${c.modelGroup} ${c.profileName ?? ""} ${c.model ?? ""} ${c.resolvedModel ?? ""} ${c.modelRevision ?? ""} ${c.effort ?? ""} ${c.harness} ${flowTok} ${c.judgingScheme}`.toLowerCase();
      if (!hay.includes(searchNeedle)) return false;
    }
    return true;
  });
  return {
    matchedCount: matched.length,
    cells: matched.slice(0, limit).map((c) => ({
      ...c,
      judges: c.judges.slice(0, 8),
    })),
  };
}

function extractCellDefectsAndSummaries(cell: ComparisonResponse["cells"][number]): {
  criticalDefects: Array<{ stage: string; judge: string; severity: string; attribution: string; message: string; evidence: string }>;
  stageSummaries: Array<{ stage: string; judge: string; summary: string }>;
} {
  const criticalDefects: Array<{ stage: string; judge: string; severity: string; attribution: string; message: string; evidence: string }> = [];
  const stageSummaries: Array<{ stage: string; judge: string; summary: string }> = [];
  for (const [stage, judgeMap] of Object.entries(cell.stageJudgments)) {
    for (const [judge, sj] of Object.entries(judgeMap)) {
      if (sj.summary) {
        stageSummaries.push({ stage, judge, summary: truncateText(sj.summary, 280) });
      }
      for (const d of sj.criticalDefects ?? []) {
        if (criticalDefects.length < 25) {
          criticalDefects.push({
            stage: d.stage || stage,
            judge,
            severity: d.severity,
            attribution: d.attribution,
            message: truncateText(d.message, 300),
            evidence: truncateText(d.evidence, 240),
          });
        }
      }
    }
  }
  return { criticalDefects, stageSummaries: stageSummaries.slice(0, 30) };
}

function compactComparisonPayload(comp: ComparisonResponse): Record<string, unknown> {
  const mapRiskRow = (r: ComparisonResponse["alignedRisks"][number]) => ({
    id: r.id,
    domain: r.domain,
    catalogSeverity: r.catalogSeverity,
    title: truncateText(r.title, 120),
    hasDiff: r.hasDiff,
    anyTriggered: r.anyTriggered,
    byCell: Object.fromEntries(
      Object.entries(r.byCell).map(([k, v]) => [
        k,
        {
          status: v.finding?.status ?? "missing",
          severity: v.finding?.severity ?? null,
          effectiveSeverity: v.effectiveSeverity,
          stagesAffected: v.finding?.stagesAffected ?? [],
          summary: truncateText(v.finding?.summary, 200),
          evidence: truncateText(v.finding?.evidence, MAX_EVIDENCE_CHARS),
          disputeCount: v.disputes.length,
        },
      ]),
    ),
  });

  const sortedAllRisks = [...comp.alignedRisks].sort((a, b) => {
    if (a.anyTriggered !== b.anyTriggered) return a.anyTriggered ? -1 : 1;
    if (a.hasDiff !== b.hasDiff) return a.hasDiff ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  return {
    generatedAt: comp.generatedAt,
    cellKeys: comp.cellKeys,
    sameCase: comp.sameCase,
    caseIds: comp.caseIds,
    alignedStages: comp.alignedStages,
    warnings: comp.warnings.slice(0, 10).map((w) => truncateText(w, 200)),
    cells: comp.cells.map((c) => {
      const { criticalDefects, stageSummaries } = extractCellDefectsAndSummaries(c);
      return {
        summary: {
          ...c.summary,
          judges: c.summary.judges.slice(0, 8),
        },
        stages: c.stages.map((s) => ({
          stageId: s.stageId,
          visits: s.visits,
          durationMs: s.durationMs,
          workCount: s.workCount,
          worksDone: s.worksDone,
          worksFailed: s.worksFailed,
          repairRounds: s.repairRounds,
          harnesses: s.harnesses,
          models: s.models,
          tokensTotal: s.tokensTotal,
          tokensUncached: s.tokensUncached,
          tokensCached: s.tokensCached,
          cacheHitPct: s.cacheHitPct,
          works: s.works.slice(0, 40).map((w) => ({
            seq: w.seq,
            slug: w.slug,
            status: w.status,
            outcome: w.outcome,
            repairRound: w.repairRound,
            model: w.model,
            effort: w.effort,
            durationMs: w.durationMs,
            tokensUncached: w.tokensUncached,
            error: w.error ? truncateText(w.error, 200) : null,
          })),
        })),
        checks: c.checks.slice(0, 20).map((ch) => ({
          name: ch.name,
          ok: ch.ok,
          exitCode: ch.exitCode,
          durationMs: ch.durationMs,
          outputTail: truncateText(ch.outputTail, 400),
        })),
        checksPassed: c.checks.filter((ch) => ch.ok).length,
        checksTotal: c.checks.length,
        artifacts: c.artifacts.slice(0, 30),
        criticalDefects,
        stageSummaries,
      };
    }),
    riskDiffs: comp.alignedRisks
      .filter((r) => (comp.cells.length === 1 ? r.anyTriggered : r.hasDiff))
      .slice(0, 60)
      .map(mapRiskRow),
    ...(comp.cells.length === 1
      ? { allRisks: sortedAllRisks.slice(0, 60).map(mapRiskRow) }
      : {}),
    totalRisks: comp.alignedRisks.length,
    totalDiffRisks: comp.alignedRisks.filter((r) => r.hasDiff).length,
  };
}

function compactCellDetailPayload(comp: ComparisonResponse): Record<string, unknown> {
  const cell = comp.cells[0]!;
  const { criticalDefects, stageSummaries } = extractCellDefectsAndSummaries(cell);
  const key = cell.summary.key;
  const risks = comp.alignedRisks
    .map((r) => {
      const st = r.byCell[key];
      return {
        id: r.id,
        domain: r.domain,
        domainTitle: r.domainTitle,
        catalogSeverity: r.catalogSeverity,
        title: truncateText(r.title, 140),
        status: st?.finding?.status ?? "missing",
        severity: st?.finding?.severity ?? r.catalogSeverity,
        effectiveSeverity: st?.effectiveSeverity ?? null,
        stagesAffected: st?.finding?.stagesAffected ?? [],
        summary: truncateText(st?.finding?.summary, 240),
        evidence: truncateText(st?.finding?.evidence, MAX_EVIDENCE_CHARS),
        disputes: (st?.disputes ?? []).slice(0, 5).map((d) => ({
          judge: d.judge,
          stage: d.stage,
          reason: truncateText(d.reason, 240),
        })),
      };
    })
    .sort((a, b) => {
      const trigA = a.status === "triggered" ? 1 : 0;
      const trigB = b.status === "triggered" ? 1 : 0;
      if (trigA !== trigB) return trigB - trigA;
      return a.id.localeCompare(b.id);
    })
    .slice(0, 60);

  return {
    summary: { ...cell.summary, judges: cell.summary.judges.slice(0, 8) },
    ...(cell.accountTelemetry
      ? {
          accountTelemetry: {
            ...cell.accountTelemetry,
            accountsUsed: cell.accountTelemetry.accountsUsed.slice(0, 20),
          },
        }
      : {}),
    stages: cell.stages.map((s) => ({
      stageId: s.stageId,
      visits: s.visits,
      durationMs: s.durationMs,
      workCount: s.workCount,
      worksDone: s.worksDone,
      worksFailed: s.worksFailed,
      repairRounds: s.repairRounds,
      models: s.models,
      harnesses: s.harnesses,
      tokensTotal: s.tokensTotal,
      tokensUncached: s.tokensUncached,
      tokensCached: s.tokensCached,
      cacheHitPct: s.cacheHitPct,
      works: s.works.slice(0, 40).map((w) => ({
        seq: w.seq,
        slug: w.slug,
        status: w.status,
        outcome: w.outcome,
        repairRound: w.repairRound,
        model: w.model,
        effort: w.effort,
        durationMs: w.durationMs,
        tokensUncached: w.tokensUncached,
        error: w.error ? truncateText(w.error, 200) : null,
      })),
    })),
    criticalDefects,
    stageSummaries,
    risks,
    totalRisks: comp.alignedRisks.length,
    checks: cell.checks.slice(0, 20).map((ch) => ({
      name: ch.name,
      command: truncateText(ch.command, 160),
      ok: ch.ok,
      exitCode: ch.exitCode,
      durationMs: ch.durationMs,
      outputTail: truncateText(ch.outputTail, 600),
    })),
    artifacts: cell.artifacts.slice(0, 50),
    warnings: comp.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
  };
}

function compactLivePayload(live: LiveSnapshotResponse): Record<string, unknown> {
  return {
    updatedAt: live.updatedAt,
    hostSlots: live.hostSlots,
    accounts: (live.accounts ?? []).slice(0, 20).map((a) => ({
      ...a,
      label: truncateText(a.label, 80),
      ...(a.quota
        ? {
            quota: {
              ...a.quota,
              ...(a.quota.message ? { message: truncateText(a.quota.message, 200) } : {}),
              ...(a.quota.additionalWindows ? { additionalWindows: a.quota.additionalWindows.slice(0, 8) } : {}),
            },
          }
        : {}),
    })),
    warnings: live.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
    activeEvals: live.activeEvals.slice(0, 10).map((ev) => ({
      evalId: ev.evalId,
      evalDir: ev.evalDir,
      pids: ev.pids.slice(0, 8),
      command: ev.command ?? null,
      startedAt: ev.startedAt ?? null,
      elapsedSec: ev.elapsedSec ?? null,
      status: {
        evalStatus: ev.status.evalStatus,
        caseId: ev.status.caseId,
        expectedCells: ev.status.expectedCells,
        completedCells: ev.status.completedCells,
        cells: ev.status.cells.slice(0, 12).map((c) => ({
          ...c,
          activeWorkSlugs: c.activeWorkSlugs?.slice(0, 6),
          ...(c.error ? { error: truncateText(c.error, 200) } : {}),
        })),
        judging: ev.status.judging.slice(0, 8),
        recentEvents: ev.status.recentEvents.slice(-10).map((e) => ({
          timestamp: e.timestamp,
          evalId: e.evalId,
          type: e.type,
          ...(e.cellId ? { cellId: e.cellId } : {}),
          ...(e.label ? { label: e.label } : {}),
          ...(e.judge ? { judge: e.judge } : {}),
          ...(e.message ? { message: truncateText(e.message, 180) } : {}),
          ...(e.error ? { error: truncateText(e.error, 180) } : {}),
        })),
        logTail: ev.status.logTail.slice(-10).map((l) => truncateText(l, 200)),
      },
    })),
  };
}

function compactLiveDetailPayload(detail: LiveCellDetailResponse): Record<string, unknown> {
  return {
    updatedAt: detail.updatedAt,
    evalId: detail.evalId,
    evalDir: detail.evalDir,
    command: detail.command,
    evalStatus: detail.evalStatus,
    caseId: detail.caseId,
    tier: detail.tier,
    pids: detail.pids.slice(0, 8),
    startedAt: detail.startedAt,
    elapsedSec: detail.elapsedSec,
    expectedCells: detail.expectedCells,
    completedCells: detail.completedCells,
    cellId: detail.cellId,
    cell: detail.cell
      ? {
          ...detail.cell,
          ...(detail.cell.error ? { error: truncateText(detail.cell.error, 240) } : {}),
        }
      : null,
    allCells: detail.allCells.slice(0, 20).map((c) => ({
      ...c,
      activeWorkSlugs: c.activeWorkSlugs?.slice(0, 6),
      ...(c.error ? { error: truncateText(c.error, 200) } : {}),
    })),
    stages: detail.stages.map((s) => {
      // Keep active/running/waiting_quota works first, then most recent works up to 40
      const active = s.works.filter(
        (w) => w.status === "running" || w.status === "waiting_children" || w.status === "waiting_quota",
      );
      const rest = s.works.filter(
        (w) => w.status !== "running" && w.status !== "waiting_children" && w.status !== "waiting_quota",
      );
      const picked = [...active, ...rest.slice(-Math.max(0, 40 - active.length))].sort((a, b) => a.seq - b.seq);
      return {
        stageId: s.stageId,
        visits: s.visits,
        durationMs: s.durationMs,
        workCount: s.workCount,
        worksDone: s.worksDone,
        worksFailed: s.worksFailed,
        repairRounds: s.repairRounds,
        models: s.models,
        harnesses: s.harnesses,
        tokensTotal: s.tokensTotal,
        tokensUncached: s.tokensUncached,
        tokensCached: s.tokensCached,
        cacheHitPct: s.cacheHitPct,
        works: picked.slice(0, 40).map((w) => ({
          seq: w.seq,
          slug: w.slug,
          stageId: w.stageId,
          status: w.status,
          outcome: w.outcome,
          repairRound: w.repairRound,
          model: w.model,
          effort: w.effort,
          ...(w.accountId ? { accountId: w.accountId } : {}),
          ...(w.resumeAfter ? { resumeAfter: w.resumeAfter } : {}),
          durationMs: w.durationMs,
          tokensUncached: w.tokensUncached,
          error: w.error ? truncateText(w.error, 200) : null,
        })),
      };
    }),
    activeWorks: detail.activeWorks.slice(0, 12).map((w) => ({
      seq: w.seq,
      slug: w.slug,
      stageId: w.stageId,
      status: w.status,
      repairRound: w.repairRound,
      model: w.model,
      effort: w.effort,
      ...(w.accountId ? { accountId: w.accountId } : {}),
      ...(w.resumeAfter ? { resumeAfter: w.resumeAfter } : {}),
      durationMs: w.durationMs,
      tokensUncached: w.tokensUncached,
    })),
    ...(detail.activeWorks.length > 12 ? { activeWorksTotal: detail.activeWorks.length } : {}),
    checks: detail.checks.slice(0, 20).map((ch) => ({
      name: ch.name,
      command: truncateText(ch.command, 160),
      ok: ch.ok,
      exitCode: ch.exitCode,
      durationMs: ch.durationMs,
      outputTail: truncateText(ch.outputTail, 600),
    })),
    judging: detail.judging.slice(0, 12),
    recentEvents: detail.recentEvents.slice(-25).map((e) => ({
      timestamp: e.timestamp,
      evalId: e.evalId,
      type: e.type,
      ...(e.cellId ? { cellId: e.cellId } : {}),
      ...(e.label ? { label: e.label } : {}),
      ...(e.judge ? { judge: e.judge } : {}),
      ...(e.message ? { message: truncateText(e.message, 200) } : {}),
      ...(e.error ? { error: truncateText(e.error, 200) } : {}),
    })),
    artifacts: detail.artifacts.slice(0, 50),
    logTail: detail.logTail.slice(-80).map((l) => truncateText(l, 240)),
    warnings: detail.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
  };
}

function formatModelSummarySuffix(c: CatalogCellSummary): string {
  const short = c.profileName || c.model || c.harness;
  const parts: string[] = [];
  if (c.resolvedModel && c.resolvedModel !== short && c.resolvedModel !== c.model) {
    parts.push(`resolved: ${c.resolvedModel}`);
  }
  if (c.model && c.model !== short) parts.push(c.model);
  if (c.modelRevision) parts.push(`rev ${c.modelRevision}`);
  if (c.effort) parts.push(`effort: ${c.effort}`);
  return parts.length > 0 ? ` [${parts.join(" · ")}]` : "";
}

function formatConsoleMarkdown(
  live: LiveSnapshotResponse,
  catalogCells: CatalogCellSummary[],
  totalCells: number,
  browserUrl: string | null,
): string {
  const hs = live.hostSlots;
  const lines = [
    `**dd-eval Explorer** — active slots: ${hs.activeCellSlots} cell(s), ${hs.activeJudgeSlots} judge(s) | catalog: ${totalCells} run(s)`,
    `Full browser command: \`dd-eval ui\`${browserUrl ? ` (live at ${browserUrl})` : ""}`,
  ];
  if (live.activeEvals.length > 0) {
    lines.push("", "### Active Evals");
    for (const ev of live.activeEvals) {
      lines.push(`- \`${ev.evalId}\` (${ev.status.caseId ?? "-"}) — **${ev.status.evalStatus}** (${ev.status.completedCells}/${ev.status.expectedCells} cells)`);
      for (const c of ev.status.cells.slice(0, 6)) {
        lines.push(`  - \`${c.label}\`: ${c.runStatus} · stage \`${c.stage ?? "-"}\` · works ${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}`);
      }
    }
  }
  if (catalogCells.length > 0) {
    lines.push("", "### Recent Results");
    for (const c of catalogCells.slice(0, 12)) {
      const score = c.meanCombined !== null ? `${c.meanCombined.toFixed(1)}` : "—";
      lines.push(
        `- \`${c.profileName || c.model || c.harness}\`${formatModelSummarySuffix(c)} @ \`${c.flow}${c.flowVersion ? `@${c.flowVersion}` : ""}\` (${c.caseId}, ${c.judgingScheme}): **${score}** (${c.judgeCount}j, checks ${c.allChecksPassed ? "PASS" : "FAIL"})`,
      );
    }
  }
  return lines.join("\n");
}

function escapeMdCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function formatComparisonMarkdown(comp: ComparisonResponse): string {
  const lines = [
    `### dd-eval Comparison (${comp.cells.length} run(s)${comp.sameCase ? `, case \`${comp.caseIds[0]}\`` : ""})`,
    "",
    "| Run | Flow | Combined | Outcome | Flow Score | Uncached | Duration | Checks |",
    "|---|---|---:|---:|---:|---:|---:|---|",
  ];
  for (const c of comp.cells) {
    const s = c.summary;
    const uncached = s.tokensUncached !== null ? `${(s.tokensUncached / 1_000_000).toFixed(2)}M` : "—";
    const runCell = escapeMdCell(`${s.profileName || s.model || s.harness}${formatModelSummarySuffix(s)}`);
    const flowCell = escapeMdCell(`${s.flow}${s.flowVersion ? `@${s.flowVersion}` : ""}`);
    lines.push(
      `| ${runCell} | ${flowCell} | ${s.meanCombined?.toFixed(1) ?? "—"} | ${s.meanOutcome?.toFixed(1) ?? "—"} | ${s.meanFlow?.toFixed(1) ?? "—"} | ${uncached} | ${s.durationSec.toFixed(0)}s | ${s.allChecksPassed ? "PASS" : "FAIL"} |`,
    );
  }
  const diffs = comp.alignedRisks.filter((r) => r.hasDiff);
  if (diffs.length > 0) {
    lines.push("", `Risks with differences: **${diffs.length}** of ${comp.alignedRisks.length}`);
    for (const r of diffs.slice(0, 10)) {
      const states = comp.cells
        .map((c) => {
          const st = r.byCell[c.summary.key];
          if (!st?.finding) return "—";
          return st.finding.status === "triggered"
            ? `TRIG(${st.effectiveSeverity ?? st.finding.severity})`
            : st.finding.status.toUpperCase();
        })
        .join(" vs ");
      lines.push(`- \`${r.id}\` (${r.catalogSeverity}): ${states}`);
    }
  }
  return lines.join("\n");
}

function formatAnalyticsMarkdown(data: AnalyticsResponse, limit = 15): string {
  const lines = [
    `### dd-eval Analytics (${data.dbStats.totalCells} cells, ${data.dbStats.totalStages} stages, ${data.dbStats.totalRisks} risk findings, ${(data.dbStats.sizeBytes / 1024).toFixed(0)} KiB SQLite v${data.dbStats.schemaVersion})`,
    "",
    "| Case | Model | Flow | n | Combined (min..max) | Uncached | Duration | Checks | Crit/Mat |",
    "|---|---|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const r of data.leaderboard.slice(0, limit)) {
    const score = r.meanCombined !== null ? `${r.meanCombined.toFixed(1)} (${r.minCombined?.toFixed(1) ?? "—"}..${r.maxCombined?.toFixed(1) ?? "—"})` : "—";
    const unc = r.meanUncached !== null ? `${(r.meanUncached / 1_000_000).toFixed(2)}M` : "—";
    const dur = r.meanDurationSec !== null ? `${r.meanDurationSec.toFixed(0)}s` : "—";
    const risks = r.avgCriticalRisks !== null || r.avgMaterialRisks !== null
      ? `${r.avgCriticalRisks?.toFixed(1) ?? "0"}/${r.avgMaterialRisks?.toFixed(1) ?? "0"}`
      : "—";
    lines.push(
      `| ${escapeMdCell(r.caseId)} | ${escapeMdCell(r.modelGroup)} | ${escapeMdCell(r.flowLabel)} | ${r.samples} | ${score} | ${unc} | ${dur} | ${r.checksPassCount}/${r.samples} | ${risks} |`,
    );
  }
  const topRisks = data.riskHeatmap.filter((r) => r.triggeredCount > 0).slice(0, 10);
  if (topRisks.length > 0) {
    lines.push("", "Top Triggered Risks:");
    for (const r of topRisks) {
      lines.push(`- \`${r.riskId}\` (${r.catalogSeverity}, ${r.domain}): ${r.triggeredCount}/${r.auditedCount} (${r.triggerRatePct.toFixed(1)}%)`);
    }
  }
  return lines.join("\n");
}

function errorResult(err: unknown): { isError: true; content: Array<{ type: "text"; text: string }> } {
  const message = err instanceof Error ? err.message : String(err);
  return { isError: true, content: [{ type: "text", text: message }] };
}

export interface CreateDdEvalMcpServerOptions extends ExplorerServiceOptions {
  explorer?: EvalExplorerService;
}

export interface DdEvalMcpServerHandle {
  server: McpServer;
  explorer: EvalExplorerService;
  close(): Promise<void>;
}

export function createDdEvalMcpServer(opts?: CreateDdEvalMcpServerOptions): DdEvalMcpServerHandle {
  const explorer = opts?.explorer ?? createEvalExplorerService(opts);
  let browserServer: EvalUiServerHandle | null = null;
  let browserStarting: Promise<EvalUiServerHandle> | null = null;
  let closing = false;

  const ensureBrowserServer = async (): Promise<EvalUiServerHandle> => {
    if (closing) {
      throw new Error("MCP server is shutting down");
    }
    if (browserServer) return browserServer;
    if (!browserStarting) {
      browserStarting = startEvalUiServer({
        explorer,
        port: 0,
        allowPortFallback: false,
        open: false,
      })
        .then(async (handle) => {
          if (closing) {
            await handle.close().catch(() => {});
            throw new Error("MCP server is shutting down");
          }
          browserServer = handle;
          return handle;
        })
        .finally(() => {
          browserStarting = null;
        });
    }
    return browserStarting;
  };

  const server = new McpServer(
    { name: "dd-eval-explorer", version: DD_EVAL_VERSION },
    {
      capabilities: { tools: {}, resources: {} },
      // Keep stdout strictly pure JSON-RPC
      logger: {
        warn: (...args: unknown[]) => console.error("[dd-eval mcp]", ...args),
      },
    },
  );

  server.registerResource(
    "dd-eval Explorer",
    DD_EVAL_APP_URI,
    {
      mimeType: DD_EVAL_APP_MIME,
      description: "Compact live monitor, benchmark catalog, and stage/risk comparison UI for dd-eval.",
      _meta: {
        ui: {
          prefersBorder: false,
          csp: {},
          ...(process.env.DD_MCP_HOST === "chatgpt" ? {} : { domain: DD_EVAL_CLAUDE_DOMAIN }),
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: DD_EVAL_APP_URI,
          mimeType: DD_EVAL_APP_MIME,
          text: loadMcpAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
              csp: {},
              ...(process.env.DD_MCP_HOST === "chatgpt" ? {} : { domain: DD_EVAL_CLAUDE_DOMAIN }),
            },
          },
        },
      ],
    }),
  );

  const uiMetaWithEntrypoints = {
    ui: { resourceUri: DD_EVAL_APP_URI, visibility: ["model", "app"] as Array<"model" | "app"> },
    "ui/resourceUri": DD_EVAL_APP_URI,
    "openai/outputTemplate": DD_EVAL_APP_URI,
    ...consoleMeta(product),
  };

  const uiMetaInline = {
    ui: { resourceUri: DD_EVAL_APP_URI, visibility: ["model", "app"] as Array<"model" | "app"> },
    "ui/resourceUri": DD_EVAL_APP_URI,
    "openai/outputTemplate": DD_EVAL_APP_URI,
  };

  const appOnlyMeta = {
    ui: { visibility: ["app"] as Array<"model" | "app"> },
  };

  const capFacets = (facets: ReturnType<typeof explorer.getCatalog>["facets"]) => ({
    tiers: facets.tiers.slice(0, 20),
    cases: facets.cases.slice(0, 60),
    models: facets.models.slice(0, 60),
    harnesses: facets.harnesses.slice(0, 20),
    flows: facets.flows.slice(0, 60),
    judgingSchemes: facets.judgingSchemes.slice(0, 20),
    riskIds: facets.riskIds.slice(0, 60),
  });

  const buildConsoleSnapshot = (args: CatalogFilterArgs & { riskId?: string; cellKeys?: string[] }) => {
    const live = explorer.getLiveSnapshot();
    const cat = explorer.getCatalog({
      rescan: false,
      riskId: args.riskId,
      riskStatus: args.riskId ? "triggered" : undefined,
    });
    const { cells: filtered, matchedCount } = filterCatalogRows(cat.cells, {
      caseId: args.caseId,
      tier: args.tier,
      model: args.model,
      harness: args.harness,
      flow: args.flow,
      judgingScheme: args.judgingScheme,
      search: args.search,
      limit: args.limit ?? MAX_CATALOG_ITEMS,
    });
    return {
      live: compactLivePayload(live),
      catalog: {
        resultsDir: cat.resultsDir,
        scannedAt: cat.scannedAt,
        totalCells: cat.dbStats?.totalCells ?? cat.totalCells,
        matchedCells: matchedCount,
        facets: capFacets(cat.facets),
        cells: filtered,
        warnings: cat.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
      },
      selectedKeys: args.cellKeys ?? [],
      browserUrl: browserServer?.url ?? null,
      cliHint: "dd-eval ui",
      rawLive: live,
      rawFiltered: filtered,
      rawTotal: cat.dbStats?.totalCells ?? cat.totalCells,
    };
  };

  // 1. Primary console entrypoint (ALL args optional)
  server.registerTool(
    product.console.tool,
    {
      title: product.title,
      icons: [{ src: `data:image/svg+xml;base64,${fs.readFileSync(path.join(productRoot, product.icon!)).toString("base64")}`, mimeType: "image/svg+xml" }],
      description:
        "Open the dd-eval live monitor and benchmark explorer showing active runs, host slots, catalog results, and quick comparison.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        caseId: z.string().min(1).optional().describe("Optional case ID filter"),
        tier: z.string().min(1).optional().describe("Optional tier filter (L1-L5)"),
        model: z.string().min(1).optional().describe("Optional model/profile filter"),
        harness: z.string().min(1).optional().describe("Optional harness filter (agy, codex, claude, opencode)"),
        flow: z.string().min(1).optional().describe("Optional flow filter"),
        judgingScheme: z.string().min(1).optional().describe("Optional judging scheme filter"),
        riskId: z.string().min(1).optional().describe("Optional triggered risk ID filter"),
        search: z.string().min(1).optional().describe("Optional text search"),
        cellKeys: z.array(z.string().min(1)).max(4).optional().describe("Optional cell keys to preselect for comparison"),
      }),
      _meta: uiMetaWithEntrypoints,
    },
    async (args) => {
      try {
        const snap = buildConsoleSnapshot(args);
        const { rawLive, rawFiltered, rawTotal, ...structured } = snap;
        return {
          content: [{ type: "text", text: formatConsoleMarkdown(rawLive, rawFiltered, rawTotal, browserServer?.url ?? null) }],
          structuredContent: enforceToolPayloadCap(structured as Record<string, unknown>),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 2. List/filter results
  server.registerTool(
    "dd_eval_list_results",
    {
      title: "List dd-eval Results",
      description: "Filter and list benchmark results from dd-eval results/benchmarks.jsonl and local eval dirs.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        tier: z.string().min(1).optional(),
        caseId: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        harness: z.string().min(1).optional(),
        flow: z.string().min(1).optional(),
        judgingScheme: z.string().min(1).optional(),
        riskId: z.string().min(1).optional().describe("Filter runs where this risk ID triggered"),
        search: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      _meta: uiMetaInline,
    },
    async (args) => {
      try {
        const snap = buildConsoleSnapshot({ ...args, limit: args.limit ?? 50 });
        const { rawLive, rawFiltered, rawTotal, ...structured } = snap;
        return {
          content: [{ type: "text", text: formatConsoleMarkdown(rawLive, rawFiltered, rawTotal, browserServer?.url ?? null) }],
          structuredContent: enforceToolPayloadCap(structured as Record<string, unknown>),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3. Compare summary
  server.registerTool(
    "dd_eval_compare_summary",
    {
      title: "Compare dd-eval Runs",
      description: "Compare 1 to 4 dd-eval runs side-by-side by KPI scores, per-stage duration/tokens, and risk audit diffs.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        cellKeys: z.array(z.string().min(1)).min(1).max(4).describe("Cell keys from dd_eval_list_results"),
      }),
      _meta: uiMetaInline,
    },
    async (args) => {
      try {
        const comp = await explorer.compareCells(args.cellKeys);
        return {
          content: [{ type: "text", text: formatComparisonMarkdown(comp) }],
          structuredContent: enforceToolPayloadCap({
            comparison: compactComparisonPayload(comp),
            browserUrl: browserServer?.url ?? null,
            cliHint: "dd-eval ui",
          }),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3b. Cross-run SQLite analytics
  server.registerTool(
    "dd_eval_analytics",
    {
      title: "dd-eval Analytics",
      description:
        "Query the SQLite analytical projection across all indexed runs for model x flow leaderboards, stage token/duration profiles, and risk trigger heatmaps.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        tier: z.string().min(1).optional(),
        caseId: z.string().min(1).optional(),
        judgingScheme: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      _meta: { ui: { visibility: ["model", "app"] as Array<"model" | "app"> } },
    },
    async (args) => {
      try {
        const data = explorer.getAnalytics({
          tier: args.tier,
          caseId: args.caseId,
          judgingScheme: args.judgingScheme,
        });
        const limit = args.limit ?? 20;
        const compact = enforceToolPayloadCap({
          generatedAt: data.generatedAt,
          filter: data.filter,
          dbStats: data.dbStats,
          leaderboard: data.leaderboard.slice(0, limit).map((r) => ({
            ...r,
            cellKeys: r.cellKeys.slice(0, 12),
          })),
          stageProfile: data.stageProfile.slice(0, 80),
          riskHeatmap: data.riskHeatmap.slice(0, 40).map((r) => ({
            ...r,
            triggeredCellKeys: r.triggeredCellKeys.slice(0, 12),
          })),
        });
        return {
          content: [{ type: "text", text: formatAnalyticsMarkdown(data, limit) }],
          structuredContent: compact,
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 4. App-only poll
  server.registerTool(
    "dd_eval_ui_poll",
    {
      title: "Poll dd-eval Snapshot",
      description: "App-only endpoint returning live host slots and filtered catalog slice.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        caseId: z.string().min(1).optional(),
        tier: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        harness: z.string().min(1).optional(),
        flow: z.string().min(1).optional(),
        judgingScheme: z.string().min(1).optional(),
        riskId: z.string().min(1).optional(),
        search: z.string().min(1).optional(),
        rescan: z.boolean().optional(),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        if (args.rescan) explorer.getCatalog({ rescan: true });
        const snap = buildConsoleSnapshot(args);
        const { rawLive, rawFiltered, rawTotal, ...structured } = snap;
        return {
          content: [{ type: "text", text: formatConsoleMarkdown(rawLive, rawFiltered, rawTotal, browserServer?.url ?? null) }],
          structuredContent: enforceToolPayloadCap(structured as Record<string, unknown>),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5. App-only compact compare
  server.registerTool(
    "dd_eval_ui_compare",
    {
      title: "Compare dd-eval Runs (App)",
      description: "App-only endpoint returning compact stage and risk comparison for 1..4 runs.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        cellKeys: z.array(z.string().min(1)).min(1).max(4),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        const comp = await explorer.compareCells(args.cellKeys);
        return {
          content: [{ type: "text", text: formatComparisonMarkdown(comp) }],
          structuredContent: enforceToolPayloadCap({
            comparison: compactComparisonPayload(comp),
            browserUrl: browserServer?.url ?? null,
          }),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5b. App-only single-eval detail inspector
  server.registerTool(
    "dd_eval_ui_cell_detail",
    {
      title: "Inspect Single dd-eval Run (App)",
      description: "App-only endpoint returning rich details for one eval run (metadata, judges, defects, stages/works, risks, checks, artifact list).",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        cellKey: z.string().min(1),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        const comp = await explorer.compareCells([args.cellKey]);
        return {
          content: [{ type: "text", text: formatComparisonMarkdown(comp) }],
          structuredContent: enforceToolPayloadCap({
            detail: compactCellDetailPayload(comp),
            browserUrl: browserServer?.url ?? null,
          }),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5c. App-only read-only artifact preview (strictly contained, 64 KiB cap)
  server.registerTool(
    "dd_eval_ui_read_artifact",
    {
      title: "Read dd-eval Artifact (App)",
      description: "App-only read-only endpoint returning a contained UTF-8 artifact preview (up to 64 KiB) for one eval run.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        cellKey: z.string().min(1),
        relPath: z.string().min(1),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        const art = await explorer.readCellArtifact(args.cellKey, args.relPath, 64 * 1024);
        return {
          content: [{ type: "text", text: truncateText(art.content, 2000) }],
          structuredContent: art as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5d. App-only live eval detail inspector
  server.registerTool(
    "dd_eval_ui_live_detail",
    {
      title: "Inspect Live dd-eval Run (App)",
      description: "App-only read-only endpoint returning live stage/work breakdown, active works, events, checks, judging progress, and artifacts for a running or recent eval.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        evalDir: z.string().min(1),
        cellId: z.string().min(1).optional(),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        const liveDetail = explorer.getLiveEvalDetail(args.evalDir, args.cellId);
        const text = `Live eval ${liveDetail.evalId ?? liveDetail.evalDir} (${liveDetail.evalStatus}${liveDetail.cell?.stage ? `, stage ${liveDetail.cell.stage}` : ""}) — ${liveDetail.completedCells}/${liveDetail.expectedCells} cells complete`;
        return {
          content: [{ type: "text", text }],
          structuredContent: enforceToolPayloadCap({
            liveDetail: compactLiveDetailPayload(liveDetail),
            browserUrl: browserServer?.url ?? null,
          }),
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5e. App-only live artifact preview (strictly contained, 64 KiB cap)
  server.registerTool(
    "dd_eval_ui_read_live_artifact",
    {
      title: "Read Live dd-eval Artifact (App)",
      description: "App-only read-only endpoint returning a contained UTF-8 artifact preview (up to 64 KiB) from a live or recent eval directory.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        evalDir: z.string().min(1),
        relPath: z.string().min(1),
        cellId: z.string().min(1).optional(),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        const art = explorer.readLiveArtifact(args.evalDir, args.relPath, args.cellId, 64 * 1024);
        return {
          content: [{ type: "text", text: truncateText(art.content, 2000) }],
          structuredContent: art as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 6. App-only lazy full-browser launcher
  server.registerTool(
    "dd_eval_ui_open_browser",
    {
      title: "Open Full dd-eval Browser",
      description: "App-only endpoint that lazily starts a local read-only dd-eval ui server on 127.0.0.1 and returns its URL.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        cellKeys: z.array(z.string().min(1)).max(6).optional(),
        tab: z.string().min(1).optional(),
        liveEval: z.string().min(1).optional(),
        liveCell: z.string().min(1).optional(),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        const handle = await ensureBrowserServer();
        const params = new URLSearchParams();
        const tab = args.tab && VALID_BROWSER_TABS.has(args.tab) ? args.tab : "overview";
        params.set("tab", tab);
        for (const k of args.cellKeys ?? []) params.append("id", k);
        if (args.liveEval) params.set("liveEval", args.liveEval);
        if (args.liveCell) params.set("liveCell", args.liveCell);
        const url = `${handle.url}/#${params.toString()}`;
        return {
          content: [{ type: "text", text: `Full dd-eval browser running at ${url}` }],
          structuredContent: { url, baseUrl: handle.url },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return {
    server,
    explorer,
    async close() {
      closing = true;
      try {
        const pending = browserStarting;
        if (pending) {
          try {
            const started = await pending;
            await started.close();
          } catch {
            // ignore
          }
        } else if (browserServer) {
          await browserServer.close();
        }
      } finally {
        browserServer = null;
        await server.close();
      }
    },
  };
}

export async function runDdEvalMcpServer(opts?: CreateDdEvalMcpServerOptions): Promise<void> {
  const handle = createDdEvalMcpServer(opts);
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void handle.close().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  const transport = new StdioServerTransport();
  transport.onclose = shutdown;
  try {
    await handle.server.connect(transport);
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}
