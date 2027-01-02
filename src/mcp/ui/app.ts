import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface EvalEventItem {
  timestamp: string;
  evalId?: string;
  type: string;
  cellId?: string;
  judge?: string;
  message?: string;
}

interface JudgeProgressItem {
  judgeSlug: string;
  cachedCells: number;
  expectedCells: number;
  reportReady: boolean;
}

interface AccountWindowItem {
  usedPercent: number;
  resetAt: string | null;
}

interface AccountPublicItem {
  id: string;
  adapter: string;
  label: string;
  enabled: boolean;
  cooldownUntil: string | null;
  overageDetected: boolean;
  quota: {
    status: string;
    primaryWindow?: AccountWindowItem | null;
    secondaryWindow?: AccountWindowItem | null;
    monthlyWindow?: AccountWindowItem | null;
    message?: string;
  } | null;
}

interface CellAccountTelemetryItem {
  accountsUsed: string[];
  accountSwitches: number;
  quotaWaitCount: number;
  quotaWaitSec: number;
}

interface LiveCellItem {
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

interface LivePayload {
  updatedAt: string;
  hostSlots: { activeCellSlots: number; activeJudgeSlots: number };
  accounts?: AccountPublicItem[];
  activeEvals: Array<{
    evalId: string;
    evalDir: string;
    pids: number[];
    command?: string | null;
    startedAt?: string | null;
    elapsedSec?: number | null;
    status: {
      evalStatus: string;
      caseId: string | null;
      expectedCells: number;
      completedCells: number;
      cells: LiveCellItem[];
      judging?: JudgeProgressItem[];
      recentEvents?: EvalEventItem[];
      logTail: string[];
    };
  }>;
  warnings: string[];
}

interface LiveCellDetailSummary {
  cellId: string;
  label: string;
  harness: string | null;
  model: string | null;
  effort: string | null;
  modelRevision: string | null;
  profileName: string | null;
  flow: string | null;
  stage: string | null;
  runStatus: string;
  worksDone: number;
  worksRunning: number;
  worksPending: number;
  worksFailed: number;
  worksWaitingQuota?: number;
  quotaResumeAfter?: string | null;
  accountTelemetry?: CellAccountTelemetryItem | null;
  repairRounds: number;
  checksPassed: number;
  checksTotal: number;
  durationSec: number | null;
  tokensTotal: number | null;
  tokensInput: number | null;
  tokensCached: number | null;
  tokensUncached: number | null;
  tokensOutput: number | null;
  cacheHitPct: number | null;
  error?: string;
}

interface LiveCellDetailPayload {
  updatedAt: string;
  evalId: string | null;
  evalDir: string;
  command: string | null;
  evalStatus: string;
  caseId: string | null;
  tier: string | null;
  pids: number[];
  startedAt: string | null;
  elapsedSec: number | null;
  expectedCells: number;
  completedCells: number;
  cellId: string | null;
  cell: LiveCellDetailSummary | null;
  allCells: LiveCellItem[];
  stages: StageItem[];
  activeWorks: WorkItem[];
  checks: DetailCheck[];
  judging: JudgeProgressItem[];
  recentEvents: EvalEventItem[];
  artifacts: ArtifactEntry[];
  logTail: string[];
  warnings: string[];
}

interface JudgeScore {
  judge: string;
  judgeEffort: string | null;
  combinedScore: number;
  outcomeScore: number;
  flowScore: number;
  allEssentialPassed: boolean;
  judgeFailed: boolean;
}

interface CatalogCell {
  key: string;
  evalId: string;
  cellId: string;
  caseId: string;
  tier: string | null;
  profileName: string | null;
  model: string | null;
  resolvedModel: string | null;
  modelGroup: string;
  effort: string | null;
  modelRevision: string | null;
  harness: string;
  flow: string;
  flowVersion: string | null;
  flowCommit?: string | null;
  judgingScheme: string;
  auditor?: string | null;
  createdAt?: string;
  judgeCount: number;
  meanCombined: number | null;
  meanOutcome: number | null;
  meanFlow: number | null;
  minCombined?: number | null;
  maxCombined?: number | null;
  judgeSpread?: number | null;
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
  totalWorks?: number;
  repairRounds?: number;
  durationSec: number;
  tokensTotal?: number | null;
  tokensUncached: number | null;
  cacheHitPct?: number | null;
  judges?: JudgeScore[];
  riskSummary?: { criticalTriggered: number; materialTriggered: number; strongTriggered: number } | null;
}

interface CatalogPayload {
  totalCells: number;
  matchedCells?: number;
  facets: {
    tiers: string[];
    cases: string[];
    models: string[];
    harnesses?: string[];
    flows: string[];
    judgingSchemes: string[];
    riskIds?: string[];
  };
  cells: CatalogCell[];
  warnings: string[];
}

interface WorkItem {
  seq: number;
  slug: string;
  stageId?: string;
  status: string;
  outcome: string | null;
  repairRound: number;
  model: string | null;
  effort?: string | null;
  durationMs: number;
  tokensUncached: number | null;
  error: string | null;
}

interface StageItem {
  stageId: string;
  visits: number;
  durationMs: number;
  workCount: number;
  worksDone?: number;
  worksFailed?: number;
  repairRounds: number;
  models?: string[];
  harnesses?: string[];
  tokensTotal: number | null;
  tokensUncached: number | null;
  cacheHitPct: number | null;
  works?: WorkItem[];
}

interface DetailDefect {
  stage: string;
  judge: string;
  severity: string;
  attribution: string;
  message: string;
  evidence: string;
}

interface DetailRisk {
  id: string;
  domain: string;
  domainTitle: string;
  catalogSeverity: string;
  title: string;
  status: string;
  severity: string;
  effectiveSeverity: string | null;
  stagesAffected: string[];
  summary: string;
  evidence: string;
  disputes: Array<{ judge: string; stage: string; reason: string }>;
}

interface DetailCheck {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  outputTail: string;
}

interface ArtifactEntry {
  relPath: string;
  kind: string;
  label: string;
  sizeBytes: number;
}

interface CellDetailPayload {
  summary: CatalogCell;
  accountTelemetry?: CellAccountTelemetryItem | null;
  stages: StageItem[];
  criticalDefects: DetailDefect[];
  stageSummaries: Array<{ stage: string; judge: string; summary: string }>;
  risks: DetailRisk[];
  totalRisks: number;
  checks: DetailCheck[];
  artifacts: ArtifactEntry[];
  warnings: string[];
}

interface CompactComparison {
  cellKeys: string[];
  sameCase: boolean;
  caseIds: string[];
  alignedStages: string[];
  cells: Array<{
    summary: CatalogCell;
    stages: StageItem[];
    checksPassed: number;
    checksTotal: number;
    criticalDefects?: DetailDefect[];
  }>;
  riskDiffs: Array<{
    id: string;
    domain: string;
    catalogSeverity: string;
    title: string;
    hasDiff: boolean;
    anyTriggered: boolean;
    byCell: Record<string, { status: string; severity?: string | null; effectiveSeverity: string | null; summary: string; evidence: string; disputeCount: number }>;
  }>;
  totalRisks: number;
  totalDiffRisks: number;
  warnings: string[];
}

interface ArtifactReadResult {
  cellKey: string;
  relPath: string;
  sizeBytes: number;
  truncated: boolean;
  content: string;
}

interface ToolSnapshot {
  live?: LivePayload;
  liveDetail?: LiveCellDetailPayload;
  catalog?: CatalogPayload;
  comparison?: CompactComparison;
  detail?: CellDetailPayload;
  selectedKeys?: string[];
  browserUrl?: string | null;
  cliHint?: string;
}

const state = {
  tab: "live" as "live" | "live-detail" | "results" | "detail" | "compare",
  detailSubtab: "summary" as "summary" | "stages" | "risks" | "files",
  liveSubtab: "overview" as "overview" | "stages" | "files" | "logs",
  initialTabChosen: false,
  live: null as LivePayload | null,
  liveDetail: null as LiveCellDetailPayload | null,
  liveEvalDir: "",
  liveCellId: "",
  loadingLiveDetail: false,
  expandedLiveStages: new Set<string>(),
  expandedLiveChecks: new Set<string>(),
  liveArtifactPath: "",
  liveArtifactData: null as ArtifactReadResult | { error: string } | null,
  loadingLiveArtifact: false,
  catalog: null as CatalogPayload | null,
  comparison: null as CompactComparison | null,
  detail: null as CellDetailPayload | null,
  detailKey: "",
  loadingDetail: false,
  selectedKeys: [] as string[],
  // Results filters
  filterSearch: "",
  filterTier: "",
  filterCase: "",
  filterFlow: "",
  filterModel: "",
  filterHarness: "",
  filterScheme: "",
  filterRiskId: "",
  // Detail interactive state
  expandedStages: new Set<string>(),
  expandedRisks: new Set<string>(),
  expandedChecks: new Set<string>(),
  detailRiskTriggeredOnly: true,
  detailRiskDomain: "",
  artifactPath: "",
  artifactData: null as ArtifactReadResult | { error: string } | null,
  loadingArtifact: false,
  // Compare interactive state
  expandedCompareRisks: new Set<string>(),
  browserUrl: null as string | null,
  statusMsg: "",
  errorMsg: "",
  pollSeq: 0,
  liveDetailSeq: 0,
  liveArtifactSeq: 0,
  livePollPaused: false,
  compareSeq: 0,
  detailSeq: 0,
  artifactSeq: 0,
  navSeq: 0,
  searchTimer: null as number | null,
  pollTimer: null as number | null,
  connected: false,
  initialResultReceived: false,
  initialStarted: false,
  initialTimer: null as number | null,
};

const app = new App({ name: "dd-eval Explorer", version: "3.0.0-alpha.1" }, {});

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | undefined>,
  ...children: Array<Node | string | number | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (k === "className") node.className = String(v);
      else if (k === "text") node.textContent = String(v);
      else if (k === "checked" && node instanceof HTMLInputElement) node.checked = Boolean(v);
      else if (k === "disabled" && (node instanceof HTMLButtonElement || node instanceof HTMLInputElement)) node.disabled = Boolean(v);
      else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
  }
  for (const ch of children) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === "string" || typeof ch === "number" ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

function fmtTok(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtDur(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec >= 3600) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  if (sec >= 60) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  return `${Math.round(sec)}s`;
}

function shortLabel(c: CatalogCell): string {
  return c.profileName || c.model || c.harness;
}

function formatExactModel(c: CatalogCell): string {
  const parts: string[] = [];
  const short = shortLabel(c);
  if (c.resolvedModel && c.resolvedModel !== c.model) {
    parts.push(`${c.resolvedModel}${c.model ? ` (req: ${c.model})` : ""}`);
  } else if (c.model && c.model !== short) {
    parts.push(c.model);
  }
  if (c.modelRevision) parts.push(`rev ${c.modelRevision}`);
  if (c.effort) parts.push(`effort: ${c.effort}`);
  return parts.join(" · ");
}

function flowLabel(c: CatalogCell): string {
  return c.flowVersion ? `${c.flow}@${c.flowVersion}` : c.flow;
}

