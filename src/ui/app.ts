interface JudgeScoreRow {
  judge: string;
  judgeEffort: string | null;
  combinedScore: number;
  outcomeScore: number;
  flowScore: number;
  allEssentialPassed: boolean;
  judgeFailed: boolean;
  failedJudgeStages?: string[];
  createdAt: string;
}

interface RiskSummaryCounts {
  total: number;
  triggered: number;
  mitigated: number;
  notApplicable: number;
  notEvaluated: number;
  criticalTriggered: number;
  materialTriggered: number;
  strongTriggered: number;
}

interface CatalogCellSummary {
  key: string;
  evalId: string;
  cellId: string;
  caseId: string;
  tier: string | null;
  complexity: number | null;
  label: string;
  harness: string;
  model: string | null;
  resolvedModel: string | null;
  modelGroup: string;
  effort: string | null;
  modelRevision: string | null;
  profileName: string | null;
  flow: string;
  flowVersion: string | null;
  flowCommit: string | null;
  flowHash: string | null;
  judgingScheme: string;
  assessmentVersion: string | null;
  assessmentHash: string | null;
  riskCatalogVersion: string | null;
  riskCatalogHash: string | null;
  auditor: string | null;
  createdAt: string;
  judgeCount: number;
  meanCombined: number | null;
  meanOutcome: number | null;
  meanFlow: number | null;
  minCombined: number | null;
  maxCombined: number | null;
  judgeSpread: number | null;
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
  anyJudgeFailed: boolean;
  totalWorks: number;
  repairRounds: number;
  hitlTurns: number;
  durationSec: number;
  tokensTotal: number | null;
  tokensInput: number | null;
  tokensCached: number | null;
  tokensUncached: number | null;
  tokensOutput: number | null;
  cacheHitPct: number | null;
  judges: JudgeScoreRow[];
  hasArchive: boolean;
  hasLocalDir: boolean;
  hasRiskAudit: boolean;
  riskSummary: RiskSummaryCounts | null;
}

interface AnalyticsDbStats {
  dbPath: string;
  sizeBytes: number;
  schemaVersion: number;
  syncedAt: string;
  totalCells: number;
  totalStages: number;
  totalRisks: number;
  totalCriteria: number;
}

interface LeaderboardRow {
  caseId: string;
  tier: string | null;
  modelGroup: string;
  flowLabel: string;
  judgingScheme: string;
  samples: number;
  meanCombined: number | null;
  minCombined: number | null;
  maxCombined: number | null;
  meanOutcome: number | null;
  meanFlow: number | null;
  meanUncached: number | null;
  meanTotalTokens: number | null;
  meanCacheHitPct: number | null;
  meanDurationSec: number | null;
  checksPassCount: number;
  essentialPassCount: number;
  avgCriticalRisks: number | null;
  avgMaterialRisks: number | null;
  cellKeys: string[];
}

interface StageProfileRow {
  modelGroup: string;
  flowLabel: string;
  stageId: string;
  samples: number;
  avgDurationSec: number;
  avgUncached: number | null;
  avgTotalTokens: number | null;
  avgCacheHitPct: number | null;
  avgRepairs: number;
}

interface RiskHeatmapRow {
  riskId: string;
  domain: string;
  catalogSeverity: "critical" | "material" | "strong";
  triggeredCount: number;
  auditedCount: number;
  triggerRatePct: number;
  byModel: Record<string, { triggered: number; audited: number }>;
  triggeredCellKeys: string[];
}

interface AnalyticsResponse {
  generatedAt: string;
  filter: { tier: string | null; caseId: string | null; judgingScheme: string | null };
  dbStats: AnalyticsDbStats;
  leaderboard: LeaderboardRow[];
  stageProfile: StageProfileRow[];
  riskHeatmap: RiskHeatmapRow[];
}

interface CatalogResponse {
  resultsDir: string;
  scannedAt: string;
  totalCells: number;
  cells: CatalogCellSummary[];
  facets: {
    tiers: string[];
    cases: string[];
    models: string[];
    harnesses?: string[];
    flows: string[];
    judgingSchemes: string[];
    riskIds?: string[];
  };
  dbStats?: AnalyticsDbStats;
  warnings: string[];
}

interface WorkStageDetail {
  workId: string;
  seq: number;
  slug: string;
  stageId: string;
  stageSeq: number;
  parentWorkId: string | null;
  status: string;
  outcome: string | null;
  repairRound: number;
  harness: string | null;
  model: string | null;
  effort: string | null;
  durationMs: number;
  tokensTotal: number | null;
  tokensInput: number | null;
  tokensCached: number | null;
  tokensUncached: number | null;
  tokensOutput: number | null;
  error: string | null;
}

interface StageBreakdown {
  stageId: string;
  visits: number;
  stageSeqs: number[];
  durationMs: number;
  workCount: number;
  worksDone: number;
  worksFailed: number;
  repairRounds: number;
  harnesses: string[];
  models: string[];
  tokensTotal: number | null;
  tokensInput: number | null;
  tokensCached: number | null;
  tokensUncached: number | null;
  tokensOutput: number | null;
  cacheHitPct: number | null;
  works: WorkStageDetail[];
}

interface CriterionScore {
  id: string;
  score: number;
  weight: number;
  essential: boolean;
  passedEssential: boolean;
  evidence: string[];
  rationale: string;
  attribution?: string;
}

interface CriticalDefect {
  severity: string;
  stage: string;
  attribution: string;
  message: string;
  evidence?: string;
}

interface StageJudgment {
  stage: string;
  outcomeScores: CriterionScore[];
  flowScores: CriterionScore[];
  outcomeWeighted: number;
  flowWeighted: number;
  essentialPassed: boolean;
  criticalDefects: CriticalDefect[];
  summary: string;
  judgeFailed?: boolean;
}

interface DomainAuditFinding {
  id: string;
  domain: string;
  severity: "critical" | "material" | "strong";
  effectiveSeverity?: "critical" | "material" | "strong";
  status: "mitigated" | "triggered" | "not_applicable" | "not_evaluated";
  stagesAffected: string[];
  evidence: string;
  summary: string;
}

interface CheckResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  outputTail: string;
}

interface ArtifactEntry {
  relPath: string;
  kind: "spec" | "plan" | "review" | "diff" | "stage" | "other";
  label: string;
  sizeBytes: number;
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

interface DeepCellComparison {
  summary: CatalogCellSummary;
  accountTelemetry?: CellAccountTelemetryItem | null;
  stages: StageBreakdown[];
  stageJudgments: Record<string, Record<string, StageJudgment>>;
  checks: CheckResult[];
  artifacts: ArtifactEntry[];
  warnings: string[];
}

interface AlignedCriterionRow {
  stage: string;
  axis: "outcome" | "flow";
  id: string;
  weight: number;
  essential: boolean;
  description?: string;
  scoresByCell: Record<
    string,
    {
      mean: number | null;
      min: number | null;
      max: number | null;
      essentialPassed: boolean | null;
      byJudge: Record<string, CriterionScore>;
    }
  >;
}

interface AlignedRiskRow {
  id: string;
  domain: string;
  domainTitle: string;
  catalogSeverity: "critical" | "material" | "strong";
  stages: string[];
  title: string;
  bodyPreview: string;
  hasDiff: boolean;
  anyTriggered: boolean;
  byCell: Record<
    string,
    {
      finding: DomainAuditFinding | null;
      effectiveSeverity: "critical" | "material" | "strong" | null;
      disputes: Array<{ judge: string; stage: string; reason: string; evidence: string }>;
    }
  >;
}

interface ComparisonResponse {
  generatedAt: string;
  cellKeys: string[];
  sameCase: boolean;
  caseIds: string[];
  cells: DeepCellComparison[];
  alignedStages: string[];
  alignedCriteria: AlignedCriterionRow[];
  alignedRisks: AlignedRiskRow[];
  riskDomains: Array<{ id: string; title: string; count: number }>;
  warnings: string[];
}

interface ArtifactReadResult {
  cellKey: string;
  relPath: string;
  sizeBytes: number;
  truncated: boolean;
  content: string;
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

interface LiveEventItem {
  timestamp: string;
  type: string;
  cellId?: string;
  judge?: string;
  message?: string;
}

interface LiveJudgeItem {
  judgeSlug: string;
  cachedCells: number;
  expectedCells: number;
  reportReady: boolean;
}

interface LiveSnapshotResponse {
  updatedAt: string;
  accounts?: AccountPublicItem[];
  hostSlots: {
    activeCellSlots: number;
    activeJudgeSlots: number;
    activeJudgeSlotsByProvider: Record<string, number>;
    holders: Array<{
      pid: number;
      evalId: string;
      evalDir: string;
      cellSlots: number;
      judgeSlotsByProvider: Record<string, number>;
    }>;
  };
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
      judging: LiveJudgeItem[];
      recentEvents: LiveEventItem[];
      logTail: string[];
    };
  }>;
  warnings: string[];
}

interface LiveCellDetailResponse {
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
  cell: {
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
    tokensUncached: number | null;
    tokensCached: number | null;
    cacheHitPct: number | null;
    error?: string;
  } | null;
  allCells: LiveCellItem[];
  stages: StageBreakdown[];
  activeWorks: WorkStageDetail[];
  checks: CheckResult[];
  judging: LiveJudgeItem[];
  recentEvents: LiveEventItem[];
  artifacts: ArtifactEntry[];
  logTail: string[];
  warnings: string[];
}

type TabId = "overview" | "stages" | "risks" | "artifacts" | "analytics" | "live";

const VALID_TABS = new Set<TabId>(["overview", "stages", "risks", "artifacts", "analytics", "live"]);

const state = {
  theme: (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light") as "light" | "dark",
  tab: "overview" as TabId,
  catalogOpen: true,
  catalog: null as CatalogResponse | null,
  catalogError: null as string | null,
  loadingCatalog: false,
  catalogSeq: 0,
  selectedKeys: [] as string[],
  comparison: null as ComparisonResponse | null,
  compareError: null as string | null,
  loadingCompare: false,
  compareSeq: 0,
  live: null as LiveSnapshotResponse | null,
  liveError: null as string | null,
  liveSeq: 0,
  liveTimer: null as number | null,
  liveEvalDir: "",
  liveCellId: "",
  liveDetail: null as LiveCellDetailResponse | null,
  liveDetailError: null as string | null,
  liveDetailSeq: 0,
  loadingLiveDetail: false,
  liveSubtab: "overview" as "overview" | "stages" | "files" | "logs",
  expandedLiveStages: new Set<string>(),
  expandedLiveChecks: new Set<string>(),
  liveArtifactPath: "",
  liveArtifactData: null as ArtifactReadResult | null,
  liveArtifactError: null as string | null,
  liveArtifactSeq: 0,
  loadingLiveArtifact: false,
  // Catalog filters
  filterTier: "",
  filterCase: "",
  filterModels: new Set<string>(),
  filterHarnesses: new Set<string>(),
  filterFlows: new Set<string>(),
  filterScheme: "",
  filterRiskId: "",
  filterSearch: "",
  sameCaseAsBaseline: false,
  sortBy: "newest" as "newest" | "combined" | "outcome" | "flow" | "uncached" | "duration",
  // Analytics state
  analytics: null as AnalyticsResponse | null,
  analyticsError: null as string | null,
  loadingAnalytics: false,
  analyticsSeq: 0,
  analyticsTier: "",
  analyticsCase: "",
  analyticsScheme: "",
  // Interactive expansions
  expandedCriteria: new Set<string>(),
  expandedStages: new Set<string>(),
  expandedRisks: new Set<string>(),
  // Risk filters
  riskDiffOnly: true,
  riskTriggeredOnly: false,
  riskDomain: "",
  riskSeverity: "",
  riskSearch: "",
  // Artifacts state
  artifactLeftKey: "",
  artifactRightKey: "",
  artifactQuick: "spec.md",
  artifactLeftPath: "",
  artifactRightPath: "",
  artifactCache: new Map<string, ArtifactReadResult | { error: string }>(),
  artifactLoading: new Set<string>(),
};

document.documentElement.dataset.theme = state.theme;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | number | undefined>,
  ...children: Array<Node | string | number | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (k === "className") node.className = String(v);
      else if (k === "text") node.textContent = String(v);
      else if (k === "checked" && node instanceof HTMLInputElement) node.checked = Boolean(v);
      else if (k === "disabled" && (node instanceof HTMLButtonElement || node instanceof HTMLInputElement || node instanceof HTMLSelectElement)) {
        node.disabled = Boolean(v);
      } else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
  }
  for (const ch of children) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === "string" || typeof ch === "number" ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

function fmtNum(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toFixed(digits);
}

function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtDurationSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec >= 3600) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  if (sec >= 60) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
}

function shortModel(c: CatalogCellSummary): string {
  return c.profileName || c.model || c.harness;
}

function formatExactModel(c: CatalogCellSummary): string {
  const parts: string[] = [];
  const short = shortModel(c);
  if (c.resolvedModel && c.resolvedModel !== c.model) {
    parts.push(`${c.resolvedModel}${c.model ? ` (req: ${c.model})` : ""}`);
  } else if (c.model && c.model !== short) {
    parts.push(c.model);
  }
  if (c.modelRevision) parts.push(`rev ${c.modelRevision}`);
  if (c.effort) parts.push(`effort: ${c.effort}`);
  return parts.join(" · ");
}

function shortFlow(c: CatalogCellSummary): string {
  return c.flowVersion ? `${c.flow}@${c.flowVersion}` : c.flow;
}

function shortRunTitle(c: CatalogCellSummary): string {
  const m = shortModel(c);
  const f = shortFlow(c);
  const suffix = c.cellId.match(/_(\d+)$/)?.[1];
  return suffix ? `${m} · ${f} #${suffix}` : `${m} · ${f}`;
}

function deltaBadge(
  val: number | null | undefined,
  base: number | null | undefined,
  higherIsBetter: boolean,
  formatter: (diff: number) => string,
): HTMLElement | null {
  if (val === null || val === undefined || base === null || base === undefined) return null;
  if (!Number.isFinite(val) || !Number.isFinite(base)) return null;
  const diff = val - base;
  const formatted = formatter(diff);
  if (Math.abs(diff) < 0.05 || formatted === "0s" || formatted === "-0s" || formatted === "0" || formatted === "-0") {
    return el("span", { className: "delta-flat num", text: "±0" });
  }
  const good = higherIsBetter ? diff > 0 : diff < 0;
  const sign = diff > 0 ? "+" : "";
  return el("span", {
    className: `${good ? "delta-pos" : "delta-neg"} num`,
    text: `${sign}${formatted}`,
  });
}

