import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { type EvalUiServerHandle, startEvalUiServer } from "../explorer/http-server.js";
import { createEvalExplorerService, type EvalExplorerService } from "../explorer/service.js";
import type {
  AnalyticsResponse,
  CatalogCellSummary,
  ComparisonResponse,
  ExplorerServiceOptions,
  LiveSnapshotResponse,
} from "../explorer/types.js";

export const DD_EVAL_APP_URI = "ui://dd-eval/console.html";
export const DD_EVAL_APP_MIME = "text/html;profile=mcp-app";
export const DD_EVAL_CLAUDE_DOMAIN = `${crypto
  .createHash("sha256")
  .update("dd-eval-mcp-server")
  .digest("hex")
  .slice(0, 32)}.claudemcpcontent.com`;

const DD_EVAL_VERSION = "3.0.0-alpha.1";
const MAX_CATALOG_ITEMS = 60;
const MAX_EVIDENCE_CHARS = 350;
const VALID_BROWSER_TABS = new Set(["overview", "stages", "risks", "artifacts", "analytics", "live"]);
const MAX_TOOL_RESULT_BYTES = 900_000;

function enforceToolPayloadCap(payload: Record<string, unknown>): Record<string, unknown> {
  const byteSize = (obj: unknown): number => Buffer.byteLength(JSON.stringify(obj), "utf8");
  if (byteSize(payload) <= MAX_TOOL_RESULT_BYTES) return payload;
  const trimmed = structuredClone(payload) as Record<string, unknown>;
  const cat = trimmed.catalog as { cells?: unknown[]; warnings?: string[] } | undefined;
  if (cat?.cells && Array.isArray(cat.cells)) {
    while (cat.cells.length > 5 && byteSize(trimmed) > MAX_TOOL_RESULT_BYTES) {
      cat.cells.length = Math.max(5, Math.floor(cat.cells.length * 0.7));
    }
  }
  const cmp = trimmed.comparison as { riskDiffs?: unknown[] } | undefined;
  if (cmp?.riskDiffs && Array.isArray(cmp.riskDiffs)) {
    while (cmp.riskDiffs.length > 5 && byteSize(trimmed) > MAX_TOOL_RESULT_BYTES) {
      cmp.riskDiffs.length = Math.max(5, Math.floor(cmp.riskDiffs.length * 0.7));
    }
  }
  if (Array.isArray(trimmed.stageProfile)) {
    while (trimmed.stageProfile.length > 10 && byteSize(trimmed) > MAX_TOOL_RESULT_BYTES) {
      trimmed.stageProfile.length = Math.max(10, Math.floor(trimmed.stageProfile.length * 0.7));
    }
  }
  if (Array.isArray(trimmed.riskHeatmap)) {
    while (trimmed.riskHeatmap.length > 10 && byteSize(trimmed) > MAX_TOOL_RESULT_BYTES) {
      trimmed.riskHeatmap.length = Math.max(10, Math.floor(trimmed.riskHeatmap.length * 0.7));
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

function filterCatalogRows(
  cells: CatalogCellSummary[],
  filter: {
    tier?: string;
    caseId?: string;
    model?: string;
    flow?: string;
    judgingScheme?: string;
    limit?: number;
  },
): CatalogCellSummary[] {
  const limit = Math.max(1, Math.min(100, filter.limit ?? MAX_CATALOG_ITEMS));
  const modelNeedle = filter.model?.trim().toLowerCase();
  const flowNeedle = filter.flow?.trim().toLowerCase();
  return cells
    .filter((c) => {
      if (filter.tier && c.tier !== filter.tier) return false;
      if (filter.caseId && c.caseId !== filter.caseId) return false;
      if (filter.judgingScheme && c.judgingScheme !== filter.judgingScheme) return false;
      if (modelNeedle) {
        const hay = `${c.profileName ?? ""} ${c.model ?? ""} ${c.harness}`.toLowerCase();
        if (!hay.includes(modelNeedle)) return false;
      }
      if (flowNeedle) {
        const hay = `${c.flow}${c.flowVersion ? `@${c.flowVersion}` : ""}`.toLowerCase();
        if (!hay.includes(flowNeedle)) return false;
      }
      return true;
    })
    .slice(0, limit)
    .map((c) => ({
      ...c,
      judges: c.judges.slice(0, 8),
    }));
}

function compactComparisonPayload(comp: ComparisonResponse): Record<string, unknown> {
  return {
    generatedAt: comp.generatedAt,
    cellKeys: comp.cellKeys,
    sameCase: comp.sameCase,
    caseIds: comp.caseIds,
    alignedStages: comp.alignedStages,
    warnings: comp.warnings.slice(0, 10),
    cells: comp.cells.map((c) => ({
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
        models: s.models,
        tokensTotal: s.tokensTotal,
        tokensUncached: s.tokensUncached,
        tokensCached: s.tokensCached,
        cacheHitPct: s.cacheHitPct,
      })),
      checksPassed: c.checks.filter((ch) => ch.ok).length,
      checksTotal: c.checks.length,
    })),
    riskDiffs: comp.alignedRisks
      .filter((r) => comp.cells.length === 1 ? r.anyTriggered : r.hasDiff)
      .slice(0, 60)
      .map((r) => ({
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
              summary: truncateText(v.finding?.summary, 180),
              evidence: truncateText(v.finding?.evidence, MAX_EVIDENCE_CHARS),
              disputeCount: v.disputes.length,
            },
          ]),
        ),
      })),
    totalRisks: comp.alignedRisks.length,
    totalDiffRisks: comp.alignedRisks.filter((r) => r.hasDiff).length,
  };
}