function hasActiveFilters(): boolean {
  return Boolean(
    state.filterSearch.trim() ||
      state.filterTier ||
      state.filterCase ||
      state.filterFlow ||
      state.filterModel ||
      state.filterHarness ||
      state.filterScheme ||
      state.filterRiskId,
  );
}

function buildFilterArgs(): Record<string, string> {
  const args: Record<string, string> = {};
  if (state.filterCase) args.caseId = state.filterCase;
  if (state.filterTier) args.tier = state.filterTier;
  if (state.filterFlow) args.flow = state.filterFlow;
  if (state.filterModel) args.model = state.filterModel;
  if (state.filterHarness) args.harness = state.filterHarness;
  if (state.filterScheme) args.judgingScheme = state.filterScheme;
  if (state.filterRiskId) args.riskId = state.filterRiskId;
  if (state.filterSearch.trim()) args.search = state.filterSearch.trim();
  return args;
}

function ingestSnapshot(data: ToolSnapshot | undefined): void {
  if (!data) return;
  if (data.live) state.live = data.live;
  if (data.catalog) state.catalog = data.catalog;
  if (data.comparison) {
    state.comparison = data.comparison;
    state.selectedKeys = data.comparison.cellKeys.slice(0, 4);
    state.tab = "compare";
  } else if (data.selectedKeys && data.selectedKeys.length > 0) {
    state.selectedKeys = data.selectedKeys.slice(0, 4);
  }
  if (data.browserUrl) state.browserUrl = data.browserUrl;
  if (!state.initialTabChosen && data.live) {
    state.initialTabChosen = true;
    if (data.live.activeEvals.length === 0 && !data.comparison && state.tab === "live") {
      state.tab = "results";
    }
  }
  render();
}

function extractToolErrorText(
  res: { isError?: boolean; content?: Array<{ type: string; text?: string }> },
  fallback: string,
): string | null {
  if (!res.isError) return null;
  return res.content?.find((b) => b.type === "text")?.text ?? fallback;
}

function clearSearchDebounce(): void {
  if (state.searchTimer !== null) {
    window.clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }
}

async function pollNow(rescan = false): Promise<void> {
  if (!state.connected) return;
  clearSearchDebounce();
  const seq = ++state.pollSeq;
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_poll",
      arguments: { ...buildFilterArgs(), ...(rescan ? { rescan: true } : {}) },
    });
    if (seq !== state.pollSeq) return;
    const errText = extractToolErrorText(res, "Failed polling dd-eval");
    if (errText) {
      state.errorMsg = errText;
      render();
      return;
    }
    if (res.structuredContent) {
      const sc = res.structuredContent as unknown as ToolSnapshot;
      if (!state.initialTabChosen && state.navSeq === 0 && sc.live) {
        state.initialTabChosen = true;
        if (sc.live.activeEvals.length === 0 && state.tab === "live") state.tab = "results";
      }
      if (sc.live) state.live = sc.live;
      if (sc.catalog) state.catalog = sc.catalog;
      if (sc.browserUrl) state.browserUrl = sc.browserUrl;
    }
    state.errorMsg = "";
    render();
  } catch (err) {
    if (seq !== state.pollSeq) return;
    state.errorMsg = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function openLiveDetail(evalDir: string, cellId?: string): Promise<void> {
  if (!state.connected) return;
  const targetCell = cellId ?? "";
  if (state.tab === "live-detail" && state.liveEvalDir === evalDir && state.liveCellId === targetCell && state.liveDetail) {
    return;
  }
  const changingEval = state.liveEvalDir !== evalDir;
  const changingCell = changingEval || targetCell !== state.liveCellId;
  state.navSeq += 1;
  state.liveArtifactSeq += 1;
  state.loadingLiveArtifact = false;
  state.livePollPaused = false;
  state.liveEvalDir = evalDir;
  state.liveCellId = targetCell;
  state.tab = "live-detail";
  if (changingCell) {
    if (changingEval) state.liveSubtab = "overview";
    state.liveDetail = null;
    state.expandedLiveStages.clear();
    state.expandedLiveChecks.clear();
    state.liveArtifactPath = "";
    state.liveArtifactData = null;
  }
  state.loadingLiveDetail = true;
  state.errorMsg = "";
  render();
  await fetchLiveDetail(true);
}

function fmtTimeSafe(raw?: string | null): string {
  if (!raw) return "—";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleTimeString();
}

async function fetchLiveDetail(autoExpandActive: boolean): Promise<void> {
  if (!state.connected || !state.liveEvalDir || state.tab !== "live-detail") return;
  const seq = ++state.liveDetailSeq;
  try {
    const args: Record<string, string> = { evalDir: state.liveEvalDir };
    if (state.liveCellId) args.cellId = state.liveCellId;
    const res = await app.callServerTool({
      name: "dd_eval_ui_live_detail",
      arguments: args,
    });
    if (seq !== state.liveDetailSeq || state.tab !== "live-detail") return;
    const errText = extractToolErrorText(res, "Failed loading live eval detail");
    if (errText) {
      state.errorMsg = errText;
      if (/\b(403|404)\b|not found|escapes|symlink|Invalid/i.test(errText)) {
        state.livePollPaused = true;
      }
      return;
    }
    state.livePollPaused = false;
    const sc = res.structuredContent as unknown as ToolSnapshot | undefined;
    if (sc?.liveDetail) {
      state.liveDetail = sc.liveDetail;
      if (sc.liveDetail.cellId) state.liveCellId = sc.liveDetail.cellId;
      if (autoExpandActive && state.expandedLiveStages.size === 0) {
        const activeStage = sc.liveDetail.cell?.stage;
        if (activeStage && sc.liveDetail.stages.some((st) => st.stageId === activeStage)) {
          state.expandedLiveStages.add(activeStage);
        } else if (sc.liveDetail.stages.length > 0) {
          state.expandedLiveStages.add(sc.liveDetail.stages[sc.liveDetail.stages.length - 1]!.stageId);
        }
      }
    }
    if (sc?.browserUrl) state.browserUrl = sc.browserUrl;
    state.errorMsg = "";
  } catch (err) {
    if (seq !== state.liveDetailSeq || state.tab !== "live-detail") return;
    const msg = err instanceof Error ? err.message : String(err);
    state.errorMsg = msg;
    if (/\b(403|404)\b|not found|escapes|symlink|Invalid/i.test(msg)) {
      state.livePollPaused = true;
    }
  } finally {
    if (seq === state.liveDetailSeq && state.tab === "live-detail") {
      state.loadingLiveDetail = false;
      render();
    }
  }
}

async function loadLiveArtifact(relPath: string): Promise<void> {
  if (!state.connected || !state.liveEvalDir || !relPath) return;
  state.liveArtifactPath = relPath;
  state.liveArtifactData = null;
  state.loadingLiveArtifact = true;
  render();

  const seq = ++state.liveArtifactSeq;
  try {
    const args: Record<string, string> = { evalDir: state.liveEvalDir, relPath };
    if (relPath !== "__eval__/eval.log" && state.liveCellId) args.cellId = state.liveCellId;
    const res = await app.callServerTool({
      name: "dd_eval_ui_read_live_artifact",
      arguments: args,
    });
    if (seq !== state.liveArtifactSeq) return;
    if (res.isError) {
      const msg = res.content?.find((b) => b.type === "text")?.text ?? "Failed reading live artifact";
      state.liveArtifactData = { error: msg };
    } else if (res.structuredContent) {
      state.liveArtifactData = res.structuredContent as unknown as ArtifactReadResult;
    }
  } catch (err) {
    if (seq !== state.liveArtifactSeq) return;
    state.liveArtifactData = { error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (seq === state.liveArtifactSeq) {
      state.loadingLiveArtifact = false;
      render();
    }
  }
}

async function openCellDetail(cellKey: string): Promise<void> {
  if (!state.connected) return;
  state.navSeq += 1;
  state.artifactSeq += 1;
  state.loadingArtifact = false;
  state.detailKey = cellKey;
  state.tab = "detail";
  state.detailSubtab = "summary";
  state.loadingDetail = true;
  state.detail = null;
  state.artifactPath = "";
  state.artifactData = null;
  state.expandedStages.clear();
  state.expandedRisks.clear();
  state.expandedChecks.clear();
  state.detailRiskDomain = "";
  state.errorMsg = "";
  render();

  const seq = ++state.detailSeq;
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_cell_detail",
      arguments: { cellKey },
    });
    if (seq !== state.detailSeq) return;
    const errText = extractToolErrorText(res, "Failed loading eval detail");
    if (errText) {
      state.errorMsg = errText;
      return;
    }
    const sc = res.structuredContent as unknown as ToolSnapshot | undefined;
    if (sc?.detail) {
      state.detail = sc.detail;
      const anyTrig = sc.detail.risks.some((r) => r.status === "triggered");
      state.detailRiskTriggeredOnly = anyTrig;
    }
    if (sc?.browserUrl) state.browserUrl = sc.browserUrl;
    state.errorMsg = "";
  } catch (err) {
    if (seq !== state.detailSeq) return;
    state.errorMsg = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === state.detailSeq) {
      state.loadingDetail = false;
      render();
    }
  }
}

async function loadArtifact(relPath: string): Promise<void> {
  if (!state.connected || !state.detailKey || !relPath) return;
  state.artifactPath = relPath;
  state.artifactData = null;
  state.loadingArtifact = true;
  render();

  const seq = ++state.artifactSeq;
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_read_artifact",
      arguments: { cellKey: state.detailKey, relPath },
    });
    if (seq !== state.artifactSeq) return;
    if (res.isError) {
      const msg = res.content?.find((b) => b.type === "text")?.text ?? "Failed reading artifact";
      state.artifactData = { error: msg };
    } else if (res.structuredContent) {
      state.artifactData = res.structuredContent as unknown as ArtifactReadResult;
    }
  } catch (err) {
    if (seq !== state.artifactSeq) return;
    state.artifactData = { error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (seq === state.artifactSeq) {
      state.loadingArtifact = false;
      render();
    }
  }
}

async function runCompare(): Promise<void> {
  if (!state.connected || state.selectedKeys.length === 0) return;
  const seq = ++state.compareSeq;
  const navAtStart = state.navSeq;
  state.statusMsg = "Comparing…";
  render();
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_compare",
      arguments: { cellKeys: state.selectedKeys.slice(0, 4) },
    });
    if (seq !== state.compareSeq) return;
    const errText = extractToolErrorText(res, "Failed comparing runs");
    if (errText) {
      state.statusMsg = "";
      state.errorMsg = errText;
      render();
      return;
    }
    const sc = res.structuredContent as unknown as ToolSnapshot | undefined;
    if (sc?.comparison) state.comparison = sc.comparison;
    if (sc?.browserUrl) state.browserUrl = sc.browserUrl;
    if (state.navSeq === navAtStart) state.tab = "compare";
    state.statusMsg = "";
    state.errorMsg = "";
    render();
  } catch (err) {
    if (seq !== state.compareSeq) return;
    state.statusMsg = "";
    state.errorMsg = err instanceof Error ? err.message : String(err);
    render();
  }
}

function isSafeLocalBrowserUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" && u.hostname === "127.0.0.1" && Boolean(u.port);
  } catch {
    return false;
  }
}