function fmtTimeSafe(raw?: string | null): string {
  if (!raw) return "—";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleTimeString();
}

function readHashState(): void {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) {
    state.liveEvalDir = "";
    state.liveCellId = "";
    return;
  }
  const params = new URLSearchParams(raw);
  const tab = params.get("tab") as TabId | null;
  if (tab && VALID_TABS.has(tab)) state.tab = tab;
  const ids = params.getAll("id").filter(Boolean);
  if (ids.length > 0) state.selectedKeys = ids.slice(0, 6);
  const liveEval = params.get("liveEval")?.trim() ?? "";
  const liveCell = params.get("liveCell")?.trim() ?? "";
  if (liveEval) {
    state.liveEvalDir = liveEval;
    state.liveCellId = liveCell;
  } else {
    state.liveEvalDir = "";
    state.liveCellId = "";
  }
}

function writeHashState(): void {
  const params = new URLSearchParams();
  params.set("tab", state.tab);
  for (const k of state.selectedKeys) params.append("id", k);
  if (state.liveEvalDir) {
    params.set("liveEval", state.liveEvalDir);
    if (state.liveCellId) params.set("liveCell", state.liveCellId);
  }
  const next = `#${params.toString()}`;
  if (window.location.hash !== next) {
    window.history.replaceState(null, "", next);
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const resp = await fetch(url, { headers: { Accept: "application/json" } });
  const body = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(body.error || `HTTP ${resp.status}`);
  }
  return body;
}

async function loadCatalog(rescan = false): Promise<void> {
  const seq = ++state.catalogSeq;
  state.loadingCatalog = true;
  state.catalogError = null;
  if (rescan) state.artifactCache.clear();
  render();
  let selectionChanged = false;
  try {
    const params = new URLSearchParams();
    if (rescan) params.set("rescan", "1");
    if (state.filterRiskId) {
      params.set("riskId", state.filterRiskId);
      params.set("riskStatus", "triggered");
    }
    const qs = params.toString();
    const data = await fetchJson<CatalogResponse>(qs ? `/api/catalog?${qs}` : "/api/catalog");
    if (seq !== state.catalogSeq) return;
    state.catalog = data;
    if (!state.filterRiskId) {
      const valid = new Set(data.cells.map((c) => c.key));
      const next = state.selectedKeys.filter((k) => valid.has(k));
      if (next.length !== state.selectedKeys.length) {
        state.selectedKeys = next;
        selectionChanged = true;
      }
    }
  } catch (err) {
    if (seq !== state.catalogSeq) return;
    state.catalogError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === state.catalogSeq) {
      state.loadingCatalog = false;
      render();
      if (state.selectedKeys.length === 0) {
        state.comparison = null;
      } else if (rescan || selectionChanged || !state.comparison) {
        void loadComparison();
      }
    }
  }
}

async function loadAnalytics(rescan = false): Promise<void> {
  const seq = ++state.analyticsSeq;
  state.loadingAnalytics = true;
  state.analyticsError = null;
  render();
  try {
    if (rescan) await loadCatalog(true);
    const params = new URLSearchParams();
    if (state.analyticsTier) params.set("tier", state.analyticsTier);
    if (state.analyticsCase) params.set("caseId", state.analyticsCase);
    if (state.analyticsScheme) params.set("judgingScheme", state.analyticsScheme);
    const qs = params.toString();
    const data = await fetchJson<AnalyticsResponse>(qs ? `/api/analytics?${qs}` : "/api/analytics");
    if (seq !== state.analyticsSeq) return;
    state.analytics = data;
  } catch (err) {
    if (seq !== state.analyticsSeq) return;
    state.analyticsError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === state.analyticsSeq) {
      state.loadingAnalytics = false;
      render();
    }
  }
}

async function loadLive(): Promise<void> {
  const seq = ++state.liveSeq;
  try {
    const data = await fetchJson<LiveSnapshotResponse>("/api/live");
    if (seq !== state.liveSeq) return;
    state.live = data;
    state.liveError = null;
    render();
  } catch (err) {
    if (seq !== state.liveSeq) return;
    state.liveError = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function openLiveDetail(evalDir: string, cellId?: string): Promise<void> {
  const targetCell = cellId ?? "";
  if (state.liveEvalDir === evalDir && state.liveCellId === targetCell && state.liveDetail) {
    return;
  }
  const changingEval = state.liveEvalDir !== evalDir;
  const changed = changingEval || targetCell !== state.liveCellId;
  state.liveEvalDir = evalDir;
  state.liveCellId = targetCell;
  state.liveArtifactSeq += 1;
  state.loadingLiveArtifact = false;
  if (changed) {
    state.liveDetail = null;
    if (changingEval) state.liveSubtab = "overview";
    state.expandedLiveStages.clear();
    state.expandedLiveChecks.clear();
    state.liveArtifactPath = "";
    state.liveArtifactData = null;
    state.liveArtifactError = null;
  }
  state.liveDetailError = null;
  state.loadingLiveDetail = true;
  writeHashState();
  render();
  await loadLiveDetail(true);
}

async function loadLiveDetail(autoExpandActive = false): Promise<void> {
  if (!state.liveEvalDir) return;
  const seq = ++state.liveDetailSeq;
  try {
    const params = new URLSearchParams({ eval: state.liveEvalDir });
    if (state.liveCellId) params.set("cell", state.liveCellId);
    const data = await fetchJson<LiveCellDetailResponse>(`/api/live-detail?${params.toString()}`);
    if (seq !== state.liveDetailSeq) return;
    state.liveDetail = data;
    state.liveDetailError = null;
    if (data.cellId) state.liveCellId = data.cellId;
    if (autoExpandActive && state.expandedLiveStages.size === 0) {
      const activeStage = data.cell?.stage;
      if (activeStage && data.stages.some((st) => st.stageId === activeStage)) {
        state.expandedLiveStages.add(activeStage);
      } else if (data.stages.length > 0) {
        state.expandedLiveStages.add(data.stages[data.stages.length - 1]!.stageId);
      }
    }
  } catch (err) {
    if (seq !== state.liveDetailSeq) return;
    state.liveDetailError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === state.liveDetailSeq) {
      state.loadingLiveDetail = false;
      render();
    }
  }
}

async function loadLiveArtifact(relPath: string): Promise<void> {
  if (!state.liveEvalDir || !relPath) return;
  state.liveArtifactPath = relPath;
  state.liveArtifactData = null;
  state.liveArtifactError = null;
  state.loadingLiveArtifact = true;
  render();
  const seq = ++state.liveArtifactSeq;
  try {
    const params = new URLSearchParams({ eval: state.liveEvalDir, path: relPath });
    if (relPath !== "__eval__/eval.log" && state.liveCellId) params.set("cell", state.liveCellId);
    const data = await fetchJson<ArtifactReadResult>(`/api/live-artifact?${params.toString()}`);
    if (seq !== state.liveArtifactSeq) return;
    state.liveArtifactData = data;
  } catch (err) {
    if (seq !== state.liveArtifactSeq) return;
    state.liveArtifactError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === state.liveArtifactSeq) {
      state.loadingLiveArtifact = false;
      render();
    }
  }
}

function syncLivePolling(): void {
  if (state.liveTimer !== null) {
    window.clearInterval(state.liveTimer);
    state.liveTimer = null;
  }
  const intervalMs = state.tab === "live" ? 6000 : 15000;
  state.liveTimer = window.setInterval(() => {
    if (document.hidden) return;
    void loadLive();
    if (state.tab === "live" && state.liveEvalDir) {
      void loadLiveDetail(false);
    }
  }, intervalMs);
}

async function loadComparison(): Promise<void> {
  writeHashState();
  if (state.selectedKeys.length === 0) {
    state.comparison = null;
    state.compareError = null;
    state.loadingCompare = false;
    render();
    return;
  }
  const seq = ++state.compareSeq;
  state.loadingCompare = true;
  state.compareError = null;
  render();
  try {
    const params = new URLSearchParams();
    for (const k of state.selectedKeys) params.append("id", k);
    const data = await fetchJson<ComparisonResponse>(`/api/compare?${params.toString()}`);
    if (seq !== state.compareSeq) return;
    state.comparison = data;
    // Sync default artifact panes
    if (!data.cellKeys.includes(state.artifactLeftKey)) {
      state.artifactLeftKey = data.cellKeys[0] ?? "";
    }
    if (!data.cellKeys.includes(state.artifactRightKey)) {
      state.artifactRightKey = data.cellKeys[1] ?? "";
    }
    // Keep Diff-only toggle intuitive when switching between 1 run and 2+ runs
    if (data.cells.length < 2) state.riskDiffOnly = false;
    resolveQuickArtifacts();
  } catch (err) {
    if (seq !== state.compareSeq) return;
    state.compareError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === state.compareSeq) {
      state.loadingCompare = false;
      render();
    }
  }
}

function toggleSelectKey(key: string): void {
  const idx = state.selectedKeys.indexOf(key);
  if (idx !== -1) {
    state.selectedKeys.splice(idx, 1);
  } else {
    if (state.selectedKeys.length >= 6) return;
    const prevCount = state.selectedKeys.length;
    state.selectedKeys.push(key);
    if (prevCount === 1) state.riskDiffOnly = true;
  }
  void loadComparison();
}

function makeBaseline(key: string): void {
  const idx = state.selectedKeys.indexOf(key);
  if (idx <= 0) return;
  state.selectedKeys.splice(idx, 1);
  state.selectedKeys.unshift(key);
  void loadComparison();
}

function findMatchingArtifactPath(cell: DeepCellComparison | undefined, target: string): string {
  if (!cell) return "";
  if (target === "checks") return "__checks__";
  const exact = cell.artifacts.find((a) => a.relPath === target);
  if (exact) return exact.relPath;
  const bySuffix = cell.artifacts.find((a) => a.relPath.endsWith(`/${target}`) || a.label === target);
  return bySuffix?.relPath ?? "";
}

function resolveQuickArtifacts(): void {
  const comp = state.comparison;
  if (!comp) return;
  const leftCell = comp.cells.find((c) => c.summary.key === state.artifactLeftKey);
  const rightCell = comp.cells.find((c) => c.summary.key === state.artifactRightKey);
  if (state.artifactQuick && state.artifactQuick !== "custom") {
    state.artifactLeftPath = findMatchingArtifactPath(leftCell, state.artifactQuick);
    state.artifactRightPath = findMatchingArtifactPath(rightCell, state.artifactQuick);
  }
  if (state.artifactLeftKey && state.artifactLeftPath && state.artifactLeftPath !== "__checks__") {
    void ensureArtifactLoaded(state.artifactLeftKey, state.artifactLeftPath);
  }
  if (state.artifactRightKey && state.artifactRightPath && state.artifactRightPath !== "__checks__") {
    void ensureArtifactLoaded(state.artifactRightKey, state.artifactRightPath);
  }
}

async function ensureArtifactLoaded(cellKey: string, relPath: string): Promise<void> {
  const cacheKey = `${cellKey}::${relPath}`;
  if (state.artifactCache.has(cacheKey) || state.artifactLoading.has(cacheKey)) return;
  state.artifactLoading.add(cacheKey);
  try {
    const params = new URLSearchParams({ id: cellKey, path: relPath });
    const res = await fetchJson<ArtifactReadResult>(`/api/artifact?${params.toString()}`);
    if (state.artifactCache.size >= 40) {
      const oldestKey = state.artifactCache.keys().next().value;
      if (oldestKey !== undefined) state.artifactCache.delete(oldestKey);
    }
    state.artifactCache.set(cacheKey, res);
  } catch (err) {
    state.artifactCache.set(cacheKey, { error: err instanceof Error ? err.message : String(err) });
  } finally {
    state.artifactLoading.delete(cacheKey);
    if (state.tab === "artifacts") render();
  }
}

