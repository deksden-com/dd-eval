import type { AccountPublicView } from "@deksden-com/dd-harness";
import type { EvalEvent } from "../events.js";
import type { HostSlotSnapshot } from "../host-slots.js";
import type { CellLiveStatus, EvalStatusSummary, JudgeProgressStatus } from "../job.js";
import type {
  CellRiskAuditReport,
  CheckResult,
  CriterionScore,
  DomainAuditFinding,
  RiskCatalogSeverity,
  StageJudgment,
} from "../types.js";

export function makeCellKey(evalId: string, cellId: string, judgingScheme: string): string {
  return `${evalId}::${cellId}::${judgingScheme || "direct"}`;
}

export function parseCellKey(key: string): { evalId: string; cellId: string; judgingScheme: string } | null {
  const first = key.indexOf("::");
  if (first <= 0) return null;
  const second = key.indexOf("::", first + 2);
  if (second <= first + 2) return null;
  const evalId = key.slice(0, first);
  const cellId = key.slice(first + 2, second);
  const judgingScheme = key.slice(second + 2);
  if (!evalId || !cellId || !judgingScheme) return null;
  return { evalId, cellId, judgingScheme };
}

export interface JudgeScoreRow {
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

export interface CatalogCellSummary {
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
  riskSummary: CellRiskAuditReport["summary"] | null;
}

export interface CatalogFacets {
  tiers: string[];
  cases: string[];
  models: string[];
  harnesses: string[];
  flows: string[];
  judgingSchemes: string[];
  riskIds: string[];
}

export interface AnalyticsDbStats {
  dbPath: string;
  sizeBytes: number;
  schemaVersion: number;
  syncedAt: string;
  totalCells: number;
  totalStages: number;
  totalRisks: number;
  totalCriteria: number;
}

export interface CatalogQueryFilter {
  riskId?: string;
  riskStatus?: string;
  failedCriterionId?: string;
}

export interface IndexSyncResult {
  dbPath: string;
  resultsDir: string;
  schemaVersion: number;
  rebuilt: boolean;
  reusedFiles: number;
  updatedFiles: number;
  removedFiles: number;
  unpackedArchives: number;
  durationMs: number;
  stats: AnalyticsDbStats;
  warnings: string[];
}

export interface LeaderboardRow {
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

export interface StageProfileRow {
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

export interface RiskHeatmapRow {
  riskId: string;
  domain: string;
  catalogSeverity: RiskCatalogSeverity;
  triggeredCount: number;
  auditedCount: number;
  triggerRatePct: number;
  byModel: Record<string, { triggered: number; audited: number }>;
  triggeredCellKeys: string[];
}

export interface AnalyticsResponse {
  generatedAt: string;
  filter: {
    tier: string | null;
    caseId: string | null;
    judgingScheme: string | null;
  };
  dbStats: AnalyticsDbStats;
  leaderboard: LeaderboardRow[];
  stageProfile: StageProfileRow[];
  riskHeatmap: RiskHeatmapRow[];
}

export interface CatalogResponse {
  resultsDir: string;
  scannedAt: string;
  totalCells: number;
  cells: CatalogCellSummary[];
  facets: CatalogFacets;
  dbStats?: AnalyticsDbStats;
  warnings: string[];
}

export interface LiveEvalItem {
  evalId: string;
  evalDir: string;
  pids: number[];
  command?: "run" | "rejudge" | "resume" | "audit" | null;
  startedAt?: string | null;
  elapsedSec?: number | null;
  status: EvalStatusSummary;
}

export interface CellAccountTelemetry {
  accountsUsed: string[];
  accountSwitches: number;
  quotaWaitCount: number;
  quotaWaitSec: number;
}

export interface LiveCellDetailSummary {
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
  accountTelemetry?: CellAccountTelemetry | null;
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

export interface LiveCellDetailResponse {
  updatedAt: string;
  evalId: string | null;
  evalDir: string;
  command: "run" | "rejudge" | "resume" | "audit" | null;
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
  allCells: CellLiveStatus[];
  stages: StageBreakdown[];
  activeWorks: WorkStageDetail[];
  checks: CheckResult[];
  judging: JudgeProgressStatus[];
  recentEvents: EvalEvent[];
  artifacts: ArtifactEntry[];
  logTail: string[];
  warnings: string[];
}

export interface LiveSnapshotResponse {
  updatedAt: string;
  hostSlots: HostSlotSnapshot;
  accounts?: AccountPublicView[];
  activeEvals: LiveEvalItem[];
  warnings: string[];
}

export interface WorkStageDetail {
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
  accountId?: string | null;
  resumeAfter?: string | null;
  durationMs: number;
  tokensTotal: number | null;
  tokensInput: number | null;
  tokensCached: number | null;
  tokensUncached: number | null;
  tokensOutput: number | null;
  error: string | null;
}

export interface StageBreakdown {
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

export type ArtifactKind = "spec" | "plan" | "review" | "diff" | "stage" | "other";

export interface ArtifactEntry {
  relPath: string;
  kind: ArtifactKind;
  label: string;
  sizeBytes: number;
}

export interface DeepCellComparison {
  summary: CatalogCellSummary;
  stages: StageBreakdown[];
  stageJudgments: Record<string, Record<string, StageJudgment>>;
  riskAudit: CellRiskAuditReport | null;
  checks: CheckResult[];
  artifacts: ArtifactEntry[];
  accountTelemetry?: CellAccountTelemetry | null;
  warnings: string[];
}

export interface AlignedCriterionCellScore {
  mean: number | null;
  min: number | null;
  max: number | null;
  essentialPassed: boolean | null;
  byJudge: Record<string, CriterionScore>;
}

export interface AlignedCriterionRow {
  stage: string;
  axis: "outcome" | "flow";
  id: string;
  weight: number;
  essential: boolean;
  description?: string;
  scoresByCell: Record<string, AlignedCriterionCellScore>;
}

export interface AlignedRiskDispute {
  judge: string;
  stage: string;
  reason: string;
  evidence: string;
}

export interface AlignedRiskCellState {
  finding: DomainAuditFinding | null;
  effectiveSeverity: RiskCatalogSeverity | null;
  disputes: AlignedRiskDispute[];
}

export interface AlignedRiskRow {
  id: string;
  domain: string;
  domainTitle: string;
  catalogSeverity: RiskCatalogSeverity;
  stages: string[];
  title: string;
  bodyPreview: string;
  hasDiff: boolean;
  anyTriggered: boolean;
  byCell: Record<string, AlignedRiskCellState>;
}

export interface ComparisonResponse {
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

export interface ArtifactReadResult {
  cellKey: string;
  relPath: string;
  sizeBytes: number;
  truncated: boolean;
  content: string;
}

export interface ExplorerServiceOptions {
  resultsDir?: string;
  casesDir?: string;
  cacheDir?: string;
  dbPath?: string;
  slotsFile?: string;
}

export class ExplorerError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "ExplorerError";
    this.statusCode = statusCode;
  }
}