async function openFullBrowser(keys?: string[], tab?: string, liveEval?: string, liveCell?: string): Promise<void> {
  if (!state.connected) return;
  state.statusMsg = "Starting browser…";
  render();
  try {
    const args: Record<string, unknown> = {
      cellKeys: keys ?? (state.tab === "detail" && state.detailKey ? [state.detailKey] : state.selectedKeys),
      tab: tab ?? (state.tab === "live" || state.tab === "live-detail" ? "live" : "overview"),
    };
    if (liveEval) args.liveEval = liveEval;
    if (liveCell) args.liveCell = liveCell;
    const res = await app.callServerTool({
      name: "dd_eval_ui_open_browser",
      arguments: args,
    });
    const errText = extractToolErrorText(res, "Failed starting local browser");
    if (errText) {
      state.statusMsg = "";
      state.errorMsg = errText;
      render();
      return;
    }
    const sc = res.structuredContent as unknown as { url?: string } | undefined;
    if (sc?.url && isSafeLocalBrowserUrl(sc.url)) {
      state.browserUrl = sc.url;
      state.statusMsg = `Browser: ${sc.url}`;
      const caps = app.getHostCapabilities();
      if (caps?.openLinks) {
        try {
          await app.openLink({ url: sc.url });
        } catch {
          state.statusMsg = `Open manually: ${sc.url}`;
        }
      }
    } else {
      state.statusMsg = "Run `dd-eval ui` in terminal.";
    }
    render();
  } catch (err) {
    state.statusMsg = "";
    state.errorMsg = err instanceof Error ? err.message : String(err);
    render();
  }
}

function makeSelect(
  placeholder: string,
  options: string[],
  current: string,
  onChange: (val: string) => void,
): HTMLSelectElement {
  const sel = el("select", {}, el("option", { value: "", text: placeholder })) as HTMLSelectElement;
  for (const val of options) {
    const o = el("option", { value: val, text: val }) as HTMLOptionElement;
    if (val === current) o.selected = true;
    sel.appendChild(o);
  }
  if (current && !options.includes(current)) {
    const extra = el("option", { value: current, text: current }) as HTMLOptionElement;
    extra.selected = true;
    sel.appendChild(extra);
  }
  sel.addEventListener("change", () => onChange(sel.value));
  return sel;
}

function riskStatusBadge(status: string, sev: string | null, effSev: string | null): HTMLElement {
  if (status === "triggered") {
    const active = effSev ?? sev ?? "material";
    const cls = active === "critical" ? "bad" : active === "material" ? "warn" : "info";
    const label = effSev && sev && effSev !== sev ? `TRIG ${sev}→${effSev}` : `TRIG ${active}`;
    return el("span", { className: `pill ${cls}`, text: label });
  }
  if (status === "mitigated") return el("span", { className: "pill ok", text: "MITIGATED" });
  if (status === "not_applicable") return el("span", { className: "pill", text: "N/A" });
  return el("span", { className: "pill warn", text: status === "missing" ? "—" : "N/E" });
}

function runStatusPill(status: string): HTMLElement {
  const cls =
    status === "completed" || status === "done"
      ? "ok"
      : status === "running" || status === "waiting_children"
        ? "info"
        : status === "failed" || status === "interrupted"
          ? "bad"
          : "warn";
  return el("span", { className: `pill ${cls}`, text: status });
}

function formatLiveCellModel(c: { profileName?: string | null; model?: string | null; effort?: string | null; modelRevision?: string | null; harness?: string | null }): string {
  const parts: string[] = [];
  const head = c.profileName || c.model || c.harness || "";
  if (c.model && c.model !== head) parts.push(c.model);
  if (c.modelRevision) parts.push(`rev ${c.modelRevision}`);
  if (c.effort) parts.push(`effort: ${c.effort}`);
  return parts.join(" · ");
}

function formatAccountWin(label: string, win?: AccountWindowItem | null): string | null {
  if (!win || typeof win.usedPercent !== "number" || !Number.isFinite(win.usedPercent)) return null;
  return `${label} ${Math.max(0, Math.min(100, Math.round(win.usedPercent)))}%`;
}

function renderQuotaStrip(accounts: AccountPublicItem[] | undefined): HTMLElement | null {
  if (!accounts || accounts.length === 0) return null;
  return el(
    "div",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el("span", { text: `Quotas (${accounts.length}, read-only)` }),
      el("span", { className: "muted mono", text: "~/.dd-flow" }),
    ),
    el(
      "div",
      { className: "row", style: "gap: 6px; flex-wrap: wrap;" },
      ...accounts.map((a) => {
        const st = a.enabled ? (a.quota?.status ?? "unknown") : "disabled";
        const cls = !a.enabled
          ? ""
          : a.overageDetected || st === "exhausted" || st === "auth_error" || st === "overage_blocked"
            ? "bad"
            : st === "soft_limited"
              ? "warn"
              : st === "ok"
                ? "ok"
                : "";
        const wins = [
          formatAccountWin("5h", a.quota?.primaryWindow),
          formatAccountWin("wk", a.quota?.secondaryWindow),
          formatAccountWin("mo", a.quota?.monthlyWindow),
        ]
          .filter(Boolean)
          .join(" · ");
        return el(
          "span",
          { className: `pill ${cls}`, title: a.cooldownUntil ? `cooldown until ${a.cooldownUntil}` : (a.quota?.message ?? a.adapter) },
          `${a.label}: ${st}${a.overageDetected ? " OVERAGE" : ""}${wins ? ` · ${wins}` : ""}${a.cooldownUntil ? ` · cd ${fmtTimeSafe(a.cooldownUntil)}` : ""}`,
        );
      }),
    ),
  );
}