function getFilteredCatalogCells(): CatalogCellSummary[] {
  const all = state.catalog?.cells ?? [];
  const baselineKey = state.selectedKeys[0];
  const baselineCaseId = baselineKey
    ? (all.find((c) => c.key === baselineKey)?.caseId ??
        state.comparison?.cells.find((c) => c.summary.key === baselineKey)?.summary.caseId)
    : undefined;
  const q = state.filterSearch.trim().toLowerCase();

  const filtered = all.filter((c) => {
    if (state.sameCaseAsBaseline && baselineCaseId && c.caseId !== baselineCaseId) return false;
    if (state.filterTier && c.tier !== state.filterTier) return false;
    if (state.filterCase && c.caseId !== state.filterCase) return false;
    if (state.filterScheme && c.judgingScheme !== state.filterScheme) return false;
    if (state.filterModels.size > 0 && !state.filterModels.has(c.modelGroup)) return false;
    if (state.filterHarnesses.size > 0 && !state.filterHarnesses.has(c.harness)) return false;
    if (state.filterFlows.size > 0 && !state.filterFlows.has(shortFlow(c))) return false;
    if (q) {
      const flowTok = c.flowVersion ? `${c.flow}@${c.flowVersion}` : c.flow;
      const hay = `${c.evalId} ${c.cellId} ${c.caseId} ${c.label} ${c.modelGroup} ${c.model ?? ""} ${c.resolvedModel ?? ""} ${c.modelRevision ?? ""} ${c.effort ?? ""} ${c.profileName ?? ""} ${c.harness} ${flowTok} ${c.judgingScheme}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sortBy === "combined") return (b.meanCombined ?? -1) - (a.meanCombined ?? -1);
    if (state.sortBy === "outcome") return (b.meanOutcome ?? -1) - (a.meanOutcome ?? -1);
    if (state.sortBy === "flow") return (b.meanFlow ?? -1) - (a.meanFlow ?? -1);
    if (state.sortBy === "uncached") return (a.tokensUncached ?? Number.MAX_SAFE_INTEGER) - (b.tokensUncached ?? Number.MAX_SAFE_INTEGER);
    if (state.sortBy === "duration") return (a.durationSec || Number.MAX_SAFE_INTEGER) - (b.durationSec || Number.MAX_SAFE_INTEGER);
    return (b.createdAt || "").localeCompare(a.createdAt || "");
  });
  return filtered;
}

function renderTopbar(): HTMLElement {
  const activeSlots = (state.live?.hostSlots.activeCellSlots ?? 0) + (state.live?.hostSlots.activeJudgeSlots ?? 0);
  const byKey = new Map((state.catalog?.cells ?? []).map((c) => [c.key, c]));

  const liveBtn = el(
    "button",
    {
      className: `btn ${state.tab === "live" ? "active" : ""}`,
      type: "button",
    },
    el("span", { className: `pulse-dot ${activeSlots > 0 ? "live" : ""}` }),
    activeSlots > 0 ? `Live (${activeSlots})` : "Live",
  );
  liveBtn.addEventListener("click", () => {
    state.tab = "live";
    writeHashState();
    syncLivePolling();
    void loadLive();
    render();
  });

  const catalogBtn = el("button", { className: `btn ${state.catalogOpen ? "active" : ""}`, type: "button", text: state.catalogOpen ? "Hide Catalog" : "Show Catalog" });
  catalogBtn.addEventListener("click", () => {
    state.catalogOpen = !state.catalogOpen;
    render();
  });

  const rescanBtn = el("button", { className: "btn", type: "button", disabled: state.loadingCatalog, text: state.loadingCatalog ? "Scanning…" : "Rescan" });
  rescanBtn.addEventListener("click", () => void loadCatalog(true));

  const themeBtn = el("button", { className: "btn", type: "button", text: state.theme === "dark" ? "Light" : "Dark" });
  themeBtn.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = state.theme;
    render();
  });

  const basketChips = state.selectedKeys.map((key, idx) => {
    const c = byKey.get(key);
    const title = c ? shortRunTitle(c) : key;
    const makeBaseBtn =
      idx > 0
        ? el("button", { className: "basket-btn", type: "button", title: "Set as baseline", text: "★" })
        : null;
    makeBaseBtn?.addEventListener("click", () => makeBaseline(key));
    const removeBtn = el("button", { className: "basket-btn", type: "button", title: "Remove from comparison", text: "×" });
    removeBtn.addEventListener("click", () => toggleSelectKey(key));
    return el(
      "span",
      { className: `basket-chip ${idx === 0 ? "baseline" : ""}`, title: key },
      el("span", { className: "mono small", text: idx === 0 ? "BASE" : `#${idx + 1}` }),
      el("span", { className: "basket-chip-label", text: title }),
      makeBaseBtn,
      removeBtn,
    );
  });

  const clearBtn =
    state.selectedKeys.length > 0
      ? el("button", { className: "btn sm", type: "button", text: "Clear" })
      : null;
  clearBtn?.addEventListener("click", () => {
    state.selectedKeys = [];
    void loadComparison();
  });

  return el(
    "header",
    { className: "topbar" },
    el(
      "div",
      { className: "topbar-row" },
      el(
        "div",
        { className: "brand" },
        el("span", { className: "brand-mark", text: "ΔE" }),
        el("span", { text: "dd-eval Explorer" }),
        state.catalog
          ? el("span", {
              className: "pill num",
              text: state.filterRiskId && state.catalog.dbStats
                ? `${state.catalog.totalCells}/${state.catalog.dbStats.totalCells} runs`
                : `${state.catalog.dbStats?.totalCells ?? state.catalog.totalCells} runs`,
            })
          : null,
      ),
      el("div", { className: "toolbar" }, liveBtn, catalogBtn, rescanBtn, themeBtn),
    ),
    el(
      "div",
      { className: "basket" },
      state.selectedKeys.length === 0
        ? el("span", { className: "muted small", text: "Select 1–6 runs from the catalog to compare side-by-side (first run is Baseline)." })
        : null,
      ...basketChips,
      clearBtn,
    ),
  );
}

function renderTabs(): HTMLElement {
  const comp = state.comparison;
  const riskDiffCount = comp ? comp.alignedRisks.filter((r) => r.hasDiff).length : 0;
  const items: Array<{ id: TabId; label: string }> = [
    { id: "overview", label: "Overview & Judges" },
    { id: "stages", label: comp ? `Stages & Works (${comp.alignedStages.length})` : "Stages & Works" },
    { id: "risks", label: comp ? `Risks Matrix (${riskDiffCount} diff / ${comp.alignedRisks.length})` : "Risks Matrix" },
    { id: "artifacts", label: "Artifacts & Diff" },
    { id: "analytics", label: "Analytics" },
    { id: "live", label: "Live Runs" },
  ];
  return el(
    "nav",
    { className: "tabs" },
    ...items.map((item) => {
      const btn = el("button", { className: `tab ${state.tab === item.id ? "active" : ""}`, type: "button", text: item.label });
      btn.addEventListener("click", () => {
        state.tab = item.id;
        writeHashState();
        syncLivePolling();
        if (item.id === "live") void loadLive();
        if (item.id === "artifacts") resolveQuickArtifacts();
        if (item.id === "analytics") void loadAnalytics(false);
        render();
      });
      return btn;
    }),
  );
}

function renderSidebar(): HTMLElement {
  const facets = state.catalog?.facets;
  const searchInput = el("input", {
    type: "text",
    "data-focus-id": "catalog-search",
    placeholder: "Search case, model, eval ID…",
    value: state.filterSearch,
    style: "width: 100%;",
  }) as HTMLInputElement;
  searchInput.addEventListener("input", () => {
    state.filterSearch = searchInput.value;
    renderCatalogListOnly();
  });

  const caseSelect = el("select", { style: "flex: 1; min-width: 140px;" }, el("option", { value: "", text: "All cases" })) as HTMLSelectElement;
  for (const cid of facets?.cases ?? []) {
    const opt = el("option", { value: cid, text: cid }) as HTMLOptionElement;
    if (cid === state.filterCase) opt.selected = true;
    caseSelect.appendChild(opt);
  }
  caseSelect.addEventListener("change", () => {
    state.filterCase = caseSelect.value;
    render();
  });

  const schemeSelect = el("select", {}, el("option", { value: "", text: "All schemes" })) as HTMLSelectElement;
  for (const s of facets?.judgingSchemes ?? []) {
    const opt = el("option", { value: s, text: s }) as HTMLOptionElement;
    if (s === state.filterScheme) opt.selected = true;
    schemeSelect.appendChild(opt);
  }
  schemeSelect.addEventListener("change", () => {
    state.filterScheme = schemeSelect.value;
    render();
  });

  const riskSelect = el("select", { style: "width: 100%;" }, el("option", { value: "", text: "Any risk (SQLite filter)" })) as HTMLSelectElement;
  for (const rid of facets?.riskIds ?? []) {
    const opt = el("option", { value: rid, text: `${rid} triggered` }) as HTMLOptionElement;
    if (rid === state.filterRiskId) opt.selected = true;
    riskSelect.appendChild(opt);
  }
  riskSelect.addEventListener("change", () => {
    state.filterRiskId = riskSelect.value;
    void loadCatalog(false);
  });

  const sortSelect = el("select", {}) as HTMLSelectElement;
  for (const [val, lbl] of [
    ["newest", "Newest"],
    ["combined", "Combined ↓"],
    ["outcome", "Outcome ↓"],
    ["flow", "Flow ↓"],
    ["uncached", "Uncached ↑"],
    ["duration", "Duration ↑"],
  ]) {
    const opt = el("option", { value: val, text: lbl }) as HTMLOptionElement;
    if (val === state.sortBy) opt.selected = true;
    sortSelect.appendChild(opt);
  }
  sortSelect.addEventListener("change", () => {
    state.sortBy = sortSelect.value as typeof state.sortBy;
    render();
  });

  const tierRow = el("div", { className: "filter-row" });
  const allTier = el("button", { className: `chip-filter ${!state.filterTier ? "selected" : ""}`, type: "button", text: "All" });
  allTier.addEventListener("click", () => {
    state.filterTier = "";
    render();
  });
  tierRow.appendChild(allTier);
  for (const t of facets?.tiers ?? []) {
    const chip = el("button", { className: `chip-filter ${state.filterTier === t ? "selected" : ""}`, type: "button", text: t });
    chip.addEventListener("click", () => {
      state.filterTier = state.filterTier === t ? "" : t;
      render();
    });
    tierRow.appendChild(chip);
  }

  const modelRow = el("div", { className: "filter-row" });
  for (const m of facets?.models ?? []) {
    const chip = el("button", { className: `chip-filter ${state.filterModels.has(m) ? "selected" : ""}`, type: "button", text: m });
    chip.addEventListener("click", () => {
      if (state.filterModels.has(m)) state.filterModels.delete(m);
      else state.filterModels.add(m);
      render();
    });
    modelRow.appendChild(chip);
  }

  const flowRow = el("div", { className: "filter-row" });
  for (const f of facets?.flows ?? []) {
    const chip = el("button", { className: `chip-filter ${state.filterFlows.has(f) ? "selected" : ""}`, type: "button", text: f });
    chip.addEventListener("click", () => {
      if (state.filterFlows.has(f)) state.filterFlows.delete(f);
      else state.filterFlows.add(f);
      render();
    });
    flowRow.appendChild(chip);
  }

  const harnessRow = el("div", { className: "filter-row" });
  for (const h of facets?.harnesses ?? []) {
    const chip = el("button", { className: `chip-filter ${state.filterHarnesses.has(h) ? "selected" : ""}`, type: "button", text: h });
    chip.addEventListener("click", () => {
      if (state.filterHarnesses.has(h)) state.filterHarnesses.delete(h);
      else state.filterHarnesses.add(h);
      render();
    });
    harnessRow.appendChild(chip);
  }

  const sameCaseCheck = el("input", { type: "checkbox", checked: state.sameCaseAsBaseline }) as HTMLInputElement;
  sameCaseCheck.addEventListener("change", () => {
    state.sameCaseAsBaseline = sameCaseCheck.checked;
    render();
  });

  const listWrap = el("div", { id: "catalog-list", className: "catalog-list" });
  populateCatalogList(listWrap);

  return el(
    "aside",
    { className: "sidebar" },
    el(
      "div",
      { className: "sidebar-filters" },
      searchInput,
      tierRow,
      el("div", { className: "filter-row" }, caseSelect),
      el("div", { className: "filter-row" }, schemeSelect, sortSelect),
      facets?.riskIds && facets.riskIds.length > 0 ? el("div", { className: "filter-row" }, riskSelect) : null,
      facets && facets.models.length > 0 ? modelRow : null,
      facets?.harnesses && facets.harnesses.length > 0 ? harnessRow : null,
      facets && facets.flows.length > 0 ? flowRow : null,
      state.selectedKeys.length > 0
        ? el("label", { className: "check-label" }, sameCaseCheck, "Same case as baseline")
        : null,
    ),
    listWrap,
  );
}

function populateCatalogList(container: HTMLElement): void {
  const cells = getFilteredCatalogCells();
  if (state.catalogError) {
    container.replaceChildren(el("div", { className: "warning-banner", text: state.catalogError }));
    return;
  }
  if (!state.catalog) {
    container.replaceChildren(el("div", { className: "muted small", style: "padding: 12px;", text: "Loading catalog…" }));
    return;
  }
  if (cells.length === 0) {
    container.replaceChildren(el("div", { className: "muted small", style: "padding: 12px;", text: "No runs match the current filters." }));
    return;
  }
  const nodes = cells.map((c) => {
    const selIdx = state.selectedKeys.indexOf(c.key);
    const isSel = selIdx !== -1;
    const cb = el("input", { type: "checkbox", checked: isSel, disabled: !isSel && state.selectedKeys.length >= 6 }) as HTMLInputElement;
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => toggleSelectKey(c.key));
    const card = el(
      "div",
      { className: `run-card ${isSel ? "selected" : ""}` },
      cb,
      el(
        "div",
        { className: "run-card-body" },
        el("div", { className: "run-card-title", title: `${c.evalId} / ${c.cellId}`, text: shortModel(c) }),
        formatExactModel(c) ? el("div", { className: "mono small muted", text: formatExactModel(c) }) : null,
        el(
          "div",
          { className: "run-card-meta" },
          c.tier ? el("span", { className: "pill info", text: c.tier }) : null,
          el("span", { className: "mono", text: shortFlow(c) }),
          el("span", { className: "muted", text: c.judgingScheme }),
        ),
        el(
          "div",
          { className: "run-card-meta" },
          el("span", { text: c.caseId }),
          el("span", { className: "num", text: `${fmtTokens(c.tokensUncached)} uncached` }),
          el("span", { className: "num", text: fmtDurationSec(c.durationSec) }),
        ),
        el(
          "div",
          { className: "run-card-meta" },
          c.allChecksPassed ? el("span", { className: "pill ok", text: "Checks OK" }) : el("span", { className: "pill bad", text: "Checks FAIL" }),
          c.judgeCount > 0
            ? c.allEssentialPassed
              ? el("span", { className: "pill ok", text: "Ess OK" })
              : el("span", { className: "pill warn", text: "Ess FAIL" })
            : el("span", { className: "pill", text: "Unjudged" }),
          c.riskSummary
            ? el("span", {
                className: `pill ${c.riskSummary.criticalTriggered > 0 ? "bad" : c.riskSummary.materialTriggered > 0 ? "warn" : "ok"}`,
                text: `C${c.riskSummary.criticalTriggered}/M${c.riskSummary.materialTriggered}/S${c.riskSummary.strongTriggered}`,
              })
            : null,
          isSel ? el("span", { className: "pill info", text: selIdx === 0 ? "BASE" : `#${selIdx + 1}` }) : null,
        ),
      ),
      el(
        "div",
        { className: "run-card-score" },
        el("div", { className: "big", text: c.meanCombined !== null ? fmtNum(c.meanCombined) : "—" }),
        el("div", {
          className: "sub num",
          text: c.judgeCount > 0 ? `${c.judgeCount}j ±${fmtNum(c.judgeSpread)}` : "no judge",
        }),
      ),
    );
    card.addEventListener("click", () => toggleSelectKey(c.key));
    return card;
  });
  container.replaceChildren(...nodes);
}

function renderCatalogListOnly(): void {
  const existing = document.getElementById("catalog-list");
  if (existing) populateCatalogList(existing);
}

function renderCellColumnHeader(cell: DeepCellComparison, idx: number): HTMLElement {
  const c = cell.summary;
  return el(
    "th",
    { style: "min-width: 175px;" },
    el(
      "div",
      { style: "display: flex; align-items: center; gap: 5px; margin-bottom: 2px;" },
      el("span", { className: `pill ${idx === 0 ? "info" : ""}`, text: idx === 0 ? "BASE" : `#${idx + 1}` }),
      c.tier ? el("span", { className: "pill", text: c.tier }) : null,
    ),
    el("div", { style: "color: var(--text); font-weight: 700;", text: shortModel(c) }),
    formatExactModel(c) ? el("div", { className: "mono small muted", text: formatExactModel(c) }) : null,
    el("div", { className: "mono small muted", text: `${shortFlow(c)} · ${c.judgingScheme}` }),
  );
}