function compactLivePayload(live: LiveSnapshotResponse): Record<string, unknown> {
  return {
    updatedAt: live.updatedAt,
    hostSlots: live.hostSlots,
    warnings: live.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
    activeEvals: live.activeEvals.slice(0, 10).map((ev) => ({
      evalId: ev.evalId,
      evalDir: ev.evalDir,
      pids: ev.pids.slice(0, 8),
      status: {
        evalStatus: ev.status.evalStatus,
        caseId: ev.status.caseId,
        expectedCells: ev.status.expectedCells,
        completedCells: ev.status.completedCells,
        cells: ev.status.cells.slice(0, 12),
        judging: ev.status.judging.slice(0, 8),
        logTail: ev.status.logTail.slice(-10).map((l) => truncateText(l, 200)),
      },
    })),
  };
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
        `- \`${c.profileName || c.model || c.harness}\` @ \`${c.flow}${c.flowVersion ? `@${c.flowVersion}` : ""}\` (${c.caseId}, ${c.judgingScheme}): **${score}** (${c.judgeCount}j, checks ${c.allChecksPassed ? "PASS" : "FAIL"})`,
      );
    }
  }
  return lines.join("\n");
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
    lines.push(
      `| ${s.profileName || s.model || s.harness} | ${s.flow}${s.flowVersion ? `@${s.flowVersion}` : ""} | ${s.meanCombined?.toFixed(1) ?? "—"} | ${s.meanOutcome?.toFixed(1) ?? "—"} | ${s.meanFlow?.toFixed(1) ?? "—"} | ${uncached} | ${s.durationSec.toFixed(0)}s | ${s.allChecksPassed ? "PASS" : "FAIL"} |`,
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
      `| ${r.caseId} | ${r.modelGroup} | ${r.flowLabel} | ${r.samples} | ${score} | ${unc} | ${dur} | ${r.checksPassCount}/${r.samples} | ${risks} |`,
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
          domain: DD_EVAL_CLAUDE_DOMAIN,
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
              domain: DD_EVAL_CLAUDE_DOMAIN,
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
    "com.google.antigravity/ui": {
      entrypoints: [
        { type: "aux_pane", title: "dd-eval Live", hideFloatingComposer: true },
        { type: "global", title: "dd-eval" },
      ],
    },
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
    flows: facets.flows.slice(0, 60),
    judgingSchemes: facets.judgingSchemes.slice(0, 20),
    riskIds: facets.riskIds.slice(0, 60),
  });

  const buildConsoleSnapshot = (args: { caseId?: string; tier?: string; cellKeys?: string[] }) => {
    const live = explorer.getLiveSnapshot();
    const cat = explorer.getCatalog({ rescan: false });
    const filtered = filterCatalogRows(cat.cells, {
      caseId: args.caseId,
      tier: args.tier,
      limit: MAX_CATALOG_ITEMS,
    });
    return {
      live: compactLivePayload(live),
      catalog: {
        resultsDir: cat.resultsDir,
        scannedAt: cat.scannedAt,
        totalCells: cat.totalCells,
        facets: capFacets(cat.facets),
        cells: filtered,
        warnings: cat.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
      },
      selectedKeys: args.cellKeys ?? [],
      browserUrl: browserServer?.url ?? null,
      cliHint: "dd-eval ui",
      rawLive: live,
      rawFiltered: filtered,
      rawTotal: cat.totalCells,
    };
  };

  // 1. Primary console entrypoint (ALL args optional)
  server.registerTool(
    "dd_eval_console",
    {
      title: "dd-eval Explorer",
      description:
        "Open the dd-eval live monitor and benchmark explorer showing active runs, host slots, catalog results, and quick comparison.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({
        caseId: z.string().min(1).optional().describe("Optional case ID filter"),
        tier: z.string().min(1).optional().describe("Optional tier filter (L1-L5)"),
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
        flow: z.string().min(1).optional(),
        judgingScheme: z.string().min(1).optional(),
        riskId: z.string().min(1).optional().describe("Filter runs where this risk ID triggered"),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      _meta: uiMetaInline,
    },
    async (args) => {
      try {
        const live = explorer.getLiveSnapshot();
        const cat = explorer.getCatalog({ rescan: false, riskId: args.riskId, riskStatus: args.riskId ? "triggered" : undefined });
        const cells = filterCatalogRows(cat.cells, {
          tier: args.tier,
          caseId: args.caseId,
          model: args.model,
          flow: args.flow,
          judgingScheme: args.judgingScheme,
          limit: args.limit ?? 30,
        });
        return {
          content: [{ type: "text", text: formatConsoleMarkdown(live, cells, cat.totalCells, browserServer?.url ?? null) }],
          structuredContent: {
            live: compactLivePayload(live),
            catalog: {
              resultsDir: cat.resultsDir,
              scannedAt: cat.scannedAt,
              totalCells: cat.totalCells,
              facets: capFacets(cat.facets),
              cells,
              warnings: cat.warnings.slice(0, 8).map((w) => truncateText(w, 200)),
            },
            browserUrl: browserServer?.url ?? null,
            cliHint: "dd-eval ui",
          } as Record<string, unknown>,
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
          structuredContent: {
            comparison: compactComparisonPayload(comp),
            browserUrl: browserServer?.url ?? null,
            cliHint: "dd-eval ui",
          } as Record<string, unknown>,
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
        rescan: z.boolean().optional(),
      }),
      _meta: appOnlyMeta,
    },
    async (args) => {
      try {
        if (args.rescan) explorer.getCatalog({ rescan: true });
        const snap = buildConsoleSnapshot({ caseId: args.caseId, tier: args.tier });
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
          structuredContent: {
            comparison: compactComparisonPayload(comp),
            browserUrl: browserServer?.url ?? null,
          } as Record<string, unknown>,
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