function renderLive(): HTMLElement {
  const live = state.live;
  if (!live) return el("div", { className: "card empty", text: "Waiting for host slot snapshot…" });
  const hs = live.hostSlots;
  const nodes: HTMLElement[] = [
    el(
      "div",
      { className: "card" },
      el(
        "div",
        { className: "card-head" },
        el(
          "div",
          { className: "row", style: "gap: 6px;" },
          el("span", { text: `Host Slots: ${hs.activeCellSlots} cell · ${hs.activeJudgeSlots} judge` }),
          el("span", { className: "pill info", text: "auto 6s" }),
        ),
        el("span", { className: "muted num", text: new Date(live.updatedAt).toLocaleTimeString() }),
      ),
    ),
  ];
  const quotaStrip = renderQuotaStrip(live.accounts);
  if (quotaStrip) nodes.push(quotaStrip);
  for (const w of live.warnings) nodes.push(el("div", { className: "banner", text: w }));
  if (live.activeEvals.length === 0) {
    nodes.push(el("div", { className: "card empty", text: "No active dd-eval runs right now. Switch to Results to browse completed evals." }));
  } else {
    for (const ev of live.activeEvals) {
      const viewEvalBtn = el("button", { className: "btn primary sm", type: "button", text: "View Eval" });
      viewEvalBtn.addEventListener("click", () => void openLiveDetail(ev.evalDir));
      const metaParts = [
        ev.elapsedSec != null ? fmtDur(ev.elapsedSec) : null,
        ev.pids.length > 0 ? `pid ${ev.pids.join(",")}` : null,
        ev.evalId,
      ].filter(Boolean);
      nodes.push(
        el(
          "div",
          { className: "card" },
          el(
            "div",
            { className: "card-head" },
            el(
              "div",
              { className: "row", style: "gap: 4px; flex-wrap: wrap;" },
              ev.command ? el("span", { className: "pill info", text: ev.command }) : null,
              el("span", { className: "mono", style: "font-weight: 700;", text: ev.status.caseId ?? ev.evalId }),
              el("span", { className: `pill ${ev.status.evalStatus === "running" ? "info" : ev.status.evalStatus === "completed" ? "ok" : "warn"}`, text: `${ev.status.evalStatus} (${ev.status.completedCells}/${ev.status.expectedCells})` }),
            ),
            viewEvalBtn,
          ),
          el("div", { className: "muted mono", text: metaParts.join(" · ") }),
          ev.status.cells.length > 0
            ? el(
                "div",
                { className: "table-wrap" },
                el(
                  "table",
                  {},
                  el("thead", {}, el("tr", {}, el("th", { text: "Cell" }), el("th", { text: "Stage" }), el("th", { text: "Works" }), el("th", { text: "Checks" }), el("th", { text: "" }))),
                  el(
                    "tbody",
                    {},
                    ...ev.status.cells.map((c) => {
                      const btn = el("button", { className: "btn sm", type: "button", text: "View" });
                      btn.addEventListener("click", (e) => {
                        e.stopPropagation();
                        void openLiveDetail(ev.evalDir, c.cellId);
                      });
                      const modelLine = formatLiveCellModel(c);
                      const tr = el(
                        "tr",
                        { className: "clickable" },
                        el(
                          "td",
                          {},
                          el(
                            "div",
                            { className: "row", style: "gap: 4px;" },
                            el("span", { style: "font-weight: 600;", text: c.profileName || c.label }),
                            c.flow ? el("span", { className: "pill", text: c.flow }) : null,
                            runStatusPill(c.runStatus),
                          ),
                          modelLine ? el("div", { className: "muted mono", text: modelLine }) : null,
                          c.worksWaitingQuota || c.quotaResumeAfter || c.accountSwitches
                            ? el("div", {
                                className: "muted mono",
                                style: "font-size: 10px;",
                                text: [
                                  c.worksWaitingQuota ? `waiting_quota: ${c.worksWaitingQuota}` : null,
                                  c.quotaResumeAfter ? `until ${fmtTimeSafe(c.quotaResumeAfter)}` : null,
                                  c.accountSwitches ? `${c.accountSwitches} switch(es)` : null,
                                  c.activeAccounts?.length ? `acct: ${c.activeAccounts.join(",")}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · "),
                              })
                            : null,
                          c.activeWorkSlugs && c.activeWorkSlugs.length > 0
                            ? el("div", { className: "muted mono", style: "font-size: 10px;", text: `▶ ${c.activeWorkSlugs.join(", ")}` })
                            : null,
                        ),
                        el("td", { className: "mono", text: c.stage ?? "—" }),
                        el("td", { className: "num", text: `${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}` }),
                        el("td", { className: "num", text: c.checksTotal > 0 ? `${c.checksPassed}/${c.checksTotal}` : "—" }),
                        el("td", {}, btn),
                      );
                      tr.addEventListener("click", () => void openLiveDetail(ev.evalDir, c.cellId));
                      return tr;
                    }),
                  ),
                ),
              )
            : null,
          ev.status.judging && ev.status.judging.length > 0
            ? el(
                "div",
                { className: "row", style: "gap: 4px; flex-wrap: wrap;" },
                el("span", { className: "muted", text: "Judges:" }),
                ...ev.status.judging.map((j) =>
                  el("span", {
                    className: `pill ${j.reportReady ? "ok" : "info"}`,
                    text: `${j.judgeSlug}: ${j.reportReady ? "ready" : `${j.cachedCells}/${j.expectedCells}`}`,
                  }),
                ),
              )
            : null,
          ev.status.logTail.length > 0 ? el("pre", { className: "log", style: "max-height: 110px;", text: ev.status.logTail.slice(-6).join("\n") }) : null,
        ),
      );
    }
  }
  return el("div", { style: "display: flex; flex-direction: column; gap: 8px;" }, ...nodes);
}

function renderArtifactPreview(
  loading: boolean,
  data: ArtifactReadResult | { error: string } | null,
  emptyText: string,
): HTMLElement {
  if (loading) return el("div", { className: "muted", text: "Loading artifact preview…" });
  if (!data) return el("div", { className: "muted", text: emptyText });
  if ("error" in data) return el("div", { className: "banner", text: data.error });

  const art = data;
  const isDiff = art.relPath.endsWith(".patch") || art.relPath.endsWith(".diff");
  let contentNode: HTMLElement;
  if (isDiff) {
    const allLines = art.content.split("\n");
    const box = el("div", { className: "log", style: "max-height: 340px; overflow: auto; background: var(--bg-tertiary); border: 1px solid var(--border-secondary); border-radius: 6px; padding: 4px 0;" });
    for (const line of allLines.slice(0, 1200)) {
      const cls = line.startsWith("+") && !line.startsWith("+++")
        ? "diff-line add"
        : line.startsWith("-") && !line.startsWith("---")
          ? "diff-line del"
          : line.startsWith("@@")
            ? "diff-line hunk"
            : "diff-line";
      box.appendChild(el("div", { className: cls, text: line || " " }));
    }
    contentNode =
      allLines.length > 1200
        ? el("div", { style: "display: flex; flex-direction: column; gap: 4px;" }, el("div", { className: "banner", text: `Diff preview truncated at 1200 of ${allLines.length} lines. Open Full Browser for more.` }), box)
        : box;
  } else {
    contentNode = el("pre", { className: "log", style: "max-height: 340px;", text: art.content });
  }
  return el(
    "div",
    { style: "display: flex; flex-direction: column; gap: 5px;" },
    el("div", { className: "muted mono", text: `${art.relPath} (${art.sizeBytes.toLocaleString()} bytes${art.truncated ? ", truncated at 64 KiB" : ""})` }),
    contentNode,
  );
}

function renderLiveDetail(): HTMLElement {
  if (state.loadingLiveDetail && !state.liveDetail) {
    return el("div", { className: "card empty", text: "Loading live eval details…" });
  }
  const d = state.liveDetail;
  if (!d) return el("div", { className: "card empty", text: "Select an active eval from Live to inspect its progress." });

  const backBtn = el("button", { className: "btn sm", type: "button", text: "← Live" });
  backBtn.addEventListener("click", () => {
    state.navSeq += 1;
    state.liveDetailSeq += 1;
    state.liveArtifactSeq += 1;
    state.loadingLiveDetail = false;
    state.loadingLiveArtifact = false;
    state.errorMsg = "";
    state.tab = "live";
    render();
    void pollNow(false);
  });

  const refreshLiveBtn = el("button", { className: "btn sm", type: "button", text: "Refresh" });
  refreshLiveBtn.addEventListener("click", () => {
    state.livePollPaused = false;
    void fetchLiveDetail(false);
  });

  const openFullBtn = el("button", { className: "btn sm", type: "button", text: "Full Browser" });
  openFullBtn.addEventListener("click", () => void openFullBrowser([], "live", d.evalDir, d.cellId ?? undefined));

  const c = d.cell;
  const headerCard = el(
    "div",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el(
        "div",
        { className: "row", style: "gap: 4px; flex-wrap: wrap;" },
        backBtn,
        d.command ? el("span", { className: "pill info", text: d.command }) : null,
        el("span", { style: "font-size: 13px; font-weight: 700;", text: c?.profileName || c?.label || d.caseId || d.evalId || "Live Eval" }),
        el("span", { className: `pill ${d.evalStatus === "running" ? "info" : d.evalStatus === "completed" ? "ok" : "bad"}`, text: d.evalStatus === "running" ? "LIVE · auto 6s" : d.evalStatus }),
        d.tier ? el("span", { className: "pill", text: d.tier }) : null,
      ),
      el("div", { className: "row" }, refreshLiveBtn, openFullBtn),
    ),
    c
      ? el(
          "div",
          { className: "row", style: "gap: 4px; flex-wrap: wrap;" },
          c.harness ? el("span", { className: "pill info", text: c.harness }) : null,
          el("span", { className: "mono", style: "font-size: 11px;", text: `model: ${c.model ?? "(default)"}` }),
          c.modelRevision ? el("span", { className: "pill info", text: `rev ${c.modelRevision}` }) : null,
          c.effort ? el("span", { className: "pill", text: `effort: ${c.effort}` }) : null,
          c.flow ? el("span", { className: "pill", text: c.flow }) : null,
        )
      : null,
    el("div", {
      className: "muted mono",
      text: `${d.caseId ?? "—"} · ${d.evalId ?? d.evalDir} · ${d.completedCells}/${d.expectedCells} cells${d.pids.length > 0 ? ` · pid ${d.pids.join(",")}` : ""} · updated ${new Date(d.updatedAt).toLocaleTimeString()}`,
    }),
    d.allCells.length > 1
      ? el(
          "div",
          { className: "row", style: "gap: 4px; flex-wrap: wrap; margin-top: 2px;" },
          ...d.allCells.map((cell) => {
            const active = cell.cellId === d.cellId;
            const sw = el("button", {
              className: `btn sm ${active ? "primary" : ""}`,
              type: "button",
              text: `${cell.flow || cell.profileName || cell.cellId} (${cell.stage ?? cell.runStatus})`,
            });
            sw.addEventListener("click", () => void openLiveDetail(d.evalDir, cell.cellId));
            return sw;
          }),
        )
      : null,
  );

  const subtabs = el(
    "div",
    { className: "subtabs" },
    ...([
      ["overview", `Overview (${d.activeWorks.length} active)`],
      ["stages", `Stages (${d.stages.length})`],
      ["files", `Checks (${d.checks.filter((ch) => ch.ok).length}/${d.checks.length}) & Files (${d.artifacts.length})`],
      ["logs", `Logs (${d.logTail.length})`],
    ] as const).map(([id, lbl]) => {
      const b = el("button", { className: `tab ${state.liveSubtab === id ? "active" : ""}`, type: "button", text: lbl });
      b.addEventListener("click", () => {
        state.liveSubtab = id;
        render();
      });
      return b;
    }),
  );

  const nodes: HTMLElement[] = [headerCard, subtabs];
  for (const w of d.warnings) nodes.push(el("div", { className: "banner", text: w }));

  if (state.liveSubtab === "overview") {
    nodes.push(
      el(
        "div",
        { className: "kpi-grid" },
        el(
          "div",
          { className: "kpi-box" },
          el("div", { className: "kpi-label", text: "Stage / Status" }),
          el("div", { className: "kpi-val mono", text: c?.stage ?? d.evalStatus }),
          el("div", { className: "kpi-sub", text: c?.runStatus ?? `${d.completedCells}/${d.expectedCells} done` }),
        ),
        el(
          "div",
          { className: "kpi-box" },
          el("div", { className: "kpi-label", text: "Works (D/R/P/F)" }),
          el("div", { className: "kpi-val", text: c ? `${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}` : `${d.completedCells}/${d.expectedCells}` }),
          el("div", { className: "kpi-sub", text: c ? `${c.repairRounds} repair(s)` : d.command ?? "job" }),
        ),
        el(
          "div",
          { className: "kpi-box" },
          el("div", { className: "kpi-label", text: "Uncached / Total" }),
          el("div", { className: "kpi-val", text: fmtTok(c?.tokensUncached) }),
          el("div", { className: "kpi-sub", text: `tot ${fmtTok(c?.tokensTotal)}${c?.cacheHitPct != null ? ` · ${c.cacheHitPct.toFixed(1)}% hit` : ""}` }),
        ),
        el(
          "div",
          { className: "kpi-box" },
          el("div", { className: "kpi-label", text: "Elapsed" }),
          el("div", { className: "kpi-val", text: fmtDur(c?.durationSec ?? d.elapsedSec) }),
          el("div", { className: "kpi-sub", text: c && c.checksTotal > 0 ? `checks ${c.checksPassed}/${c.checksTotal}` : d.evalStatus }),
        ),
      ),
    );

    if (c?.worksWaitingQuota || c?.quotaResumeAfter || (c?.accountTelemetry && (c.accountTelemetry.accountsUsed.length > 0 || c.accountTelemetry.accountSwitches > 0 || c.accountTelemetry.quotaWaitCount > 0))) {
      const tel = c.accountTelemetry;
      nodes.push(
        el(
          "div",
          { className: "card" },
          el(
            "div",
            { className: "row", style: "gap: 6px; flex-wrap: wrap;" },
            c.worksWaitingQuota
              ? el("span", { className: "pill warn", text: `waiting_quota: ${c.worksWaitingQuota}${c.quotaResumeAfter ? ` · until ${fmtTimeSafe(c.quotaResumeAfter)}` : ""}` })
              : null,
            tel && tel.accountsUsed.length > 0 ? el("span", { className: "pill info", text: `accts: ${tel.accountsUsed.join(", ")}` }) : null,
            tel && tel.accountSwitches > 0 ? el("span", { className: "pill warn", text: `switches: ${tel.accountSwitches}` }) : null,
            tel && tel.quotaWaitCount > 0 ? el("span", { className: "pill warn", text: `quota waits: ${tel.quotaWaitCount} (${fmtDur(tel.quotaWaitSec)})` }) : null,
          ),
        ),
      );
    }

    if (d.activeWorks.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `Running Now (${d.activeWorks.length})` })),
          ...d.activeWorks.map((w) =>
            el(
              "div",
              { className: "detail-item" },
              el(
                "div",
                { className: "card-head" },
                el("span", { className: "mono", style: "font-weight: 600;", text: `#${w.seq} ${w.slug}` }),
                el("span", { className: "pill info", text: `${w.stageId ?? "—"} · ${fmtDur(w.durationMs / 1000)}` }),
              ),
              el("div", { className: "muted num", text: `${w.status}${w.repairRound > 0 ? ` · repair ${w.repairRound}` : ""}${w.tokensUncached != null ? ` · unc ${fmtTok(w.tokensUncached)}` : ""}${w.model ? ` · ${w.model}` : ""}${w.effort ? ` @${w.effort}` : ""}` }),
            ),
          ),
        ),
      );
    }

    if (d.judging.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `Judging Progress (${d.judging.filter((j) => j.reportReady).length}/${d.judging.length})` })),
          el(
            "div",
            { className: "row", style: "gap: 4px; flex-wrap: wrap;" },
            ...d.judging.map((j) =>
              el("span", {
                className: `pill ${j.reportReady ? "ok" : "info"}`,
                text: `${j.judgeSlug}: ${j.reportReady ? "ready" : j.expectedCells > 0 ? `${j.cachedCells}/${j.expectedCells}` : `${j.cachedCells}`}`,
              }),
            ),
          ),
        ),
      );
    }

    const stageModels = d.stages.filter((st) => st.models && st.models.length > 0);
    if (stageModels.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: "Models by Stage" })),
          ...stageModels.map((st) =>
            el(
              "div",
              { className: "row", style: "justify-content: space-between; gap: 6px;" },
              el("span", { className: "mono", style: "font-weight: 600;", text: st.stageId }),
              el("span", { className: "muted mono", text: (st.models ?? []).join(", ") }),
            ),
          ),
        ),
      );
    }

    if (d.recentEvents.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `Recent Events (${d.recentEvents.length})` })),
          ...[...d.recentEvents].reverse().slice(0, 12).map((ev) =>
            el(
              "div",
              { className: "detail-item" },
              el(
                "div",
                { className: "row", style: "justify-content: space-between; gap: 6px;" },
                el("span", { className: "mono", style: "font-weight: 600;", text: ev.type }),
                el("span", { className: "muted num", text: fmtTimeSafe(ev.timestamp) }),
              ),
              el("div", { className: "muted mono", text: [ev.cellId, ev.judge ? `[${ev.judge}]` : null, ev.message].filter(Boolean).join(" · ") }),
            ),
          ),
        ),
      );
    }
  } else if (state.liveSubtab === "stages") {
    const tbody = el("tbody");
    for (const st of d.stages) {
      const exp = state.expandedLiveStages.has(st.stageId);
      const hasRunning = (st.works ?? []).some((w) => w.status === "running" || w.status === "waiting_children");
      const tr = el(
        "tr",
        { className: "clickable" },
        el(
          "td",
          {},
          el(
            "div",
            { className: "row", style: "gap: 4px;" },
            el("span", { className: "mono", style: "font-weight: 600;", text: `${exp ? "▾" : "▸"} ${st.stageId}${st.visits > 1 ? ` ×${st.visits}` : ""}` }),
            hasRunning ? el("span", { className: "pill info", text: "LIVE" }) : null,
          ),
          st.models && st.models.length > 0
            ? el("div", { className: "muted mono", style: "font-size: 10px;", text: st.models.join(", ") })
            : null,
        ),
        el("td", { className: "num", text: fmtDur(st.durationMs / 1000) }),
        el("td", { className: "num", text: `${fmtTok(st.tokensUncached)} / ${fmtTok(st.tokensTotal)}${st.cacheHitPct != null ? ` (${st.cacheHitPct.toFixed(0)}%)` : ""}` }),
        el("td", { className: "num", text: `${st.worksDone ?? st.workCount}/${st.workCount}${st.repairRounds > 0 ? ` · ${st.repairRounds}r` : ""}` }),
      );
      tr.addEventListener("click", () => {
        if (state.expandedLiveStages.has(st.stageId)) state.expandedLiveStages.delete(st.stageId);
        else state.expandedLiveStages.add(st.stageId);
        render();
      });
      tbody.appendChild(tr);

      if (exp) {
        const works = st.works ?? [];
        tbody.appendChild(
          el(
            "tr",
            { className: "expanded-row" },
            el(
              "td",
              { colspan: "4" },
              ...(works.length === 0
                ? [el("div", { className: "muted", text: "No work rows yet." })]
                : works.map((w) =>
                    el(
                      "div",
                      { className: "detail-item" },
                      el(
                        "div",
                        { className: "card-head" },
                        el("span", { className: "mono", text: `#${w.seq} ${w.slug}` }),
                        runStatusPill(w.outcome || w.status),
                      ),
                      el("div", { className: "muted num", text: `${fmtDur(w.durationMs / 1000)} · unc ${fmtTok(w.tokensUncached)}${w.repairRound > 0 ? ` · repair ${w.repairRound}` : ""}${w.model ? ` · ${w.model}` : ""}${w.effort ? ` @${w.effort}` : ""}` }),
                      w.error ? el("div", { className: "ev-text", style: "color: var(--text-danger);", text: w.error }) : null,
                    ),
                  )),
            ),
          ),
        );
      }
    }
    nodes.push(
      el(
        "div",
        { className: "card" },
        el("div", { className: "card-head" }, el("span", { text: "Stages (click row for works)" })),
        d.stages.length === 0
          ? el("div", { className: "muted", text: "No stage data yet for this live eval." })
          : el(
              "div",
              { className: "table-wrap" },
              el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Stage" }), el("th", { text: "Dur" }), el("th", { text: "Unc / Tot (Hit)" }), el("th", { text: "Works" }))), tbody),
            ),
      ),
    );
  } else if (state.liveSubtab === "files") {
    if (d.checks.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `Checks (${d.checks.filter((ch) => ch.ok).length}/${d.checks.length})` })),
          ...d.checks.map((ch, idx) => {
            const checkKey = `${idx}:${ch.name}`;
            const exp = state.expandedLiveChecks.has(checkKey);
            const row = el(
              "div",
              { className: "detail-item", style: "cursor: pointer;" },
              el(
                "div",
                { className: "card-head" },
                el("span", { className: "mono", text: `${exp ? "▾" : "▸"} ${ch.name}` }),
                el("span", { className: `pill ${ch.ok ? "ok" : "bad"}`, text: `${ch.ok ? "PASS" : "FAIL"} (${ch.exitCode}) · ${fmtDur(ch.durationMs / 1000)}` }),
              ),
              exp ? el("div", { className: "muted mono", text: ch.command }) : null,
              exp && ch.outputTail ? el("pre", { className: "log", style: "max-height: 160px;", text: ch.outputTail }) : null,
            );
            row.addEventListener("click", () => {
              if (state.expandedLiveChecks.has(checkKey)) state.expandedLiveChecks.delete(checkKey);
              else state.expandedLiveChecks.add(checkKey);
              render();
            });
            return row;
          }),
        ),
      );
    }

    const quickFiles = ["spec.md", "plan.json", "review-summary.json", "diff.patch", "eval.log"];
    const quickBtns = quickFiles.map((qf) => {
      const found = d.artifacts.find((a) => a.relPath === qf || a.relPath.endsWith(`/${qf}`));
      const b = el("button", { className: `btn sm ${found && state.liveArtifactPath === found.relPath ? "primary" : ""}`, type: "button", disabled: !found, text: qf });
      b.addEventListener("click", () => found && void loadLiveArtifact(found.relPath));
      return b;
    });
    const artSel = el("select", { style: "max-width: 100%;" }, el("option", { value: "", text: "Choose any live artifact…" })) as HTMLSelectElement;
    for (const a of d.artifacts) {
      const o = el("option", { value: a.relPath, text: `${a.kind}: ${a.label} (${fmtTok(a.sizeBytes)}B)` }) as HTMLOptionElement;
      if (a.relPath === state.liveArtifactPath) o.selected = true;
      artSel.appendChild(o);
    }
    artSel.addEventListener("change", () => artSel.value && void loadLiveArtifact(artSel.value));

    nodes.push(
      el(
        "div",
        { className: "card" },
        el("div", { className: "card-head" }, el("span", { text: "Live Artifacts (read-only)" }), artSel),
        el("div", { className: "row" }, ...quickBtns),
        renderArtifactPreview(
          state.loadingLiveArtifact,
          state.liveArtifactData,
          "Pick a file above to preview its live contents (read-only, up to 64 KiB).",
        ),
      ),
    );
  } else {
    nodes.push(
      el(
        "div",
        { className: "card" },
        el("div", { className: "card-head" }, el("span", { text: "eval.log (tail)" }), el("span", { className: "muted num", text: `${d.logTail.length} lines` })),
        d.logTail.length === 0
          ? el("div", { className: "muted", text: "eval.log is empty so far (output appears when cells finish or emit progress)." })
          : el("pre", { className: "log", style: "max-height: 360px;", text: d.logTail.join("\n") }),
      ),
    );
    if (d.recentEvents.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `events.jsonl (${d.recentEvents.length})` })),
          el(
            "pre",
            { className: "log", style: "max-height: 220px;" },
            [...d.recentEvents]
              .reverse()
              .map((ev) => `${ev.timestamp} ${ev.type}${ev.cellId ? ` ${ev.cellId}` : ""}${ev.judge ? ` [${ev.judge}]` : ""}${ev.message ? ` — ${ev.message}` : ""}`)
              .join("\n"),
          ),
        ),
      );
    }
  }

  return el("div", { style: "display: flex; flex-direction: column; gap: 8px;" }, ...nodes);
}