function renderOverviewTab(comp: ComparisonResponse): HTMLElement {
  const wrap = el("div", { style: "display: flex; flex-direction: column; gap: 14px;" });
  if (!comp.sameCase) {
    wrap.appendChild(
      el("div", {
        className: "warning-banner",
        text: `Comparing runs from different cases (${comp.caseIds.join(", ")}). Criteria and risk rows are unioned where present.`,
      }),
    );
  }
  const base = comp.cells[0]?.summary;

  // KPI Matrix
  const kpiRows: Array<{
    label: string;
    render: (cell: DeepCellComparison, c: CatalogCellSummary, isBase: boolean) => HTMLElement;
  }> = [
    {
      label: "Combined Score (mean)",
      render: (_cell, c, isBase) =>
        el(
          "span",
          { className: "num", style: "font-weight: 700; font-size: 13.5px;" },
          fmtNum(c.meanCombined),
          !isBase ? deltaBadge(c.meanCombined, base?.meanCombined, true, (d) => d.toFixed(1)) : null,
          c.judgeSpread !== null ? el("span", { className: "muted small", text: `  (±${fmtNum(c.judgeSpread)}, ${c.judgeCount}j)` }) : null,
        ),
    },
    {
      label: "Outcome Score (60%)",
      render: (_cell, c, isBase) =>
        el("span", { className: "num" }, fmtNum(c.meanOutcome), !isBase ? deltaBadge(c.meanOutcome, base?.meanOutcome, true, (d) => d.toFixed(1)) : null),
    },
    {
      label: "Flow Score (40%)",
      render: (_cell, c, isBase) =>
        el("span", { className: "num" }, fmtNum(c.meanFlow), !isBase ? deltaBadge(c.meanFlow, base?.meanFlow, true, (d) => d.toFixed(1)) : null),
    },
    {
      label: "Checks / Essential",
      render: (_cell, c) =>
        el(
          "div",
          { style: "display: flex; gap: 5px; flex-wrap: wrap;" },
          el("span", { className: `pill ${c.allChecksPassed ? "ok" : "bad"}`, text: c.allChecksPassed ? "Checks PASS" : "Checks FAIL" }),
          c.judgeCount > 0
            ? el("span", { className: `pill ${c.allEssentialPassed ? "ok" : "warn"}`, text: c.allEssentialPassed ? "Ess PASS" : "Ess FAIL" })
            : el("span", { className: "pill", text: "No judge" }),
        ),
    },
    {
      label: "Duration",
      render: (_cell, c, isBase) =>
        el("span", { className: "num" }, fmtDurationSec(c.durationSec), !isBase ? deltaBadge(c.durationSec, base?.durationSec, false, (d) => `${d.toFixed(0)}s`) : null),
    },
    {
      label: "Tokens — Total",
      render: (_cell, c, isBase) =>
        el("span", { className: "num" }, fmtTokens(c.tokensTotal), !isBase ? deltaBadge(c.tokensTotal, base?.tokensTotal, false, (d) => fmtTokens(Math.abs(d)).replace(/^/, d < 0 ? "-" : "")) : null),
    },
    {
      label: "Tokens — Uncached",
      render: (_cell, c, isBase) =>
        el("span", { className: "num" }, fmtTokens(c.tokensUncached), !isBase ? deltaBadge(c.tokensUncached, base?.tokensUncached, false, (d) => fmtTokens(Math.abs(d)).replace(/^/, d < 0 ? "-" : "")) : null),
    },
    {
      label: "Cache Hit %",
      render: (_cell, c, isBase) =>
        el("span", { className: "num" }, c.cacheHitPct !== null ? `${fmtNum(c.cacheHitPct)}%` : "—", !isBase ? deltaBadge(c.cacheHitPct, base?.cacheHitPct, true, (d) => `${d.toFixed(1)}%`) : null),
    },
    {
      label: "Works / Repairs / HITL",
      render: (_cell, c, isBase) =>
        el(
          "span",
          { className: "num" },
          `${c.totalWorks}w · ${c.repairRounds}r · ${c.hitlTurns}h`,
          !isBase ? deltaBadge(c.repairRounds, base?.repairRounds, false, (d) => `${d}r`) : null,
        ),
    },
    {
      label: "Accounts / Quota Wait",
      render: (cell) => {
        const tel = cell.accountTelemetry;
        if (!tel || (tel.accountsUsed.length === 0 && tel.accountSwitches === 0 && tel.quotaWaitCount === 0)) {
          return el("span", { className: "muted", text: "—" });
        }
        const parts = [
          tel.accountsUsed.length > 0 ? tel.accountsUsed.join(", ") : null,
          tel.accountSwitches > 0 ? `${tel.accountSwitches} sw` : null,
          tel.quotaWaitCount > 0 ? `wait ${tel.quotaWaitCount} (${fmtDurationSec(tel.quotaWaitSec)})` : null,
        ].filter(Boolean);
        return el("span", { className: "mono small", text: parts.join(" · ") });
      },
    },
    {
      label: "Risks (Crit / Mat / Strong)",
      render: (_cell, c) =>
        c.riskSummary
          ? el(
              "span",
              { className: "num" },
              el("span", { className: `pill ${c.riskSummary.criticalTriggered > 0 ? "bad" : "ok"}`, text: `C:${c.riskSummary.criticalTriggered}` }),
              " ",
              el("span", { className: `pill ${c.riskSummary.materialTriggered > 0 ? "warn" : "ok"}`, text: `M:${c.riskSummary.materialTriggered}` }),
              " ",
              el("span", { className: "pill strong", text: `S:${c.riskSummary.strongTriggered}` }),
            )
          : el("span", { className: "muted", text: "No audit" }),
    },
    {
      label: "Exact Model",
      render: (_cell, c) =>
        el(
          "div",
          { style: "display: flex; gap: 4px; flex-wrap: wrap; align-items: center;" },
          el("span", {
            className: "mono small",
            text:
              c.resolvedModel && c.resolvedModel !== c.model
                ? `${c.resolvedModel}${c.model ? ` (req: ${c.model})` : ""}`
                : (c.model ?? "—"),
          }),
          c.modelRevision ? el("span", { className: "pill info", text: `rev ${c.modelRevision}` }) : null,
          c.effort ? el("span", { className: "pill", text: `effort: ${c.effort}` }) : null,
        ),
    },
    {
      label: "Profile / Stage Models",
      render: (cell, c) => {
        const stageModels = cell.stages.filter((s) => s.models.length > 0);
        return el(
          "div",
          { style: "display: flex; flex-direction: column; gap: 2px;" },
          el("span", { className: "mono small", text: c.profileName ?? "—" }),
          ...stageModels.map((s) =>
            el("span", { className: "mono small muted", text: `${s.stageId}: ${s.models.join(", ")}` }),
          ),
        );
      },
    },
    {
      label: "Eval ID",
      render: (_cell, c) => el("span", { className: "mono small muted", text: c.evalId }),
    },
    {
      label: "Harness",
      render: (_cell, c) => el("span", { className: "pill info", text: c.harness }),
    },
    {
      label: "Flow / Commit",
      render: (_cell, c) => el("span", { className: "mono small", text: `${shortFlow(c)}${c.flowCommit ? ` (${c.flowCommit})` : ""}` }),
    },
    {
      label: "Scheme & Auditor",
      render: (_cell, c) => el("span", { className: "mono small", text: `${c.judgingScheme}${c.auditor ? ` · ${c.auditor}` : ""}` }),
    },
    {
      label: "Created",
      render: (_cell, c) => el("span", { className: "small muted num", text: c.createdAt ? `${c.createdAt.slice(0, 16).replace("T", " ")} UTC` : "—" }),
    },
  ];

  const kpiTable = el(
    "table",
    { className: "grid" },
    el("thead", {}, el("tr", {}, el("th", { className: "sticky-col", text: "Metric" }), ...comp.cells.map(renderCellColumnHeader))),
    el(
      "tbody",
      {},
      ...kpiRows.map((r) =>
        el(
          "tr",
          {},
          el("td", { className: "sticky-col", style: "font-weight: 600;", text: r.label }),
          ...comp.cells.map((cell, idx) => el("td", {}, r.render(cell, cell.summary, idx === 0))),
        ),
      ),
    ),
  );
  wrap.appendChild(
    el(
      "section",
      { className: "panel" },
      el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: "KPI Summary (deltas vs Baseline)" })),
      el("div", { className: "table-wrap" }, kpiTable),
    ),
  );

  // Per-Judge Scores
  const allJudges = Array.from(new Set(comp.cells.flatMap((c) => c.summary.judges.map((j) => `${j.judge}${j.judgeEffort ? `@${j.judgeEffort}` : ""}`)))).sort();
  if (allJudges.length > 0) {
    const judgeTable = el(
      "table",
      { className: "grid" },
      el("thead", {}, el("tr", {}, el("th", { className: "sticky-col", text: "Judge" }), ...comp.cells.map(renderCellColumnHeader))),
      el(
        "tbody",
        {},
        ...allJudges.map((jk) =>
          el(
            "tr",
            {},
            el("td", { className: "sticky-col mono small", text: jk }),
            ...comp.cells.map((cell) => {
              const row = cell.summary.judges.find((j) => `${j.judge}${j.judgeEffort ? `@${j.judgeEffort}` : ""}` === jk);
              if (!row) return el("td", { className: "muted", text: "—" });
              return el(
                "td",
                {},
                el("div", { className: "num", style: "font-weight: 700;", text: fmtNum(row.combinedScore) }),
                el("div", { className: "small muted num", text: `O:${fmtNum(row.outcomeScore)} · F:${fmtNum(row.flowScore)}` }),
                row.judgeFailed ? el("span", { className: "pill bad", text: "FAILED" }) : !row.allEssentialPassed ? el("span", { className: "pill warn", text: "Ess FAIL" }) : null,
              );
            }),
          ),
        ),
      ),
    );
    wrap.appendChild(
      el(
        "section",
        { className: "panel" },
        el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: "Per-Judge Scores" })),
        el("div", { className: "table-wrap" }, judgeTable),
      ),
    );
  }

  // Critical Defects
  const defectCount = comp.cells.reduce(
    (acc, cell) =>
      acc +
      Object.values(cell.stageJudgments).reduce(
        (sAcc, jMap) => sAcc + Object.values(jMap).reduce((jAcc, sj) => jAcc + (sj.criticalDefects?.length ?? 0), 0),
        0,
      ),
    0,
  );
  if (defectCount > 0) {
    const defectCards = comp.cells.map((cell, idx) => {
      const items: Array<{ stage: string; judge: string; severity: string; attribution: string; message: string; evidence?: string }> = [];
      for (const [stage, jMap] of Object.entries(cell.stageJudgments)) {
        for (const [judge, sj] of Object.entries(jMap)) {
          for (const def of sj.criticalDefects ?? []) {
            items.push({ stage: def.stage || stage, judge, severity: def.severity, attribution: def.attribution, message: def.message, evidence: def.evidence });
          }
        }
      }
      return el(
        "div",
        { className: "detail-card" },
        el(
          "div",
          { className: "detail-card-head" },
          el("span", { text: `${idx === 0 ? "BASE" : `#${idx + 1}`} ${shortModel(cell.summary)}` }),
          el("span", { className: `pill ${items.length > 0 ? "bad" : "ok"}`, text: `${items.length} defects` }),
        ),
        ...(items.length === 0
          ? [el("div", { className: "muted small", text: "No critical defects recorded." })]
          : items.slice(0, 30).map((def) =>
              el(
                "div",
                { style: "border-top: 1px solid var(--border-subtle); padding-top: 6px;" },
                el(
                  "div",
                  { style: "display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-bottom: 3px;" },
                  el("span", { className: `pill ${def.severity === "critical" ? "bad" : "warn"}`, text: def.severity }),
                  el("span", { className: "pill", text: def.stage }),
                  el("span", { className: "pill", text: def.attribution }),
                  el("span", { className: "mono small muted", text: def.judge }),
                ),
                el("div", { className: "evidence-text", text: def.message }),
                def.evidence ? el("div", { className: "small muted mono", style: "margin-top: 2px;", text: def.evidence }) : null,
              ),
            )),
        items.length > 30
          ? el("div", { className: "small muted", text: `(+${items.length - 30} more defects)` })
          : null,
      );
    });
    wrap.appendChild(
      el(
        "section",
        { className: "panel" },
        el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: `Critical Defects (${defectCount})` })),
        el("div", { className: "panel-body" }, el("div", { className: "side-grid" }, ...defectCards)),
      ),
    );
  }

  // Criteria Matrix
  if (comp.alignedCriteria.length > 0) {
    const tbody = el("tbody");
    let lastGroup = "";
    for (const row of comp.alignedCriteria) {
      const group = `${row.stage} · ${row.axis.toUpperCase()}`;
      if (group !== lastGroup) {
        lastGroup = group;
        tbody.appendChild(el("tr", { className: "group-row" }, el("td", { colspan: String(comp.cells.length + 1), text: group })));
      }
      const rk = `${row.stage}::${row.axis}::${row.id}`;
      const expanded = state.expandedCriteria.has(rk);
      const baseMean = comp.cells[0] ? row.scoresByCell[comp.cells[0].summary.key]?.mean : null;
      const tr = el(
        "tr",
        { className: "clickable" },
        el(
          "td",
          { className: "sticky-col" },
          el(
            "div",
            { style: "display: flex; align-items: center; gap: 5px;" },
            el("span", { className: "mono small", style: "font-weight: 700;", text: `${expanded ? "▾" : "▸"} ${row.id}` }),
            row.essential ? el("span", { className: "pill warn", text: "ESS" }) : null,
            el("span", { className: "muted small num", text: `w${row.weight}` }),
          ),
          row.description ? el("div", { className: "small muted", text: row.description }) : null,
        ),
        ...comp.cells.map((cell, idx) => {
          const sc = row.scoresByCell[cell.summary.key];
          if (!sc || sc.mean === null) return el("td", { className: "muted", text: "—" });
          return el(
            "td",
            {},
            el(
              "span",
              { className: "num", style: "font-weight: 700;" },
              fmtNum(sc.mean),
              idx > 0 ? deltaBadge(sc.mean, baseMean, true, (d) => d.toFixed(1)) : null,
            ),
            sc.essentialPassed === false ? el("span", { className: "pill bad", style: "margin-left: 5px;", text: "FAIL" }) : null,
            el("div", { className: "small muted num", text: `${fmtNum(sc.min)}..${fmtNum(sc.max)} (${Object.keys(sc.byJudge).length}j)` }),
          );
        }),
      );
      tr.addEventListener("click", () => {
        if (state.expandedCriteria.has(rk)) state.expandedCriteria.delete(rk);
        else state.expandedCriteria.add(rk);
        render();
      });
      tbody.appendChild(tr);

      if (expanded) {
        const cards = comp.cells.map((cell, idx) => {
          const sc = row.scoresByCell[cell.summary.key];
          const entries = Object.entries(sc?.byJudge ?? {});
          return el(
            "div",
            { className: "detail-card" },
            el("div", { className: "detail-card-head" }, el("span", { text: `${idx === 0 ? "BASE" : `#${idx + 1}`} ${shortModel(cell.summary)}` }), el("span", { className: "mono small", text: shortFlow(cell.summary) })),
            ...(entries.length === 0
              ? [el("div", { className: "muted small", text: "No judge rationale recorded." })]
              : entries.map(([judge, jsc]) =>
                  el(
                    "div",
                    { style: "border-top: 1px solid var(--border-subtle); padding-top: 6px;" },
                    el(
                      "div",
                      { style: "display: flex; justify-content: space-between; gap: 6px;" },
                      el("span", { className: "mono small", style: "font-weight: 700;", text: judge }),
                      el("span", { className: `pill ${jsc.passedEssential ? "ok" : "bad"}`, text: fmtNum(jsc.score) }),
                    ),
                    el("div", { className: "evidence-text", text: jsc.rationale }),
                    jsc.evidence.length > 0
                      ? el("div", { className: "small muted mono", style: "margin-top: 3px;", text: jsc.evidence.slice(0, 4).join(" | ") })
                      : null,
                  ),
                )),
          );
        });
        tbody.appendChild(el("tr", { className: "detail-row" }, el("td", { colspan: String(comp.cells.length + 1) }, el("div", { className: "side-grid" }, ...cards))));
      }
    }

    wrap.appendChild(
      el(
        "section",
        { className: "panel" },
        el(
          "div",
          { className: "panel-header" },
          el("div", { className: "panel-title", text: "Criteria Matrix (click row for judge rationales)" }),
        ),
        el(
          "div",
          { className: "table-wrap" },
          el(
            "table",
            { className: "grid" },
            el("thead", {}, el("tr", {}, el("th", { className: "sticky-col", text: "Criterion" }), ...comp.cells.map(renderCellColumnHeader))),
            tbody,
          ),
        ),
      ),
    );
  }

  return wrap;
}

function renderStagesTab(comp: ComparisonResponse): HTMLElement {
  const wrap = el("div", { style: "display: flex; flex-direction: column; gap: 14px;" });
  if (comp.alignedStages.length === 0) {
    wrap.appendChild(el("div", { className: "panel empty", text: "No coordinator.sqlite stage breakdowns available for selected runs." }));
    return wrap;
  }

  const maxStageDur = Math.max(
    1,
    ...comp.cells.flatMap((c) => c.stages.map((s) => s.durationMs)),
  );
  const tbody = el("tbody");

  for (const stageId of comp.alignedStages) {
    const expanded = state.expandedStages.has(stageId);
    const baseStage = comp.cells[0]?.stages.find((s) => s.stageId === stageId);
    const tr = el(
      "tr",
      { className: "clickable" },
      el(
        "td",
        { className: "sticky-col" },
        el("div", { className: "mono", style: "font-weight: 700;", text: `${expanded ? "▾" : "▸"} ${stageId}` }),
        el("div", { className: "small muted", text: "Click for work breakdown" }),
      ),
      ...comp.cells.map((cell, idx) => {
        const st = cell.stages.find((s) => s.stageId === stageId);
        if (!st) return el("td", { className: "muted", text: "not visited" });
        const pct = Math.min(100, Math.round((st.durationMs / maxStageDur) * 100));
        return el(
          "td",
          {},
          el(
            "div",
            { style: "display: flex; align-items: center; gap: 5px; flex-wrap: wrap;" },
            el("span", { className: "num", style: "font-weight: 700;", text: fmtDurationSec(st.durationMs / 1000) }),
            idx > 0 && baseStage ? deltaBadge(st.durationMs / 1000, baseStage.durationMs / 1000, false, (d) => `${d.toFixed(0)}s`) : null,
            st.visits > 1 ? el("span", { className: "pill info", text: `×${st.visits}` }) : null,
          ),
          el("div", {
            className: "small num",
            text: `uncached ${fmtTokens(st.tokensUncached)} / total ${fmtTokens(st.tokensTotal)}${st.cacheHitPct !== null ? ` (${fmtNum(st.cacheHitPct)}% hit)` : ""}`,
          }),
          el("div", {
            className: "small muted num",
            text: `${st.worksDone}/${st.workCount} works${st.worksFailed > 0 ? ` (${st.worksFailed} fail)` : ""}${st.repairRounds > 0 ? ` · ${st.repairRounds} repairs` : ""}`,
          }),
          st.models.length > 0 ? el("div", { className: "small mono muted", text: st.models.join(", ") }) : null,
          el("div", { className: "mini-bar-wrap" }, el("div", { className: "mini-bar", style: `width: ${pct}%;` })),
        );
      }),
    );
    tr.addEventListener("click", () => {
      if (state.expandedStages.has(stageId)) state.expandedStages.delete(stageId);
      else state.expandedStages.add(stageId);
      render();
    });
    tbody.appendChild(tr);

    if (expanded) {
      const cards = comp.cells.map((cell, idx) => {
        const st = cell.stages.find((s) => s.stageId === stageId);
        return el(
          "div",
          { className: "detail-card" },
          el("div", { className: "detail-card-head" }, el("span", { text: `${idx === 0 ? "BASE" : `#${idx + 1}`} ${shortModel(cell.summary)}` }), el("span", { className: "mono small", text: `${st?.works.length ?? 0} works` })),
          ...(st && st.works.length > 0
            ? st.works.map((w) =>
                el(
                  "div",
                  { style: "border-top: 1px solid var(--border-subtle); padding-top: 5px;" },
                  el(
                    "div",
                    { style: "display: flex; justify-content: space-between; gap: 6px; align-items: center;" },
                    el("span", { className: "mono small", style: "font-weight: 600;", text: `#${w.seq} ${w.slug}` }),
                    el("span", { className: `pill ${w.status === "done" ? "ok" : w.status === "failed" ? "bad" : "warn"}`, text: w.outcome || w.status }),
                  ),
                  el("div", {
                    className: "small muted num",
                    text: `${fmtDurationSec(w.durationMs / 1000)} · uncached ${fmtTokens(w.tokensUncached)} / tot ${fmtTokens(w.tokensTotal)}${w.repairRound > 0 ? ` · repair ${w.repairRound}` : ""}${w.model ? ` · ${w.model}` : ""}${w.effort ? ` @${w.effort}` : ""}`,
                  }),
                  w.error ? el("div", { className: "small", style: "color: var(--bad);", text: w.error }) : null,
                ),
              )
            : [el("div", { className: "muted small", text: "Stage not visited." })]),
        );
      });
      tbody.appendChild(el("tr", { className: "detail-row" }, el("td", { colspan: String(comp.cells.length + 1) }, el("div", { className: "side-grid" }, ...cards))));
    }
  }

  wrap.appendChild(
    el(
      "section",
      { className: "panel" },
      el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: "Aligned Stage Pipeline (wall duration & normalized tokens)" })),
      el(
        "div",
        { className: "table-wrap" },
        el(
          "table",
          { className: "grid" },
          el("thead", {}, el("tr", {}, el("th", { className: "sticky-col", text: "Stage" }), ...comp.cells.map(renderCellColumnHeader))),
          tbody,
        ),
      ),
    ),
  );
  return wrap;
}

function renderRiskStatusPill(stateCell: AlignedRiskRow["byCell"][string] | undefined): HTMLElement {
  const f = stateCell?.finding;
  if (!f) return el("span", { className: "pill", text: "—" });
  const sevShort = (s: string) => (s === "critical" ? "CRIT" : s === "material" ? "MAT" : "STR");
  if (f.status === "triggered") {
    const eff = stateCell.effectiveSeverity ?? f.severity;
    const cls = eff === "critical" ? "bad" : eff === "material" ? "warn" : "strong";
    const text = eff !== f.severity ? `TRIG ${sevShort(f.severity)}→${sevShort(eff)}` : `TRIG ${sevShort(eff)}`;
    return el("span", { className: `pill ${cls}`, text });
  }
  if (f.status === "mitigated") return el("span", { className: "pill ok", text: "MITIGATED" });
  if (f.status === "not_applicable") return el("span", { className: "pill", text: "N/A" });
  return el("span", { className: "pill warn", text: "N/E" });
}

function renderRisksTab(comp: ComparisonResponse): HTMLElement {
  const wrap = el("div", { style: "display: flex; flex-direction: column; gap: 12px;" });
  const diffCheck = el("input", { type: "checkbox", checked: state.riskDiffOnly }) as HTMLInputElement;
  diffCheck.addEventListener("change", () => {
    state.riskDiffOnly = diffCheck.checked;
    render();
  });
  const trigCheck = el("input", { type: "checkbox", checked: state.riskTriggeredOnly }) as HTMLInputElement;
  trigCheck.addEventListener("change", () => {
    state.riskTriggeredOnly = trigCheck.checked;
    render();
  });
  const search = el("input", { type: "text", "data-focus-id": "risk-search", placeholder: "Search risk ID / title…", value: state.riskSearch }) as HTMLInputElement;
  search.addEventListener("input", () => {
    state.riskSearch = search.value;
    render();
  });
  const sevSel = el(
    "select",
    {},
    el("option", { value: "", text: "All severities" }),
    el("option", { value: "critical", text: "critical" }),
    el("option", { value: "material", text: "material" }),
    el("option", { value: "strong", text: "strong" }),
  ) as HTMLSelectElement;
  sevSel.value = state.riskSeverity;
  sevSel.addEventListener("change", () => {
    state.riskSeverity = sevSel.value;
    render();
  });

  const domainRow = el("div", { className: "filter-row" });
  const allDom = el("button", { className: `chip-filter ${!state.riskDomain ? "selected" : ""}`, type: "button", text: `All (${comp.alignedRisks.length})` });
  allDom.addEventListener("click", () => {
    state.riskDomain = "";
    render();
  });
  domainRow.appendChild(allDom);
  for (const d of comp.riskDomains) {
    const b = el("button", { className: `chip-filter ${state.riskDomain === d.id ? "selected" : ""}`, type: "button", text: `${d.id} (${d.count})` });
    b.addEventListener("click", () => {
      state.riskDomain = state.riskDomain === d.id ? "" : d.id;
      render();
    });
    domainRow.appendChild(b);
  }

  const q = state.riskSearch.trim().toLowerCase();
  const filtered = comp.alignedRisks.filter((r) => {
    if (state.riskDiffOnly && comp.cells.length > 1 && !r.hasDiff) return false;
    if (state.riskTriggeredOnly && !r.anyTriggered) return false;
    if (state.riskDomain && r.domain !== state.riskDomain) return false;
    if (state.riskSeverity && r.catalogSeverity !== state.riskSeverity) return false;
    if (q && !`${r.id} ${r.title} ${r.domainTitle}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const tbody = el("tbody");
  let lastDom = "";
  for (const r of filtered) {
    if (r.domain !== lastDom) {
      lastDom = r.domain;
      tbody.appendChild(el("tr", { className: "group-row" }, el("td", { colspan: String(comp.cells.length + 1), text: `${r.domain} — ${r.domainTitle}` })));
    }
    const expanded = state.expandedRisks.has(r.id);
    const tr = el(
      "tr",
      { className: "clickable" },
      el(
        "td",
        { className: "sticky-col" },
        el(
          "div",
          { style: "display: flex; align-items: center; gap: 5px; flex-wrap: wrap;" },
          el("span", { className: "mono small", style: "font-weight: 700;", text: `${expanded ? "▾" : "▸"} ${r.id}` }),
          el("span", {
            className: `pill ${r.catalogSeverity === "critical" ? "bad" : r.catalogSeverity === "material" ? "warn" : "strong"}`,
            text: r.catalogSeverity,
          }),
          r.hasDiff ? el("span", { className: "pill info", text: "DIFF" }) : null,
        ),
        el("div", { className: "small", style: "margin-top: 2px;", text: r.title }),
      ),
      ...comp.cells.map((cell) => {
        const sc = r.byCell[cell.summary.key];
        return el(
          "td",
          {},
          renderRiskStatusPill(sc),
          sc?.finding?.stagesAffected?.length
            ? el("div", { className: "small mono muted", style: "margin-top: 3px;", text: sc.finding.stagesAffected.join(", ") })
            : null,
          sc?.disputes?.length ? el("span", { className: "pill info", style: "margin-top: 3px;", text: `${sc.disputes.length} dispute` }) : null,
        );
      }),
    );
    tr.addEventListener("click", () => {
      if (state.expandedRisks.has(r.id)) state.expandedRisks.delete(r.id);
      else state.expandedRisks.add(r.id);
      render();
    });
    tbody.appendChild(tr);

    if (expanded) {
      const cards = comp.cells.map((cell, idx) => {
        const sc = r.byCell[cell.summary.key];
        return el(
          "div",
          { className: "detail-card" },
          el("div", { className: "detail-card-head" }, el("span", { text: `${idx === 0 ? "BASE" : `#${idx + 1}`} ${shortModel(cell.summary)}` }), renderRiskStatusPill(sc)),
          sc?.finding
            ? el(
                "div",
                { style: "display: flex; flex-direction: column; gap: 4px;" },
                sc.finding.summary ? el("div", { className: "small", style: "font-weight: 600;", text: sc.finding.summary }) : null,
                el("div", { className: "evidence-text", text: sc.finding.evidence || "(no evidence)" }),
              )
            : el("div", { className: "muted small", text: "No audit finding recorded." }),
          ...(sc?.disputes ?? []).map((d) =>
            el(
              "div",
              { className: "warning-banner", style: "margin-top: 4px;" },
              el("div", { className: "mono small", style: "font-weight: 700;", text: `Dispute · ${d.judge} (${d.stage})` }),
              el("div", { className: "small", text: d.reason }),
            ),
          ),
        );
      });
      tbody.appendChild(
        el(
          "tr",
          { className: "detail-row" },
          el(
            "td",
            { colspan: String(comp.cells.length + 1) },
            r.bodyPreview ? el("div", { className: "evidence-text", style: "margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px solid var(--border-subtle);", text: r.bodyPreview }) : null,
            el("div", { className: "side-grid" }, ...cards),
          ),
        ),
      );
    }
  }

  wrap.appendChild(
    el(
      "section",
      { className: "panel" },
      el(
        "div",
        { className: "panel-header" },
        el("div", { className: "panel-title", text: `Risks Matrix (${filtered.length} shown of ${comp.alignedRisks.length})` }),
        el(
          "div",
          { className: "filter-row" },
          el("label", { className: "check-label" }, diffCheck, "Diff only"),
          el("label", { className: "check-label" }, trigCheck, "Triggered only"),
          sevSel,
          search,
        ),
      ),
      el("div", { style: "padding: 8px 14px; border-bottom: 1px solid var(--border-subtle);" }, domainRow),
      filtered.length === 0
        ? el("div", { className: "empty", text: "No risk entries match current filters. Try unchecking 'Diff only'." })
        : el(
            "div",
            { className: "table-wrap" },
            el(
              "table",
              { className: "grid" },
              el("thead", {}, el("tr", {}, el("th", { className: "sticky-col", text: "Risk" }), ...comp.cells.map(renderCellColumnHeader))),
              tbody,
            ),
          ),
    ),
  );
  return wrap;
}

function renderCodeContent(relPath: string, content: string): HTMLElement {
  const isDiff = relPath.endsWith(".patch") || relPath.endsWith(".diff");
  if (isDiff) {
    const box = el("div", { className: "code-box" });
    const lines = content.split("\n");
    const MAX_DIFF_LINES = 4000;
    for (const line of lines.slice(0, MAX_DIFF_LINES)) {
      let cls = "diff-line";
      if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) cls += " hdr";
      else if (line.startsWith("@@")) cls += " hunk";
      else if (line.startsWith("+")) cls += " add";
      else if (line.startsWith("-")) cls += " del";
      box.appendChild(el("div", { className: cls, text: line || " " }));
    }
    if (lines.length > MAX_DIFF_LINES) {
      return el(
        "div",
        { style: "display: flex; flex-direction: column; gap: 6px;" },
        el("div", { className: "warning-banner", text: `Diff view truncated at ${MAX_DIFF_LINES} of ${lines.length} lines.` }),
        box,
      );
    }
    return box;
  }
  if (relPath.endsWith(".json")) {
    try {
      const parsed = JSON.parse(content) as unknown;
      return el("pre", { className: "code-box plain-code", text: JSON.stringify(parsed, null, 2) });
    } catch {
      // fall through
    }
  }
  return el("pre", { className: "code-box plain-code", text: content });
}

function renderArtifactPane(cell: DeepCellComparison | undefined, relPath: string, onPickPath: (p: string) => void): HTMLElement {
  if (!cell) return el("div", { className: "panel empty", text: "Select a run." });
  const picker = el("select", { style: "max-width: 100%;" }, el("option", { value: "__checks__", text: "Checks output" })) as HTMLSelectElement;
  for (const a of cell.artifacts) {
    const opt = el("option", { value: a.relPath, text: `${a.kind}: ${a.label} (${fmtTokens(a.sizeBytes)}B)` }) as HTMLOptionElement;
    if (a.relPath === relPath) opt.selected = true;
    picker.appendChild(opt);
  }
  if (relPath === "__checks__") picker.value = "__checks__";
  picker.addEventListener("change", () => onPickPath(picker.value));

  let body: HTMLElement;
  if (relPath === "__checks__") {
    body =
      cell.checks.length === 0
        ? el("div", { className: "muted small", text: "No check results recorded." })
        : el(
            "div",
            { style: "display: flex; flex-direction: column; gap: 8px;" },
            ...cell.checks.map((ch) =>
              el(
                "div",
                { className: "detail-card" },
                el(
                  "div",
                  { className: "detail-card-head" },
                  el("span", { text: ch.name }),
                  el("span", { className: `pill ${ch.ok ? "ok" : "bad"}`, text: `${ch.ok ? "PASS" : "FAIL"} (${ch.exitCode}) · ${fmtDurationSec(ch.durationMs / 1000)}` }),
                ),
                el("div", { className: "mono small muted", text: ch.command }),
                ch.outputTail ? el("pre", { className: "code-box plain-code", style: "max-height: 220px;", text: ch.outputTail }) : null,
              ),
            ),
          );
  } else if (!relPath) {
    body = el("div", { className: "muted small", text: "Artifact not found in this run." });
  } else {
    const cached = state.artifactCache.get(`${cell.summary.key}::${relPath}`);
    if (!cached) {
      body = el("div", { className: "muted small", text: "Loading artifact…" });
    } else if ("error" in cached) {
      body = el("div", { className: "warning-banner", text: cached.error });
    } else {
      body = el(
        "div",
        { style: "display: flex; flex-direction: column; gap: 6px;" },
        cached.truncated ? el("div", { className: "warning-banner", text: `Preview truncated (${cached.sizeBytes} bytes total).` }) : null,
        renderCodeContent(cached.relPath, cached.content),
      );
    }
  }

  return el(
    "div",
    { className: "panel" },
    el(
      "div",
      { className: "panel-header" },
      el("div", { className: "panel-title", text: `${shortModel(cell.summary)} · ${shortFlow(cell.summary)}` }),
      picker,
    ),
    el("div", { className: "panel-body" }, body),
  );
}

function renderArtifactsTab(comp: ComparisonResponse): HTMLElement {
  const quickBtns = ["spec.md", "clarifications.md", "plan.json", "review-summary.json", "diff.patch", "checks"].map((name) => {
    const b = el("button", { className: `btn sm ${state.artifactQuick === name ? "active" : ""}`, type: "button", text: name === "checks" ? "Checks" : name });
    b.addEventListener("click", () => {
      state.artifactQuick = name;
      resolveQuickArtifacts();
      render();
    });
    return b;
  });

  const leftSel = el("select", {}) as HTMLSelectElement;
  const rightSel = el("select", {}, el("option", { value: "", text: "(single pane)" })) as HTMLSelectElement;
  for (const c of comp.cells) {
    const o1 = el("option", { value: c.summary.key, text: shortRunTitle(c.summary) }) as HTMLOptionElement;
    if (c.summary.key === state.artifactLeftKey) o1.selected = true;
    leftSel.appendChild(o1);
    const o2 = el("option", { value: c.summary.key, text: shortRunTitle(c.summary) }) as HTMLOptionElement;
    if (c.summary.key === state.artifactRightKey) o2.selected = true;
    rightSel.appendChild(o2);
  }
  leftSel.addEventListener("change", () => {
    const prevPath = state.artifactLeftPath;
    state.artifactLeftKey = leftSel.value;
    if (state.artifactQuick === "custom") {
      const nextCell = comp.cells.find((c) => c.summary.key === state.artifactLeftKey);
      const basename = prevPath.split("/").pop() ?? "";
      state.artifactLeftPath = basename ? findMatchingArtifactPath(nextCell, basename) : "";
      if (state.artifactLeftPath && state.artifactLeftPath !== "__checks__") {
        void ensureArtifactLoaded(state.artifactLeftKey, state.artifactLeftPath);
      }
    } else {
      resolveQuickArtifacts();
    }
    render();
  });
  rightSel.addEventListener("change", () => {
    const prevPath = state.artifactRightPath;
    state.artifactRightKey = rightSel.value;
    if (state.artifactQuick === "custom") {
      const nextCell = comp.cells.find((c) => c.summary.key === state.artifactRightKey);
      const basename = prevPath.split("/").pop() ?? "";
      state.artifactRightPath = basename ? findMatchingArtifactPath(nextCell, basename) : "";
      if (state.artifactRightPath && state.artifactRightPath !== "__checks__") {
        void ensureArtifactLoaded(state.artifactRightKey, state.artifactRightPath);
      }
    } else {
      resolveQuickArtifacts();
    }
    render();
  });

  const leftCell = comp.cells.find((c) => c.summary.key === state.artifactLeftKey);
  const rightCell = state.artifactRightKey ? comp.cells.find((c) => c.summary.key === state.artifactRightKey) : undefined;
  const cols = el(
    "div",
    { className: `artifact-columns ${rightCell ? "" : "single"}` },
    renderArtifactPane(leftCell, state.artifactLeftPath, (p) => {
      state.artifactQuick = "custom";
      state.artifactLeftPath = p;
      if (p !== "__checks__") void ensureArtifactLoaded(state.artifactLeftKey, p);
      render();
    }),
    rightCell
      ? renderArtifactPane(rightCell, state.artifactRightPath, (p) => {
          state.artifactQuick = "custom";
          state.artifactRightPath = p;
          if (p !== "__checks__") void ensureArtifactLoaded(state.artifactRightKey, p);
          render();
        })
      : null,
  );

  return el(
    "div",
    { style: "display: flex; flex-direction: column; gap: 12px;" },
    el(
      "div",
      { className: "panel panel-header", style: "border-radius: 10px;" },
      el("div", { className: "filter-row" }, ...quickBtns),
      el("div", { className: "filter-row" }, el("span", { className: "small muted", text: "Left:" }), leftSel, el("span", { className: "small muted", text: "Right:" }), rightSel),
    ),
    cols,
  );
}

function renderLiveDetailPanel(): HTMLElement {
  const panel = el("section", { className: "panel" });
  const closeBtn = el("button", { className: "btn sm", type: "button", text: "Close detail" });
  closeBtn.addEventListener("click", () => {
    state.liveDetailSeq += 1;
    state.liveArtifactSeq += 1;
    state.loadingLiveDetail = false;
    state.loadingLiveArtifact = false;
    state.liveEvalDir = "";
    state.liveCellId = "";
    state.liveDetail = null;
    state.liveDetailError = null;
    state.liveArtifactPath = "";
    state.liveArtifactData = null;
    state.liveArtifactError = null;
    writeHashState();
    render();
  });
  const refreshBtn = el("button", { className: "btn sm", type: "button", text: "Refresh" });
  refreshBtn.addEventListener("click", () => void loadLiveDetail(false));

  if (state.loadingLiveDetail && !state.liveDetail) {
    panel.appendChild(el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: "Live Eval Detail" }), closeBtn));
    panel.appendChild(el("div", { className: "panel-body muted", text: "Loading live eval details…" }));
    return panel;
  }
  const d = state.liveDetail;
  if (!d) {
    if (state.liveDetailError) {
      panel.appendChild(el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: "Live Eval Detail" }), el("div", { style: "display:flex;gap:6px;" }, refreshBtn, closeBtn)));
      panel.appendChild(el("div", { className: "panel-body" }, el("div", { className: "warning-banner", text: state.liveDetailError })));
    }
    return panel;
  }
  const c = d.cell;

  panel.appendChild(
    el(
      "div",
      { className: "panel-header" },
      el(
        "div",
        { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;" },
        d.command ? el("span", { className: "pill info", text: d.command }) : null,
        el("div", { className: "panel-title", text: `${c?.profileName || c?.label || d.caseId || d.evalId || "Live Eval"}` }),
        el("span", { className: `pill ${d.evalStatus === "running" ? "info" : d.evalStatus === "completed" ? "ok" : "bad"}`, text: d.evalStatus === "running" ? "LIVE · auto 6s" : d.evalStatus }),
        d.tier ? el("span", { className: "pill", text: d.tier }) : null,
      ),
      el("div", { style: "display:flex;gap:6px;" }, refreshBtn, closeBtn),
    ),
  );

  const body = el("div", { className: "panel-body", style: "display:flex;flex-direction:column;gap:12px;" });
  body.appendChild(
    el(
      "div",
      { className: "small muted mono" },
      [
        c?.model ? `model: ${c.model}` : null,
        c?.effort ? `effort: ${c.effort}` : null,
        c?.flow ? `flow: ${c.flow}` : null,
        d.caseId ? `case: ${d.caseId}` : null,
        d.evalId ? `eval: ${d.evalId}` : null,
        d.pids.length > 0 ? `pid ${d.pids.join(",")}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  );

  if (d.allCells.length > 1) {
    body.appendChild(
      el(
        "div",
        { style: "display:flex;gap:6px;flex-wrap:wrap;" },
        ...d.allCells.map((cell) => {
          const btn = el("button", {
            className: `btn sm ${cell.cellId === d.cellId ? "primary" : ""}`,
            type: "button",
            text: `${cell.flow || cell.profileName || cell.cellId} (${cell.stage ?? cell.runStatus})`,
          });
          btn.addEventListener("click", () => void openLiveDetail(d.evalDir, cell.cellId));
          return btn;
        }),
      ),
    );
  }

  body.appendChild(
    el(
      "div",
      { style: "display:flex;gap:6px;flex-wrap:wrap;" },
      ...([
        ["overview", `Overview (${d.activeWorks.length} active)`],
        ["stages", `Stages (${d.stages.length})`],
        ["files", `Checks (${d.checks.filter((ch) => ch.ok).length}/${d.checks.length}) & Files (${d.artifacts.length})`],
        ["logs", `Logs (${d.logTail.length})`],
      ] as const).map(([id, label]) => {
        const b = el("button", {
          className: `btn sm ${state.liveSubtab === id ? "primary" : ""}`,
          type: "button",
          text: label,
        });
        b.addEventListener("click", () => {
          state.liveSubtab = id;
          render();
        });
        return b;
      }),
    ),
  );

  if (state.liveDetailError) body.appendChild(el("div", { className: "warning-banner", text: `Live refresh error: ${state.liveDetailError}` }));
  for (const w of d.warnings) body.appendChild(el("div", { className: "warning-banner", text: w }));

  if (state.liveSubtab === "overview") {
    body.appendChild(
      el(
        "div",
        { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;" },
        el("div", { className: "detail-card" }, el("div", { className: "small muted", text: "Stage / Status" }), el("div", { className: "mono", style: "font-size:16px;font-weight:700;", text: c?.stage ?? d.evalStatus }), el("div", { className: "small muted", text: c?.runStatus ?? `${d.completedCells}/${d.expectedCells} done` })),
        el("div", { className: "detail-card" }, el("div", { className: "small muted", text: "Works (D/R/P/F)" }), el("div", { className: "num", style: "font-size:16px;font-weight:700;", text: c ? `${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}` : `${d.completedCells}/${d.expectedCells}` }), el("div", { className: "small muted", text: c ? `${c.repairRounds} repair(s)` : d.command ?? "" })),
        el("div", { className: "detail-card" }, el("div", { className: "small muted", text: "Uncached / Total" }), el("div", { className: "num", style: "font-size:16px;font-weight:700;", text: fmtTokens(c?.tokensUncached) }), el("div", { className: "small muted", text: `tot ${fmtTokens(c?.tokensTotal)}${c?.cacheHitPct != null ? ` · ${c.cacheHitPct.toFixed(1)}% hit` : ""}` })),
        el("div", { className: "detail-card" }, el("div", { className: "small muted", text: "Elapsed" }), el("div", { className: "num", style: "font-size:16px;font-weight:700;", text: fmtDurationSec(c?.durationSec ?? d.elapsedSec) }), el("div", { className: "small muted", text: c && c.checksTotal > 0 ? `checks ${c.checksPassed}/${c.checksTotal}` : d.evalStatus })),
      ),
    );
    if (c?.worksWaitingQuota || c?.quotaResumeAfter || (c?.accountTelemetry && (c.accountTelemetry.accountsUsed.length > 0 || c.accountTelemetry.accountSwitches > 0 || c.accountTelemetry.quotaWaitCount > 0))) {
      const tel = c.accountTelemetry;
      body.appendChild(
        el(
          "div",
          { className: "detail-card" },
          el(
            "div",
            { style: "display:flex;gap:6px;flex-wrap:wrap;" },
            c.worksWaitingQuota
              ? el("span", { className: "pill warn", text: `waiting_quota: ${c.worksWaitingQuota}${c.quotaResumeAfter ? ` · until ${fmtTimeSafe(c.quotaResumeAfter)}` : ""}` })
              : null,
            tel && tel.accountsUsed.length > 0 ? el("span", { className: "pill info", text: `accts: ${tel.accountsUsed.join(", ")}` }) : null,
            tel && tel.accountSwitches > 0 ? el("span", { className: "pill warn", text: `switches: ${tel.accountSwitches}` }) : null,
            tel && tel.quotaWaitCount > 0 ? el("span", { className: "pill warn", text: `quota waits: ${tel.quotaWaitCount} (${fmtDurationSec(tel.quotaWaitSec)})` }) : null,
          ),
        ),
      );
    }
    if (d.activeWorks.length > 0) {
      body.appendChild(
        el(
          "div",
          { className: "detail-card" },
          el("div", { className: "detail-card-head" }, el("strong", { text: `Running Now (${d.activeWorks.length})` })),
          ...d.activeWorks.map((w) =>
            el(
              "div",
              { className: "small mono", style: "display:flex;justify-content:space-between;gap:8px;padding:4px 0;" },
              el("span", { text: `#${w.seq} ${w.slug}` }),
              el("span", { className: "pill info", text: `${w.stageId} · ${fmtDurationSec(w.durationMs / 1000)}${w.tokensUncached != null ? ` · unc ${fmtTokens(w.tokensUncached)}` : ""}` }),
            ),
          ),
        ),
      );
    }
    if (d.judging.length > 0) {
      body.appendChild(
        el(
          "div",
          { className: "detail-card" },
          el("div", { className: "detail-card-head" }, el("strong", { text: "Judging Progress" })),
          el(
            "div",
            { style: "display:flex;gap:6px;flex-wrap:wrap;" },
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
    if (d.recentEvents.length > 0) {
      body.appendChild(
        el(
          "div",
          { className: "detail-card" },
          el("div", { className: "detail-card-head" }, el("strong", { text: `Recent Events (${d.recentEvents.length})` })),
          el(
            "pre",
            { className: "code-box plain-code", style: "max-height:200px;" },
            [...d.recentEvents]
              .reverse()
              .slice(0, 20)
              .map((ev) => `${fmtTimeSafe(ev.timestamp)} ${ev.type}${ev.cellId ? ` ${ev.cellId}` : ""}${ev.judge ? ` [${ev.judge}]` : ""}${ev.message ? ` — ${ev.message}` : ""}`)
              .join("\n"),
          ),
        ),
      );
    }
  } else if (state.liveSubtab === "stages") {
    const tbody = el("tbody");
    for (const st of d.stages) {
      const exp = state.expandedLiveStages.has(st.stageId);
      const hasRunning = st.works.some((w) => w.status === "running" || w.status === "waiting_children");
      const tr = el(
        "tr",
        { style: "cursor:pointer;" },
        el("td", { className: "mono small" }, el("strong", { text: `${exp ? "▾" : "▸"} ${st.stageId}${st.visits > 1 ? ` ×${st.visits}` : ""}` }), hasRunning ? el("span", { className: "pill info", style: "margin-left:6px;", text: "LIVE" }) : null),
        el("td", { className: "num small", text: fmtDurationSec(st.durationMs / 1000) }),
        el("td", { className: "num small", text: `${fmtTokens(st.tokensUncached)} / ${fmtTokens(st.tokensTotal)}${st.cacheHitPct != null ? ` (${st.cacheHitPct.toFixed(0)}%)` : ""}` }),
        el("td", { className: "num small", text: `${st.worksDone}/${st.workCount}${st.repairRounds > 0 ? ` · ${st.repairRounds}r` : ""}` }),
      );
      tr.addEventListener("click", () => {
        if (state.expandedLiveStages.has(st.stageId)) state.expandedLiveStages.delete(st.stageId);
        else state.expandedLiveStages.add(st.stageId);
        render();
      });
      tbody.appendChild(tr);
      if (exp) {
        tbody.appendChild(
          el(
            "tr",
            {},
            el(
              "td",
              { colspan: "4" },
              ...st.works.map((w) =>
                el(
                  "div",
                  { className: "small", style: "padding:4px 0;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;" },
                  el("span", { className: "mono", text: `#${w.seq} ${w.slug}` }),
                  el(
                    "span",
                    { className: "num muted" },
                    `${fmtDurationSec(w.durationMs / 1000)} · unc ${fmtTokens(w.tokensUncached)}${w.repairRound > 0 ? ` · repair ${w.repairRound}` : ""}${w.model ? ` · ${w.model}` : ""} `,
                    el("span", { className: `pill ${w.status === "done" ? "ok" : w.status === "running" ? "info" : w.status === "failed" ? "bad" : "warn"}`, text: w.outcome || w.status }),
                  ),
                ),
              ),
            ),
          ),
        );
      }
    }
    body.appendChild(
      d.stages.length === 0
        ? el("div", { className: "muted", text: "No stage data yet." })
        : el("table", { className: "grid" }, el("thead", {}, el("tr", {}, el("th", { text: "Stage" }), el("th", { text: "Duration" }), el("th", { text: "Uncached / Total (Hit)" }), el("th", { text: "Works" }))), tbody),
    );
  } else if (state.liveSubtab === "files") {
    if (d.checks.length > 0) {
      body.appendChild(
        el(
          "div",
          { className: "detail-card" },
          el("div", { className: "detail-card-head" }, el("strong", { text: `Checks (${d.checks.filter((ch) => ch.ok).length}/${d.checks.length})` })),
          ...d.checks.map((ch, idx) => {
            const k = `${idx}:${ch.name}`;
            const exp = state.expandedLiveChecks.has(k);
            const row = el(
              "div",
              { style: "padding:4px 0;cursor:pointer;" },
              el("div", { style: "display:flex;justify-content:space-between;gap:8px;" }, el("span", { className: "mono small", text: `${exp ? "▾" : "▸"} ${ch.name}` }), el("span", { className: `pill ${ch.ok ? "ok" : "bad"}`, text: `${ch.ok ? "PASS" : "FAIL"} (${ch.exitCode}) · ${fmtDurationSec(ch.durationMs / 1000)}` })),
              exp && ch.outputTail ? el("pre", { className: "code-box plain-code", style: "max-height:180px;", text: ch.outputTail }) : null,
            );
            row.addEventListener("click", () => {
              if (state.expandedLiveChecks.has(k)) state.expandedLiveChecks.delete(k);
              else state.expandedLiveChecks.add(k);
              render();
            });
            return row;
          }),
        ),
      );
    }
    const artSel = el("select", {}, el("option", { value: "", text: "Choose live artifact…" })) as HTMLSelectElement;
    for (const a of d.artifacts) {
      const opt = el("option", { value: a.relPath, text: `${a.kind}: ${a.label} (${a.sizeBytes.toLocaleString()}B)` }) as HTMLOptionElement;
      if (a.relPath === state.liveArtifactPath) opt.selected = true;
      artSel.appendChild(opt);
    }
    artSel.addEventListener("change", () => artSel.value && void loadLiveArtifact(artSel.value));
    const quickBtns = ["spec.md", "plan.json", "review-summary.json", "diff.patch", "eval.log"].map((qf) => {
      const found = d.artifacts.find((a) => a.relPath === qf || a.relPath.endsWith(`/${qf}`));
      const b = el("button", { className: `btn sm ${found && state.liveArtifactPath === found.relPath ? "primary" : ""}`, type: "button", disabled: !found, text: qf });
      b.addEventListener("click", () => found && void loadLiveArtifact(found.relPath));
      return b;
    });
    body.appendChild(el("div", { style: "display:flex;gap:6px;flex-wrap:wrap;align-items:center;" }, ...quickBtns, artSel));
    if (state.loadingLiveArtifact) body.appendChild(el("div", { className: "muted", text: "Loading artifact…" }));
    else if (state.liveArtifactError) body.appendChild(el("div", { className: "warning-banner", text: state.liveArtifactError }));
    else if (state.liveArtifactData) body.appendChild(el("pre", { className: "code-box plain-code", style: "max-height:420px;", text: state.liveArtifactData.content }));
  } else {
    body.appendChild(
      d.logTail.length === 0
        ? el("div", { className: "muted", text: "eval.log is empty so far." })
        : el("pre", { className: "code-box plain-code", style: "max-height:420px;", text: d.logTail.join("\n") }),
    );
  }

  panel.appendChild(body);
  return panel;
}

function renderBrowserQuotaStrip(accounts: AccountPublicItem[] | undefined): HTMLElement | null {
  if (!accounts || accounts.length === 0) return null;
  const fmtWin = (lbl: string, win?: AccountWindowItem | null): string | null => {
    if (!win || typeof win.usedPercent !== "number" || !Number.isFinite(win.usedPercent)) return null;
    return `${lbl} ${Math.max(0, Math.min(100, Math.round(win.usedPercent)))}%`;
  };
  return el(
    "section",
    { className: "panel" },
    el(
      "div",
      { className: "panel-header" },
      el("div", { className: "panel-title", text: `Quotas (${accounts.length}, read-only)` }),
      el("span", { className: "small muted mono", text: "~/.dd-flow" }),
    ),
    el(
      "div",
      { className: "panel-body", style: "display:flex;gap:6px;flex-wrap:wrap;" },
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
        const wins = [fmtWin("5h", a.quota?.primaryWindow), fmtWin("wk", a.quota?.secondaryWindow), fmtWin("mo", a.quota?.monthlyWindow)]
          .filter(Boolean)
          .join(" · ");
        return el(
          "span",
          { className: `pill ${cls}`, title: a.cooldownUntil ? `cooldown until ${a.cooldownUntil}` : (a.quota?.message ?? a.adapter) },
          `${a.label}: ${st}${a.overageDetected ? " OVERAGE" : ""}${wins ? ` · ${wins}` : ""}`,
        );
      }),
    ),
  );
}

function renderLiveTab(): HTMLElement {
  const wrap = el("div", { style: "display: flex; flex-direction: column; gap: 12px;" });
  if (state.liveError) wrap.appendChild(el("div", { className: "warning-banner", text: state.liveError }));
  const live = state.live;
  if (!live) {
    wrap.appendChild(el("div", { className: "panel empty", text: "Loading live host slots…" }));
    return wrap;
  }
  const quotaStrip = renderBrowserQuotaStrip(live.accounts);
  if (quotaStrip) wrap.appendChild(quotaStrip);
  const hs = live.hostSlots;
  wrap.appendChild(
    el(
      "section",
      { className: "panel" },
      el(
        "div",
        { className: "panel-header" },
        el("div", { className: "panel-title", text: `Host Slots — cells: ${hs.activeCellSlots}, judges: ${hs.activeJudgeSlots}` }),
        el("span", { className: "small muted num", text: `Updated ${new Date(live.updatedAt).toLocaleTimeString()} · auto 6s` }),
      ),
      live.activeEvals.length === 0
        ? el("div", { className: "panel-body muted", text: "No active dd-eval runs on this host." })
        : el(
            "div",
            { className: "panel-body", style: "display: flex; flex-direction: column; gap: 10px;" },
            ...live.activeEvals.map((ev) => {
              const viewEvalBtn = el("button", { className: "btn sm primary", type: "button", text: "View Eval" });
              viewEvalBtn.addEventListener("click", () => void openLiveDetail(ev.evalDir));
              return el(
                "div",
                { className: "detail-card" },
                el(
                  "div",
                  { className: "detail-card-head" },
                  el(
                    "div",
                    { style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" },
                    ev.command ? el("span", { className: "pill info", text: ev.command }) : null,
                    el("span", { className: "mono", text: `${ev.evalId} (${ev.status.caseId ?? "-"})` }),
                    el("span", { className: "pill info", text: `${ev.status.evalStatus} (${ev.status.completedCells}/${ev.status.expectedCells})${ev.pids.length > 0 ? ` · pid ${ev.pids.join(",")}` : ""}${ev.elapsedSec != null ? ` · ${fmtDurationSec(ev.elapsedSec)}` : ""}` }),
                  ),
                  viewEvalBtn,
                ),
                ev.status.cells.length > 0
                  ? el(
                      "table",
                      { className: "grid" },
                      el("thead", {}, el("tr", {}, el("th", { text: "Cell" }), el("th", { text: "Status" }), el("th", { text: "Stage" }), el("th", { text: "Works (done/run/pend/fail)" }), el("th", { text: "Checks" }), el("th", { text: "" }))),
                      el(
                        "tbody",
                        {},
                        ...ev.status.cells.map((c) => {
                          const btn = el("button", { className: "btn sm", type: "button", text: "View" });
                          btn.addEventListener("click", (e) => {
                            e.stopPropagation();
                            void openLiveDetail(ev.evalDir, c.cellId);
                          });
                          const tr = el(
                            "tr",
                            { style: "cursor:pointer;" },
                            el(
                              "td",
                              { className: "mono small" },
                              el("div", { text: c.label }),
                              c.worksWaitingQuota || c.quotaResumeAfter || c.accountSwitches
                                ? el("div", {
                                    className: "muted",
                                    style: "font-size:11px;",
                                    text: [
                                      c.worksWaitingQuota ? `waiting_quota: ${c.worksWaitingQuota}` : null,
                                      c.quotaResumeAfter ? `until ${fmtTimeSafe(c.quotaResumeAfter)}` : null,
                                      c.accountSwitches ? `${c.accountSwitches} switch(es)` : null,
                                    ]
                                      .filter(Boolean)
                                      .join(" · "),
                                  })
                                : null,
                              c.activeWorkSlugs && c.activeWorkSlugs.length > 0
                                ? el("div", { className: "muted", style: "font-size:11px;", text: `▶ ${c.activeWorkSlugs.join(", ")}` })
                                : null,
                            ),
                            el("td", {}, el("span", { className: `pill ${c.runStatus === "completed" ? "ok" : c.runStatus === "running" ? "info" : c.runStatus === "failed" ? "bad" : c.runStatus === "waiting_quota" || c.runStatus === "waiting_human" ? "warn" : ""}`, text: c.runStatus })),
                            el("td", { className: "mono small", text: c.stage ?? "—" }),
                            el("td", { className: "num small", text: `${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}` }),
                            el("td", { className: "num small", text: c.checksTotal > 0 ? `${c.checksPassed}/${c.checksTotal}` : "—" }),
                            el("td", {}, btn),
                          );
                          tr.addEventListener("click", () => void openLiveDetail(ev.evalDir, c.cellId));
                          return tr;
                        }),
                      ),
                    )
                  : null,
                ev.status.judging.length > 0
                  ? el(
                      "div",
                      { style: "display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;" },
                      ...ev.status.judging.map((j) =>
                        el("span", { className: `pill ${j.reportReady ? "ok" : "info"}`, text: `${j.judgeSlug}: ${j.reportReady ? "ready" : `${j.cachedCells}/${j.expectedCells}`}` }),
                      ),
                    )
                  : null,
                ev.status.logTail.length > 0
                  ? el("pre", { className: "code-box plain-code", style: "max-height: 140px;", text: ev.status.logTail.slice(-8).join("\n") })
                  : null,
              );
            }),
          ),
    ),
  );
  if (state.liveEvalDir) {
    wrap.appendChild(renderLiveDetailPanel());
  }
  return wrap;
}

function renderAnalyticsTab(): HTMLElement {
  const wrap = el("div", { style: "display: flex; flex-direction: column; gap: 14px;" });
  if (state.analyticsError) wrap.appendChild(el("div", { className: "warning-banner", text: state.analyticsError }));
  const facets = state.catalog?.facets;

  const tierSel = el("select", {}, el("option", { value: "", text: "All tiers" })) as HTMLSelectElement;
  for (const t of facets?.tiers ?? []) {
    const opt = el("option", { value: t, text: t }) as HTMLOptionElement;
    if (t === state.analyticsTier) opt.selected = true;
    tierSel.appendChild(opt);
  }
  tierSel.addEventListener("change", () => {
    state.analyticsTier = tierSel.value;
    void loadAnalytics(false);
  });

  const caseSel = el("select", {}, el("option", { value: "", text: "All cases" })) as HTMLSelectElement;
  for (const cid of facets?.cases ?? []) {
    const opt = el("option", { value: cid, text: cid }) as HTMLOptionElement;
    if (cid === state.analyticsCase) opt.selected = true;
    caseSel.appendChild(opt);
  }
  caseSel.addEventListener("change", () => {
    state.analyticsCase = caseSel.value;
    void loadAnalytics(false);
  });

  const schemeSel = el("select", {}, el("option", { value: "", text: "All schemes" })) as HTMLSelectElement;
  for (const s of facets?.judgingSchemes ?? []) {
    const opt = el("option", { value: s, text: s }) as HTMLOptionElement;
    if (s === state.analyticsScheme) opt.selected = true;
    schemeSel.appendChild(opt);
  }
  schemeSel.addEventListener("change", () => {
    state.analyticsScheme = schemeSel.value;
    void loadAnalytics(false);
  });

  const syncBtn = el("button", {
    className: "btn sm",
    type: "button",
    disabled: state.loadingAnalytics,
    title: "Incremental SQLite sync. For full rebuild run: dd-eval index --rebuild",
    text: state.loadingAnalytics ? "Syncing…" : "Sync SQLite",
  });
  syncBtn.addEventListener("click", () => void loadAnalytics(true));

  const data = state.analytics;
  const statsPill = data
    ? el("span", {
        className: "pill num",
        text: `SQLite v${data.dbStats.schemaVersion} · ${(data.dbStats.sizeBytes / 1024).toFixed(0)} KiB · ${data.dbStats.totalCells}c / ${data.dbStats.totalStages}s / ${data.dbStats.totalRisks}r`,
      })
    : null;

  wrap.appendChild(
    el(
      "div",
      { className: "panel panel-header", style: "border-radius: 10px;" },
      el("div", { className: "filter-row" }, tierSel, caseSel, schemeSel, syncBtn),
      statsPill,
    ),
  );

  if (!data) {
    wrap.appendChild(el("div", { className: "panel empty", text: state.loadingAnalytics ? "Querying SQLite projection…" : "Click to load SQLite analytics." }));
    return wrap;
  }

  // Model x Flow Leaderboard
  const lbTable = el(
    "table",
    { className: "grid" },
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        el("th", { className: "sticky-col", text: "Case / Model / Flow" }),
        el("th", { text: "Scheme" }),
        el("th", { text: "n" }),
        el("th", { text: "Combined (min..max)" }),
        el("th", { text: "O / F" }),
        el("th", { text: "Uncached" }),
        el("th", { text: "Hit %" }),
        el("th", { text: "Duration" }),
        el("th", { text: "Checks / Ess" }),
        el("th", { text: "Crit / Mat" }),
        el("th", { text: "" }),
      ),
    ),
    el(
      "tbody",
      {},
      ...data.leaderboard.map((r) => {
        const cmpBtn = el("button", { className: "btn sm", type: "button", text: `Compare (${Math.min(6, r.cellKeys.length)})` });
        cmpBtn.addEventListener("click", () => {
          state.selectedKeys = r.cellKeys.slice(0, 6);
          state.tab = "overview";
          void loadComparison();
        });
        return el(
          "tr",
          {},
          el(
            "td",
            { className: "sticky-col" },
            el("div", { style: "font-weight: 700;", text: `${r.modelGroup}` }),
            el("div", { className: "small muted mono", text: `${r.tier ?? "-"} · ${r.caseId} · ${r.flowLabel}` }),
          ),
          el("td", { className: "mono small", text: r.judgingScheme }),
          el("td", { className: "num", text: r.samples }),
          el("td", { className: "num", style: "font-weight: 700;", text: r.meanCombined !== null ? `${fmtNum(r.meanCombined)} (${fmtNum(r.minCombined)}..${fmtNum(r.maxCombined)})` : "—" }),
          el("td", { className: "num small", text: `${fmtNum(r.meanOutcome)} / ${fmtNum(r.meanFlow)}` }),
          el("td", { className: "num", text: fmtTokens(r.meanUncached) }),
          el("td", { className: "num", text: r.meanCacheHitPct !== null ? `${fmtNum(r.meanCacheHitPct)}%` : "—" }),
          el("td", { className: "num", text: fmtDurationSec(r.meanDurationSec) }),
          el("td", { className: "num small", text: `${r.checksPassCount}/${r.samples} · ${r.essentialPassCount}/${r.samples}` }),
          el("td", { className: "num small", text: r.avgCriticalRisks !== null ? `${fmtNum(r.avgCriticalRisks)} / ${fmtNum(r.avgMaterialRisks)}` : "—" }),
          el("td", {}, cmpBtn),
        );
      }),
    ),
  );
  wrap.appendChild(
    el(
      "section",
      { className: "panel" },
      el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: `Model × Flow Leaderboard (${data.leaderboard.length} groups)` })),
      el("div", { className: "table-wrap" }, lbTable),
    ),
  );

  // Risk Heatmap
  const triggeredRisks = data.riskHeatmap.filter((r) => r.triggeredCount > 0);
  const heatModels = Array.from(new Set(triggeredRisks.flatMap((r) => Object.keys(r.byModel)))).sort();
  if (triggeredRisks.length > 0) {
    const heatTable = el(
      "table",
      { className: "grid" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { className: "sticky-col", text: "Risk" }),
          el("th", { text: "Rate" }),
          ...heatModels.map((m) => el("th", { text: m })),
          el("th", { text: "" }),
        ),
      ),
      el(
        "tbody",
        {},
        ...triggeredRisks.slice(0, 60).map((r) => {
          const filterBtn = el("button", { className: "btn sm", type: "button", text: "Filter" });
          filterBtn.addEventListener("click", () => {
            state.filterRiskId = r.riskId;
            state.catalogOpen = true;
            void loadCatalog(false);
          });
          return el(
            "tr",
            {},
            el(
              "td",
              { className: "sticky-col" },
              el("span", { className: "mono small", style: "font-weight: 700;", text: r.riskId }),
              " ",
              el("span", { className: `pill ${r.catalogSeverity === "critical" ? "bad" : r.catalogSeverity === "material" ? "warn" : "strong"}`, text: r.catalogSeverity }),
              el("div", { className: "small muted", text: r.domain }),
            ),
            el("td", { className: "num", style: "font-weight: 700;", text: `${r.triggeredCount}/${r.auditedCount} (${fmtNum(r.triggerRatePct)}%)` }),
            ...heatModels.map((m) => {
              const st = r.byModel[m];
              if (!st) return el("td", { className: "muted", text: "—" });
              const cls = st.triggered === 0 ? "ok" : r.catalogSeverity === "critical" ? "bad" : "warn";
              return el("td", {}, el("span", { className: `pill ${cls} num`, text: `${st.triggered}/${st.audited}` }));
            }),
            el("td", {}, filterBtn),
          );
        }),
      ),
    );
    wrap.appendChild(
      el(
        "section",
        { className: "panel" },
        el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: `Risk Trigger Heatmap (${triggeredRisks.length} triggered risks)` })),
        el("div", { className: "table-wrap" }, heatTable),
      ),
    );
  }

  // Stage Profile
  if (data.stageProfile.length > 0) {
    const spTable = el(
      "table",
      { className: "grid" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { className: "sticky-col", text: "Model · Flow" }),
          el("th", { text: "Stage" }),
          el("th", { text: "n" }),
          el("th", { text: "Avg Duration" }),
          el("th", { text: "Avg Uncached" }),
          el("th", { text: "Avg Total" }),
          el("th", { text: "Avg Hit %" }),
          el("th", { text: "Avg Repairs" }),
        ),
      ),
      el(
        "tbody",
        {},
        ...data.stageProfile.slice(0, 120).map((r) =>
          el(
            "tr",
            {},
            el("td", { className: "sticky-col small" }, el("strong", { text: r.modelGroup }), el("span", { className: "mono muted", text: ` · ${r.flowLabel}` })),
            el("td", { className: "mono small", text: r.stageId }),
            el("td", { className: "num", text: r.samples }),
            el("td", { className: "num", text: fmtDurationSec(r.avgDurationSec) }),
            el("td", { className: "num", text: fmtTokens(r.avgUncached) }),
            el("td", { className: "num", text: fmtTokens(r.avgTotalTokens) }),
            el("td", { className: "num", text: r.avgCacheHitPct !== null ? `${fmtNum(r.avgCacheHitPct)}%` : "—" }),
            el("td", { className: "num", text: fmtNum(r.avgRepairs, 2) }),
          ),
        ),
      ),
    );
    wrap.appendChild(
      el(
        "section",
        { className: "panel" },
        el("div", { className: "panel-header" }, el("div", { className: "panel-title", text: `Stage Token & Duration Profile (${data.stageProfile.length} rows)` })),
        el("div", { className: "table-wrap" }, spTable),
      ),
    );
  }

  return wrap;
}