function renderResults(): HTMLElement {
  const cat = state.catalog;
  if (!cat) return el("div", { className: "card empty", text: "No benchmark catalog loaded yet." });

  const searchInput = el("input", {
    type: "text",
    "data-focus-id": "mcp-search",
    placeholder: "Search case, model, harness, eval ID…",
    value: state.filterSearch,
    style: "flex: 1; min-width: 140px;",
  }) as HTMLInputElement;
  searchInput.addEventListener("input", () => {
    state.filterSearch = searchInput.value;
    if (state.searchTimer !== null) window.clearTimeout(state.searchTimer);
    state.searchTimer = window.setTimeout(() => void pollNow(false), 250);
  });

  const caseSel = makeSelect("All cases", cat.facets.cases, state.filterCase, (v) => {
    state.filterCase = v;
    void pollNow(false);
  });
  const flowSel = makeSelect("All flows", cat.facets.flows, state.filterFlow, (v) => {
    state.filterFlow = v;
    void pollNow(false);
  });
  const modelSel = makeSelect("All models", cat.facets.models, state.filterModel, (v) => {
    state.filterModel = v;
    void pollNow(false);
  });
  const harnessList = cat.facets.harnesses ?? Array.from(new Set(cat.cells.map((c) => c.harness))).sort();
  const harnessSel = makeSelect("All harnesses", harnessList, state.filterHarness, (v) => {
    state.filterHarness = v;
    void pollNow(false);
  });
  const tierSel = makeSelect("All tiers", cat.facets.tiers, state.filterTier, (v) => {
    state.filterTier = v;
    void pollNow(false);
  });
  const schemeSel = makeSelect("All schemes", cat.facets.judgingSchemes, state.filterScheme, (v) => {
    state.filterScheme = v;
    void pollNow(false);
  });
  const riskSel = makeSelect("Any risk", cat.facets.riskIds ?? [], state.filterRiskId, (v) => {
    state.filterRiskId = v;
    void pollNow(false);
  });

  const resetBtn = hasActiveFilters()
    ? el("button", { className: "btn sm", type: "button", text: "Reset filters" })
    : null;
  resetBtn?.addEventListener("click", () => {
    clearSearchDebounce();
    state.filterSearch = "";
    state.filterTier = "";
    state.filterCase = "";
    state.filterFlow = "";
    state.filterModel = "";
    state.filterHarness = "";
    state.filterScheme = "";
    state.filterRiskId = "";
    render();
    void pollNow(false);
  });

  const cmpBtn = el("button", {
    className: "btn primary sm",
    type: "button",
    disabled: state.selectedKeys.length === 0,
    text: `Compare (${state.selectedKeys.length}/4)`,
  });
  cmpBtn.addEventListener("click", () => void runCompare());

  const rows = cat.cells.map((c) => {
    const idx = state.selectedKeys.indexOf(c.key);
    const cb = el("input", {
      type: "checkbox",
      checked: idx !== -1,
      disabled: idx === -1 && state.selectedKeys.length >= 4,
    }) as HTMLInputElement;
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => {
      if (cb.checked) {
        if (!state.selectedKeys.includes(c.key) && state.selectedKeys.length < 4) state.selectedKeys.push(c.key);
      } else {
        state.selectedKeys = state.selectedKeys.filter((k) => k !== c.key);
      }
      render();
    });
    const viewBtn = el("button", { className: "btn sm", type: "button", text: "View" });
    viewBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void openCellDetail(c.key);
    });
    const tr = el(
      "tr",
      { className: "clickable" },
      el("td", {}, cb),
      el(
        "td",
        {},
        el(
          "div",
          { className: "row", style: "gap: 4px;" },
          el("span", { style: "font-weight: 600;", text: shortLabel(c) }),
          el("span", { className: "pill info", text: c.harness }),
          c.tier ? el("span", { className: "pill", text: c.tier }) : null,
        ),
        formatExactModel(c) ? el("div", { className: "muted mono", text: formatExactModel(c) }) : null,
        el("div", { className: "muted mono", text: `${flowLabel(c)} · ${c.caseId} · ${c.judgingScheme}` }),
      ),
      el(
        "td",
        { className: "num" },
        el("div", { style: "font-weight: 700;", text: c.meanCombined !== null ? c.meanCombined.toFixed(1) : "—" }),
        c.meanOutcome !== null ? el("div", { className: "muted", text: `${c.meanOutcome.toFixed(0)}/${c.meanFlow?.toFixed(0) ?? "—"}` }) : null,
      ),
      el(
        "td",
        { className: "num" },
        el("div", { text: fmtTok(c.tokensUncached) }),
        el("div", { className: "muted", text: fmtDur(c.durationSec) }),
      ),
      el(
        "td",
        {},
        el(
          "div",
          { className: "row", style: "gap: 3px;" },
          el("span", { className: `pill ${c.allChecksPassed ? "ok" : "bad"}`, text: c.allChecksPassed ? "CHK" : "FAIL" }),
          c.riskSummary
            ? el("span", {
                className: `pill ${c.riskSummary.criticalTriggered > 0 ? "bad" : c.riskSummary.materialTriggered > 0 ? "warn" : "ok"}`,
                text: `C${c.riskSummary.criticalTriggered}/M${c.riskSummary.materialTriggered}`,
              })
            : null,
          viewBtn,
        ),
      ),
    );
    tr.addEventListener("click", () => void openCellDetail(c.key));
    return tr;
  });

  return el(
    "div",
    { className: "card" },
    el("div", { className: "row" }, searchInput, cmpBtn, resetBtn),
    el("div", { className: "filter-grid" }, caseSel, flowSel, modelSel, harnessSel, tierSel, schemeSel, riskSel),
    el("div", { className: "muted num", text: `${cat.cells.length} shown · ${cat.matchedCells ?? cat.cells.length} matched · ${cat.totalCells} total indexed. Click any row for details.` }),
    rows.length === 0
      ? el("div", { className: "empty", text: "No evals match the selected filters." })
      : el(
          "div",
          { className: "table-wrap" },
          el(
            "table",
            {},
            el("thead", {}, el("tr", {}, el("th", { text: "" }), el("th", { text: "Eval (Model · Harness · Flow · Case)" }), el("th", { text: "Score" }), el("th", { text: "Tok / Dur" }), el("th", { text: "Status" }))),
            el("tbody", {}, ...rows),
          ),
        ),
  );
}