function renderMain(): HTMLElement {
  const main = el("main", { className: "main" });
  if (state.tab === "live") {
    main.appendChild(renderLiveTab());
    return main;
  }
  if (state.tab === "analytics") {
    main.appendChild(renderAnalyticsTab());
    return main;
  }
  if (state.compareError) {
    main.appendChild(el("div", { className: "warning-banner", text: state.compareError }));
  }
  if (state.selectedKeys.length === 0) {
    main.appendChild(
      el(
        "div",
        { className: "panel empty" },
        el("strong", { text: "Pick 2–4 runs to compare side-by-side" }),
        el("div", { text: "Use the catalog filters on the left (tier, case, multi-select models & flows, judging scheme) and check runs to compare by Overview, Stages, Risks, and Artifacts." }),
      ),
    );
    return main;
  }
  if (state.loadingCompare && !state.comparison) {
    main.appendChild(el("div", { className: "panel empty", text: "Loading deep comparison (unpacking archives if needed)…" }));
    return main;
  }
  const comp = state.comparison;
  if (!comp) return main;
  for (const w of comp.warnings) {
    main.appendChild(el("div", { className: "warning-banner", text: w }));
  }
  if (state.tab === "overview") main.appendChild(renderOverviewTab(comp));
  else if (state.tab === "stages") main.appendChild(renderStagesTab(comp));
  else if (state.tab === "risks") main.appendChild(renderRisksTab(comp));
  else if (state.tab === "artifacts") main.appendChild(renderArtifactsTab(comp));
  return main;
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;
  const activeInput = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
  const activeFocusId = activeInput?.getAttribute("data-focus-id") ?? null;
  const prevSelStart = activeFocusId ? activeInput!.selectionStart : null;
  const prevSelEnd = activeFocusId ? activeInput!.selectionEnd : null;

  root.replaceChildren(
    renderTopbar(),
    renderTabs(),
    el("div", { className: `workspace ${state.catalogOpen ? "" : "catalog-hidden"}` }, renderSidebar(), renderMain()),
  );

  if (activeFocusId) {
    const input = root.querySelector(`input[data-focus-id="${activeFocusId}"]`) as HTMLInputElement | null;
    if (input) {
      input.focus();
      if (prevSelStart !== null && prevSelEnd !== null) input.setSelectionRange(prevSelStart, prevSelEnd);
    }
  }
}

readHashState();
render();
syncLivePolling();
void loadLive();
void loadCatalog(false);
if (state.tab === "analytics") void loadAnalytics(false);
if (state.tab === "live" && state.liveEvalDir) void loadLiveDetail(true);
window.addEventListener("pagehide", () => {
  if (state.liveTimer !== null) {
    window.clearInterval(state.liveTimer);
    state.liveTimer = null;
  }
});
window.addEventListener("hashchange", () => {
  const prev = state.selectedKeys.join("|");
  const prevLiveEval = state.liveEvalDir;
  const prevLiveCell = state.liveCellId;
  readHashState();
  syncLivePolling();
  if (state.tab === "analytics") void loadAnalytics(false);
  if (state.tab === "live") {
    if (!state.liveEvalDir && prevLiveEval) {
      state.liveDetailSeq += 1;
      state.liveArtifactSeq += 1;
      state.loadingLiveDetail = false;
      state.loadingLiveArtifact = false;
      state.liveDetail = null;
      state.liveDetailError = null;
      state.liveArtifactPath = "";
      state.liveArtifactData = null;
      state.liveArtifactError = null;
    } else if (state.liveEvalDir && (state.liveEvalDir !== prevLiveEval || state.liveCellId !== prevLiveCell)) {
      const nextEval = state.liveEvalDir;
      const nextCell = state.liveCellId;
      state.liveEvalDir = prevLiveEval;
      state.liveCellId = prevLiveCell;
      void openLiveDetail(nextEval, nextCell || undefined);
    }
  }
  if (state.selectedKeys.join("|") !== prev) void loadComparison();
  else render();
});