function renderArtifactBody(): HTMLElement {
  return renderArtifactPreview(
    state.loadingArtifact,
    state.artifactData,
    "Pick a file above to preview its contents (read-only, up to 64 KiB).",
  );
}

function renderDetail(): HTMLElement {
  if (state.loadingDetail) return el("div", { className: "card empty", text: "Loading eval details (unpacking archive if needed)…" });
  const d = state.detail;
  if (!d) return el("div", { className: "card empty", text: "Pick any eval from the Results tab to inspect its scores, stages, risks, checks, and files." });

  const s = d.summary;
  const inCompare = state.selectedKeys.includes(s.key);
  const cmpToggle = el("button", {
    className: `btn sm ${inCompare ? "" : "primary"}`,
    type: "button",
    disabled: !inCompare && state.selectedKeys.length >= 4,
    text: inCompare ? "In Compare ×" : "+ Compare",
  });
  cmpToggle.addEventListener("click", () => {
    if (inCompare) state.selectedKeys = state.selectedKeys.filter((k) => k !== s.key);
    else if (state.selectedKeys.length < 4) state.selectedKeys.push(s.key);
    render();
  });

  const openFullBtn = el("button", { className: "btn sm", type: "button", text: "Full Browser" });
  openFullBtn.addEventListener("click", () => void openFullBrowser([s.key], "overview"));

  const backBtn = el("button", { className: "btn sm", type: "button", text: "← Results" });
  backBtn.addEventListener("click", () => {
    state.tab = "results";
    render();
  });

  const headerCard = el(
    "div",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el(
        "div",
        { className: "row" },
        backBtn,
        el("span", { style: "font-size: 13px; font-weight: 700;", text: shortLabel(s) }),
        el("span", { className: "pill info", text: s.harness }),
        s.tier ? el("span", { className: "pill", text: s.tier }) : null,
      ),
      el("div", { className: "row" }, cmpToggle, openFullBtn),
    ),
    el(
      "div",
      { className: "row", style: "gap: 4px; flex-wrap: wrap;" },
      el("span", {
        className: "mono",
        style: "font-size: 11px;",
        text:
          s.resolvedModel && s.resolvedModel !== s.model
            ? `model: ${s.resolvedModel}${s.model ? ` (req: ${s.model})` : ""}`
            : `model: ${s.model ?? "(default)"}`,
      }),
      s.modelRevision ? el("span", { className: "pill info", text: `rev ${s.modelRevision}` }) : null,
      s.effort ? el("span", { className: "pill", text: `effort: ${s.effort}` }) : null,
      s.profileName ? el("span", { className: "muted mono", text: `profile: ${s.profileName}` }) : null,
    ),
    el("div", { className: "muted mono", text: `${s.caseId} · ${flowLabel(s)}${s.flowCommit ? ` (${s.flowCommit})` : ""} · ${s.judgingScheme}${s.auditor ? ` · auditor: ${s.auditor}` : ""}` }),
    el("div", { className: "muted mono", text: `eval: ${s.evalId} · cell: ${s.cellId}${s.createdAt ? ` · ${s.createdAt.slice(0, 16).replace("T", " ")} UTC` : ""}` }),
  );

  const subtabs = el(
    "div",
    { className: "subtabs" },
    ...([
      ["summary", `Summary (${d.criticalDefects.length} def)`],
      ["stages", `Stages (${d.stages.length})`],
      ["risks", `Risks (${d.risks.filter((r) => r.status === "triggered").length}/${d.totalRisks})`],
      ["files", `Checks (${d.checks.filter((c) => c.ok).length}/${d.checks.length}) & Files (${d.artifacts.length})`],
    ] as const).map(([id, lbl]) => {
      const b = el("button", { className: `tab ${state.detailSubtab === id ? "active" : ""}`, type: "button", text: lbl });
      b.addEventListener("click", () => {
        state.detailSubtab = id;
        render();
      });
      return b;
    }),
  );

  const nodes: HTMLElement[] = [headerCard, subtabs];
  for (const w of d.warnings) nodes.push(el("div", { className: "banner", text: w }));

  if (state.detailSubtab === "summary") {
    nodes.push(
      el(
        "div",
        { className: "kpi-grid" },
        el("div", { className: "kpi-box" }, el("div", { className: "kpi-label", text: "Combined" }), el("div", { className: "kpi-val", text: s.meanCombined?.toFixed(1) ?? "—" }), el("div", { className: "kpi-sub", text: s.judgeCount > 0 ? `${s.judgeCount}j ±${s.judgeSpread?.toFixed(1) ?? "0"}` : "unjudged" })),
        el("div", { className: "kpi-box" }, el("div", { className: "kpi-label", text: "Outcome / Flow" }), el("div", { className: "kpi-val", text: `${s.meanOutcome?.toFixed(1) ?? "—"} / ${s.meanFlow?.toFixed(1) ?? "—"}` }), el("div", { className: "kpi-sub", text: s.allEssentialPassed ? "Essential PASS" : "Essential FAIL" })),
        el("div", { className: "kpi-box" }, el("div", { className: "kpi-label", text: "Uncached / Total" }), el("div", { className: "kpi-val", text: fmtTok(s.tokensUncached) }), el("div", { className: "kpi-sub", text: `tot ${fmtTok(s.tokensTotal)}${s.cacheHitPct != null ? ` · ${s.cacheHitPct.toFixed(1)}% hit` : ""}` })),
        el("div", { className: "kpi-box" }, el("div", { className: "kpi-label", text: "Duration" }), el("div", { className: "kpi-val", text: fmtDur(s.durationSec) }), el("div", { className: "kpi-sub", text: `${s.totalWorks ?? 0}w · ${s.repairRounds ?? 0}r` })),
      ),
    );

    const stageModels = d.stages.filter((st) => st.models && st.models.length > 0);
    if (d.accountTelemetry && (d.accountTelemetry.accountsUsed.length > 0 || d.accountTelemetry.accountSwitches > 0 || d.accountTelemetry.quotaWaitCount > 0)) {
      const tel = d.accountTelemetry;
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: "Accounts & Quota Telemetry" })),
          el(
            "div",
            { className: "row", style: "gap: 6px; flex-wrap: wrap;" },
            tel.accountsUsed.length > 0 ? el("span", { className: "pill info", text: `accts: ${tel.accountsUsed.join(", ")}` }) : null,
            el("span", { className: "pill", text: `switches: ${tel.accountSwitches}` }),
            tel.quotaWaitCount > 0 ? el("span", { className: "pill warn", text: `quota waits: ${tel.quotaWaitCount} (${fmtDur(tel.quotaWaitSec)})` }) : null,
          ),
        ),
      );
    }
    if (stageModels.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: "Models by Stage" })),
          el(
            "div",
            { style: "display: flex; flex-direction: column; gap: 3px;" },
            ...stageModels.map((st) =>
              el(
                "div",
                { className: "row", style: "justify-content: space-between; gap: 6px;" },
                el("span", { className: "mono", style: "font-weight: 600;", text: st.stageId }),
                el("span", { className: "muted mono", text: (st.models ?? []).join(", ") }),
              ),
            ),
          ),
        ),
      );
    }

    if ((s.judges ?? []).length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: "Judges" })),
          el(
            "div",
            { className: "table-wrap" },
            el(
              "table",
              {},
              el("thead", {}, el("tr", {}, el("th", { text: "Judge" }), el("th", { text: "Comb" }), el("th", { text: "O/F" }), el("th", { text: "Ess" }))),
              el(
                "tbody",
                {},
                ...(s.judges ?? []).map((j) =>
                  el(
                    "tr",
                    {},
                    el("td", { className: "mono", text: `${j.judge}${j.judgeEffort ? `@${j.judgeEffort}` : ""}` }),
                    el("td", { className: "num", style: "font-weight: 700;", text: j.combinedScore.toFixed(1) }),
                    el("td", { className: "num", text: `${j.outcomeScore.toFixed(1)}/${j.flowScore.toFixed(1)}` }),
                    el("td", {}, el("span", { className: `pill ${j.judgeFailed ? "bad" : j.allEssentialPassed ? "ok" : "warn"}`, text: j.judgeFailed ? "FAIL" : j.allEssentialPassed ? "PASS" : "ESS!" })),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    if (d.criticalDefects.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `Critical Defects (${d.criticalDefects.length})` })),
          ...d.criticalDefects.map((def) =>
            el(
              "div",
              { className: "detail-item" },
              el(
                "div",
                { className: "row" },
                el("span", { className: `pill ${def.severity === "critical" ? "bad" : "warn"}`, text: def.severity }),
                el("span", { className: "pill", text: def.stage }),
                el("span", { className: "pill", text: def.attribution }),
                el("span", { className: "muted mono", text: def.judge }),
              ),
              el("div", { className: "ev-text", text: def.message }),
              def.evidence ? el("div", { className: "muted mono", text: def.evidence }) : null,
            ),
          ),
        ),
      );
    }

    if (d.stageSummaries.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: "Judge Stage Summaries" })),
          ...d.stageSummaries.map((ss) =>
            el(
              "div",
              { className: "detail-item" },
              el("div", { className: "mono", style: "font-weight: 600;", text: `${ss.stage} · ${ss.judge}` }),
              el("div", { className: "ev-text", text: ss.summary }),
            ),
          ),
        ),
      );
    }
  } else if (state.detailSubtab === "stages") {
    const tbody = el("tbody");
    for (const st of d.stages) {
      const exp = state.expandedStages.has(st.stageId);
      const tr = el(
        "tr",
        { className: "clickable" },
        el(
          "td",
          {},
          el("div", { className: "mono", style: "font-weight: 600;", text: `${exp ? "▾" : "▸"} ${st.stageId}${st.visits > 1 ? ` ×${st.visits}` : ""}` }),
          st.models && st.models.length > 0
            ? el("div", { className: "muted mono", style: "font-size: 10px;", text: st.models.join(", ") })
            : null,
        ),
        el("td", { className: "num", text: fmtDur(st.durationMs / 1000) }),
        el("td", { className: "num", text: `${fmtTok(st.tokensUncached)} / ${fmtTok(st.tokensTotal)}${st.cacheHitPct != null ? ` (${st.cacheHitPct.toFixed(0)}%)` : ""}` }),
        el("td", { className: "num", text: `${st.worksDone ?? st.workCount}/${st.workCount}${st.repairRounds > 0 ? ` · ${st.repairRounds}r` : ""}` }),
      );
      tr.addEventListener("click", () => {
        if (state.expandedStages.has(st.stageId)) state.expandedStages.delete(st.stageId);
        else state.expandedStages.add(st.stageId);
        render();
      });
      tbody.appendChild(tr);

      if (exp) {
        const works = st.works ?? [];
        tbody.appendChild(
          el(
            "tr",
            { className: "expanded-row" },
            el(
              "td",
              { colspan: "4" },
              ...(works.length === 0
                ? [el("div", { className: "muted", text: "No work rows stored." })]
                : works.map((w) =>
                    el(
                      "div",
                      { className: "detail-item" },
                      el(
                        "div",
                        { className: "card-head" },
                        el("span", { className: "mono", text: `#${w.seq} ${w.slug}` }),
                        el("span", { className: `pill ${w.status === "done" ? "ok" : w.status === "failed" ? "bad" : "warn"}`, text: w.outcome || w.status }),
                      ),
                      el("div", { className: "muted num", text: `${fmtDur(w.durationMs / 1000)} · unc ${fmtTok(w.tokensUncached)}${w.repairRound > 0 ? ` · repair ${w.repairRound}` : ""}${w.model ? ` · ${w.model}` : ""}${w.effort ? ` @${w.effort}` : ""}` }),
                      w.error ? el("div", { className: "ev-text", style: "color: var(--text-danger);", text: w.error }) : null,
                    ),
                  )),
            ),
          ),
        );
      }
    }
    nodes.push(
      el(
        "div",
        { className: "card" },
        el("div", { className: "card-head" }, el("span", { text: "Stages (click row for works)" })),
        d.stages.length === 0
          ? el("div", { className: "muted", text: "No stage data indexed for this run." })
          : el(
              "div",
              { className: "table-wrap" },
              el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Stage" }), el("th", { text: "Dur" }), el("th", { text: "Unc / Tot (Hit)" }), el("th", { text: "Works" }))), tbody),
            ),
      ),
    );
  } else if (state.detailSubtab === "risks") {
    const domains = Array.from(new Set(d.risks.map((r) => r.domain))).sort();
    const domSel = makeSelect("All domains", domains, state.detailRiskDomain, (v) => {
      state.detailRiskDomain = v;
      render();
    });
    const trigChk = el("input", { type: "checkbox", checked: state.detailRiskTriggeredOnly }) as HTMLInputElement;
    trigChk.addEventListener("change", () => {
      state.detailRiskTriggeredOnly = trigChk.checked;
      render();
    });
    const filteredRisks = d.risks.filter((r) => {
      if (state.detailRiskTriggeredOnly && r.status !== "triggered") return false;
      if (state.detailRiskDomain && r.domain !== state.detailRiskDomain) return false;
      return true;
    });
    const tbody = el("tbody");
    for (const r of filteredRisks) {
      const exp = state.expandedRisks.has(r.id);
      const tr = el(
        "tr",
        { className: "clickable" },
        el("td", { className: "mono", style: "font-weight: 600;", text: `${exp ? "▾" : "▸"} ${r.id}` }),
        el("td", {}, el("div", { text: r.title }), el("div", { className: "muted", text: r.domain })),
        el("td", {}, riskStatusBadge(r.status, r.severity, r.effectiveSeverity)),
      );
      tr.addEventListener("click", () => {
        if (state.expandedRisks.has(r.id)) state.expandedRisks.delete(r.id);
        else state.expandedRisks.add(r.id);
        render();
      });
      tbody.appendChild(tr);

      if (exp) {
        tbody.appendChild(
          el(
            "tr",
            { className: "expanded-row" },
            el(
              "td",
              { colspan: "3" },
              r.stagesAffected.length > 0 ? el("div", { className: "muted mono", text: `Stages: ${r.stagesAffected.join(", ")}` }) : null,
              r.summary ? el("div", { style: "font-weight: 600; margin-top: 2px;", text: r.summary }) : null,
              r.evidence ? el("div", { className: "ev-text", style: "margin-top: 3px;", text: r.evidence }) : null,
              ...r.disputes.map((dp) => el("div", { className: "banner", style: "margin-top: 4px;", text: `Dispute (${dp.judge} @ ${dp.stage}): ${dp.reason}` })),
            ),
          ),
        );
      }
    }
    nodes.push(
      el(
        "div",
        { className: "card" },
        el("div", { className: "row" }, el("label", { className: "chk" }, trigChk, "Triggered only"), domSel, el("span", { className: "muted", text: `${filteredRisks.length}/${d.risks.length}${d.totalRisks > d.risks.length ? ` (${d.totalRisks} total)` : ""}` })),
        filteredRisks.length === 0
          ? el("div", { className: "muted", text: "No risks match filters (uncheck Triggered only to see all)." })
          : el(
              "div",
              { className: "table-wrap" },
              el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Risk" }), el("th", { text: "Title" }), el("th", { text: "Status" }))), tbody),
            ),
      ),
    );
  } else {
    // Checks & Files
    if (d.checks.length > 0) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el("div", { className: "card-head" }, el("span", { text: `Checks (${d.checks.filter((c) => c.ok).length}/${d.checks.length})` })),
          ...d.checks.map((ch, idx) => {
            const checkKey = `${idx}:${ch.name}`;
            const exp = state.expandedChecks.has(checkKey);
            const row = el(
              "div",
              { className: "detail-item", style: "cursor: pointer;" },
              el(
                "div",
                { className: "card-head" },
                el("span", { className: "mono", text: `${exp ? "▾" : "▸"} ${ch.name}` }),
                el("span", { className: `pill ${ch.ok ? "ok" : "bad"}`, text: `${ch.ok ? "PASS" : "FAIL"} (${ch.exitCode}) · ${fmtDur(ch.durationMs / 1000)}` }),
              ),
              exp ? el("div", { className: "muted mono", text: ch.command }) : null,
              exp && ch.outputTail ? el("pre", { className: "log", style: "max-height: 160px;", text: ch.outputTail }) : null,
            );
            row.addEventListener("click", () => {
              if (state.expandedChecks.has(checkKey)) state.expandedChecks.delete(checkKey);
              else state.expandedChecks.add(checkKey);
              render();
            });
            return row;
          }),
        ),
      );
    }

    const quickFiles = ["spec.md", "plan.json", "review-summary.json", "diff.patch"];
    const quickBtns = quickFiles.map((qf) => {
      const found = d.artifacts.find((a) => a.relPath === qf || a.relPath.endsWith(`/${qf}`));
      const b = el("button", { className: `btn sm ${found && state.artifactPath === found.relPath ? "primary" : ""}`, type: "button", disabled: !found, text: qf });
      b.addEventListener("click", () => found && void loadArtifact(found.relPath));
      return b;
    });
    const artSel = el("select", { style: "max-width: 100%;" }, el("option", { value: "", text: "Choose any artifact…" })) as HTMLSelectElement;
    for (const a of d.artifacts) {
      const o = el("option", { value: a.relPath, text: `${a.kind}: ${a.label} (${fmtTok(a.sizeBytes)}B)` }) as HTMLOptionElement;
      if (a.relPath === state.artifactPath) o.selected = true;
      artSel.appendChild(o);
    }
    artSel.addEventListener("change", () => artSel.value && void loadArtifact(artSel.value));

    nodes.push(
      el(
        "div",
        { className: "card" },
        el("div", { className: "card-head" }, el("span", { text: "Artifacts (read-only)" }), artSel),
        el("div", { className: "row" }, ...quickBtns),
        renderArtifactBody(),
      ),
    );
  }

  return el("div", { style: "display: flex; flex-direction: column; gap: 8px;" }, ...nodes);
}

function renderCompare(): HTMLElement {
  const comp = state.comparison;
  if (!comp) return el("div", { className: "card empty", text: "Select 1–4 runs in Results and click Compare." });
  const base = comp.cells[0]?.summary;

  const kpiTable = el(
    "table",
    {},
    el("thead", {}, el("tr", {}, el("th", { text: "Run" }), el("th", { text: "Score" }), el("th", { text: "O/F" }), el("th", { text: "Uncached" }), el("th", { text: "Dur" }), el("th", { text: "" }))),
    el(
      "tbody",
      {},
      ...comp.cells.map((c, idx) => {
        const scDiff = idx > 0 && base?.meanCombined != null && c.summary.meanCombined != null ? c.summary.meanCombined - base.meanCombined : null;
        const viewBtn = el("button", { className: "btn sm", type: "button", text: "View" });
        viewBtn.addEventListener("click", () => void openCellDetail(c.summary.key));
        return el(
          "tr",
          {},
          el(
            "td",
            {},
            el("div", { className: "row", style: "gap: 3px;" }, el("span", { style: "font-weight: 600;", text: shortLabel(c.summary) }), el("span", { className: "pill info", text: c.summary.harness })),
            formatExactModel(c.summary) ? el("div", { className: "muted mono", text: formatExactModel(c.summary) }) : null,
            el("div", { className: "muted mono", text: flowLabel(c.summary) }),
          ),
          el(
            "td",
            { className: "num" },
            el("span", { style: "font-weight: 700;", text: c.summary.meanCombined?.toFixed(1) ?? "—" }),
            scDiff !== null && Math.abs(scDiff) >= 0.05 ? el("span", { className: scDiff > 0 ? "delta-pos" : "delta-neg", text: `${scDiff > 0 ? "+" : ""}${scDiff.toFixed(1)}` }) : null,
          ),
          el("td", { className: "num", text: `${c.summary.meanOutcome?.toFixed(1) ?? "—"}/${c.summary.meanFlow?.toFixed(1) ?? "—"}` }),
          el("td", { className: "num", text: fmtTok(c.summary.tokensUncached) }),
          el("td", { className: "num", text: fmtDur(c.summary.durationSec) }),
          el("td", {}, viewBtn),
        );
      }),
    ),
  );

  const stageTable = el(
    "table",
    {},
    el("thead", {}, el("tr", {}, el("th", { text: "Stage" }), ...comp.cells.map((c) => el("th", { text: shortLabel(c.summary) })))),
    el(
      "tbody",
      {},
      ...comp.alignedStages.map((stId) =>
        el(
          "tr",
          {},
          el("td", { className: "mono", text: stId }),
          ...comp.cells.map((c) => {
            const st = c.stages.find((s) => s.stageId === stId);
            if (!st) return el("td", { className: "muted", text: "—" });
            return el(
              "td",
              { className: "num" },
              el("div", { text: `${Math.round(st.durationMs / 1000)}s · ${fmtTok(st.tokensUncached)}` }),
              st.models && st.models.length > 0
                ? el("div", { className: "muted mono", style: "font-size: 10px;", text: st.models.join(", ") })
                : null,
            );
          }),
        ),
      ),
    ),
  );

  const riskTbody = el("tbody");
  for (const r of comp.riskDiffs.slice(0, 30)) {
    const exp = state.expandedCompareRisks.has(r.id);
    const tr = el(
      "tr",
      { className: "clickable" },
      el("td", { className: "mono", style: "font-weight: 600;", text: `${exp ? "▾" : "▸"} ${r.id}` }),
      ...comp.cells.map((c) => {
        const st = r.byCell[c.summary.key];
        return el("td", {}, riskStatusBadge(st?.status ?? "missing", st?.severity ?? null, st?.effectiveSeverity ?? null));
      }),
    );
    tr.addEventListener("click", () => {
      if (state.expandedCompareRisks.has(r.id)) state.expandedCompareRisks.delete(r.id);
      else state.expandedCompareRisks.add(r.id);
      render();
    });
    riskTbody.appendChild(tr);

    if (exp) {
      riskTbody.appendChild(
        el(
          "tr",
          { className: "expanded-row" },
          el(
            "td",
            { colspan: String(comp.cells.length + 1) },
            el("div", { style: "font-weight: 600; margin-bottom: 3px;", text: r.title }),
            ...comp.cells.map((c) => {
              const st = r.byCell[c.summary.key];
              return el(
                "div",
                { className: "detail-item" },
                el("div", { className: "row" }, el("span", { style: "font-weight: 600;", text: shortLabel(c.summary) }), riskStatusBadge(st?.status ?? "missing", st?.severity ?? null, st?.effectiveSeverity ?? null)),
                st?.summary ? el("div", { className: "ev-text", text: st.summary }) : null,
                st?.evidence ? el("div", { className: "muted mono", text: st.evidence }) : null,
              );
            }),
          ),
        ),
      );
    }
  }

  return el(
    "div",
    { style: "display: flex; flex-direction: column; gap: 8px;" },
    el("div", { className: "card" }, el("div", { className: "card-head" }, el("span", { text: "KPI Summary (deltas vs #1)" })), el("div", { className: "table-wrap" }, kpiTable)),
    el("div", { className: "card" }, el("div", { className: "card-head" }, el("span", { text: "Stages (wall sec · uncached)" })), el("div", { className: "table-wrap" }, stageTable)),
    el(
      "div",
      { className: "card" },
      el(
        "div",
        { className: "card-head" },
        el("span", {
          text:
            comp.cells.length === 1
              ? `Triggered Risks (${comp.riskDiffs.length} of ${comp.totalRisks} — click row for evidence)`
              : `Risks (${comp.totalDiffRisks} diff / ${comp.totalRisks} total — click row for evidence)`,
        }),
      ),
      comp.riskDiffs.length === 0
        ? el("div", { className: "muted", text: comp.cells.length === 1 ? "No triggered risks for this run." : "No differing risks across selected runs." })
        : el("div", { className: "table-wrap" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Risk" }), ...comp.cells.map((c) => el("th", { text: shortLabel(c.summary) })))), riskTbody)),
    ),
  );
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;
  const activeInput = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
  const activeFocusId = activeInput?.getAttribute("data-focus-id") ?? null;
  const selStart = activeFocusId ? activeInput!.selectionStart : null;
  const selEnd = activeFocusId ? activeInput!.selectionEnd : null;

  const openBtn = el("button", { className: "btn primary sm", type: "button", text: "Full Browser" });
  openBtn.addEventListener("click", () =>
    state.tab === "live-detail" && state.liveDetail
      ? void openFullBrowser([], "live", state.liveDetail.evalDir, state.liveDetail.cellId ?? undefined)
      : void openFullBrowser(),
  );
  const refreshBtn = el("button", { className: "btn sm", type: "button", text: "Refresh" });
  refreshBtn.addEventListener("click", () =>
    state.tab === "live-detail" ? void fetchLiveDetail(false) : void pollNow(true),
  );

  const tabs = el(
    "div",
    { className: "tabs" },
    ...(["live", "results", "detail", "compare"] as const).map((t) => {
      const lbl =
        t === "live"
          ? `Live (${state.live?.activeEvals.length ?? 0})`
          : t === "results"
            ? `Results (${state.catalog?.cells.length ?? 0})`
            : t === "detail"
              ? state.detail
                ? `Detail: ${shortLabel(state.detail.summary).slice(0, 14)}`
                : "Detail"
              : `Compare (${state.selectedKeys.length})`;
      const isActive = state.tab === t || (t === "live" && state.tab === "live-detail");
      const b = el("button", { className: `tab ${isActive ? "active" : ""}`, type: "button", text: lbl });
      b.addEventListener("click", () => {
        const leavingLiveDetail = state.tab === "live-detail";
        state.navSeq += 1;
        if (leavingLiveDetail) {
          state.liveDetailSeq += 1;
          state.liveArtifactSeq += 1;
          state.loadingLiveDetail = false;
          state.loadingLiveArtifact = false;
          state.errorMsg = "";
        }
        state.tab = t;
        render();
        if (t === "live" && leavingLiveDetail) void pollNow(false);
      });
      return b;
    }),
  );

  const body = el("div", { className: "body" });
  if (state.errorMsg) body.appendChild(el("div", { className: "banner", text: state.errorMsg }));
  if (state.statusMsg) body.appendChild(el("div", { className: "muted mono", text: state.statusMsg }));
  if (state.browserUrl && !state.statusMsg) {
    body.appendChild(el("div", { className: "muted mono", text: `Browser URL: ${state.browserUrl}` }));
  }
  if (state.tab === "live") body.appendChild(renderLive());
  else if (state.tab === "live-detail") body.appendChild(renderLiveDetail());
  else if (state.tab === "results") body.appendChild(renderResults());
  else if (state.tab === "detail") body.appendChild(renderDetail());
  else body.appendChild(renderCompare());

  root.replaceChildren(
    el(
      "div",
      { className: "topbar" },
      el("div", { className: "brand" }, el("span", { className: "badge-mark", text: "ΔE" }), el("span", { text: "dd-eval" })),
      el("div", { className: "row" }, refreshBtn, openBtn),
    ),
    tabs,
    body,
  );

  if (activeFocusId === "mcp-search") {
    const input = root.querySelector('input[data-focus-id="mcp-search"]') as HTMLInputElement | null;
    if (input) {
      input.focus();
      if (selStart !== null && selEnd !== null) input.setSelectionRange(selStart, selEnd);
    }
  }
}

app.ontoolinput = ({ arguments: args }) => {
  if (!args || state.navSeq !== 0) return;
  const filters = [
    ["caseId", "filterCase"], ["tier", "filterTier"], ["model", "filterModel"],
    ["harness", "filterHarness"], ["flow", "filterFlow"], ["judgingScheme", "filterScheme"],
    ["riskId", "filterRiskId"], ["search", "filterSearch"],
  ] as const;
  for (const [arg, key] of filters) if (typeof args[arg] === "string") state[key] = args[arg];
  if (Array.isArray(args.cellKeys)) state.selectedKeys = args.cellKeys.filter((key): key is string => typeof key === "string").slice(0, 4);
  if (state.connected) {
    if (!state.initialStarted) startInitial();
    else {
      void pollNow(false);
      if (state.selectedKeys.length === 1) void openCellDetail(state.selectedKeys[0]!);
      else if (state.selectedKeys.length > 1) void runCompare();
    }
  }
  render();
};
app.ontoolresult = (result) => {
  if (state.initialResultReceived || !result.structuredContent) return;
  state.initialResultReceived = true;
  if (state.navSeq !== 0) return;
  state.pollSeq += 1;
  ingestSnapshot(result.structuredContent as unknown as ToolSnapshot | undefined);
};
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

function startInitial(): void {
  if (state.initialStarted || document.hidden) return;
  state.initialStarted = true;
  if (state.initialTimer !== null) window.clearTimeout(state.initialTimer);
  state.initialTimer = null;
  if (!state.initialResultReceived) void pollNow(false);
  if (state.navSeq === 0 && state.selectedKeys.length === 1 && !state.detail) void openCellDetail(state.selectedKeys[0]!);
  else if (state.navSeq === 0 && state.selectedKeys.length > 1 && !state.comparison) void runCompare();
}

function stopPolling(): void {
  if (state.pollTimer !== null) {
    window.clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (state.searchTimer !== null) {
    window.clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }
}

app.onteardown = async () => {
  stopPolling();
  if (state.initialTimer !== null) window.clearTimeout(state.initialTimer);
  return {};
};
window.addEventListener("pagehide", () => {
  stopPolling();
  if (state.initialTimer !== null) window.clearTimeout(state.initialTimer);
});
for (const event of ["click", "input", "change"]) document.addEventListener(event, () => { state.navSeq += 1; }, true);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPolling();
  else if (state.connected) {
    startPolling();
    if (!state.initialStarted) startInitial();
    else if (state.tab === "live-detail" && !state.livePollPaused) void fetchLiveDetail(false);
    else void pollNow(false);
  }
});

function startPolling(): void {
  stopPolling();
  if (document.hidden) return;
  state.pollTimer = window.setInterval(() => {
    if (state.tab === "live") void pollNow(false);
    else if (state.tab === "live-detail" && !state.livePollPaused) void fetchLiveDetail(false);
  }, 6000);
}

render();
void app
  .connect()
  .then(() => {
    state.connected = true;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    startPolling();
    state.initialTimer = window.setTimeout(startInitial, 100);
  })
  .catch((err) => {
    state.errorMsg = `Failed connecting MCP App host: ${err instanceof Error ? err.message : String(err)}`;
    render();
  });
