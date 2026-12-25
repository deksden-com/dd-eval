import type { EffortLevel, HarnessProfile, UsageSnapshot } from "@deksden-com/dd-harness";

export interface EvalHarnessProfile extends HarnessProfile {
  modelRevision?: string;
}

export interface CheckDef {
  name: string;
  command: string;
  timeoutMs?: number;
}

export interface HitlAnswerRule {
  stage: string;
  match?: string;
  answer: string;
  approve?: boolean;
}

export interface HitlSpec {
  rules: HitlAnswerRule[];
  defaultAnswer?: string;
}

export interface CriterionDef {
  id: string;
  weight: number;
  essential: boolean;
  description?: string;
}

export interface GoldenItem {
  id: string;
  statement: string;
}

export interface RiskItem {
  id: string;
  severity: "critical" | "material" | "minor";
  statement: string;
}

export interface WorkerContextGolden {
  id: string;
  responsibility: string;
  essentialSources: string[];
  essentialSemantics: string[];
  expectedOwnership: string[];
  requiredProof: string[];
  avoid: string[];
}

export interface StageGoldenSpec {
  requiredOutcomes: GoldenItem[];
  acceptedStrongDecisions: GoldenItem[];
  acceptedAlternatives: GoldenItem[];
  knownRisks: RiskItem[];
  workerContexts: WorkerContextGolden[];
}

export interface StageAssessmentSpec {
  stage: string;
  note?: string;
  outcome: CriterionDef[];
  flow: CriterionDef[];
  golden: StageGoldenSpec;
}

export interface AssessmentSpec {
  caseId: string;
  assessmentVersion?: string;
  scopes: Record<string, StageAssessmentSpec>;
}

export interface EvalCase {
  id: string;
  caseDir: string;
  repo: string;
  baseRef: string;
  flow: string;
  stopAfterStage?: string;
  title?: string;
  tier?: "L1" | "L2" | "L3" | "L4" | "L5";
  complexity?: number;
  tags?: string[];
  targetAspects?: string[];
  estimatedMinutes?: number;
  notes?: string;
  setupCommands: string[];
  checks: CheckDef[];
  initialState: Record<string, unknown>;
  taskPrompt: string;
  hitl: HitlSpec;
  assessment: AssessmentSpec;
}

export interface MatrixCellSpec {
  id: string;
  label: string;
  harness: string;
  model?: string;
  resolvedModel?: string;
  modelRevision?: string;
  flow?: string;
  effort?: EffortLevel;
  profileName?: string;
}

export interface CheckResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  outputTail: string;
}

export interface FlowMetrics {
  runId: string;
  runStatus: string;
  stagesVisited: string[];
  totalWorks: number;
  repairRounds: number;
  hitlTurns: number;
  durationMs: number;
  usage: UsageSnapshot | null;
  resolvedModels?: string[];
}

export type DefectAttribution = "planner" | "flow_projection" | "worker" | "none";

export interface CriterionScore {
  id: string;
  score: number; // 0..10
  weight: number;
  essential: boolean;
  passedEssential: boolean;
  evidence: string[];
  rationale: string;
  attribution?: DefectAttribution;
}

export interface GoldenCoverageItem {
  id: string;
  status: "met" | "partial" | "missed";
  evidence: string;
}

export interface CriticalDefect {
  severity: "critical" | "high" | "medium";
  stage: string;
  attribution: DefectAttribution;
  message: string;
  evidence?: string;
}

export interface RiskCheckItem {
  id: string;
  status: "mitigated" | "triggered" | "not_applicable" | "not_evaluated";
  evidence: string;
}

export interface GoldenCandidate {
  kind: "known_risk" | "accepted_strong_decision" | "accepted_alternative";
  severity?: "critical" | "material";
  statement: string;
  evidence: string;
}

export interface AuditDisputeItem {
  id: string;
  reason: string;
  evidence: string;
}

export type RiskCatalogSeverity = "critical" | "material" | "strong";

export interface RiskCatalogEntry {
  id: string;
  domain: string;
  severity: RiskCatalogSeverity;
  stages: string[];
  title: string;
  minedFrom: string[];
  filePath: string;
  body: string;
}

export interface RiskCatalogDomain {
  id: string;
  dir: string;
  title: string;
  entries: RiskCatalogEntry[];
}

export interface RiskCatalog {
  caseId: string;
  catalogDir: string;
  catalogVersion: string;
  catalogHash: string;
  domains: RiskCatalogDomain[];
  rejectedDir?: string;
  rejectedSummary: string;
  inboxDir: string;
}

export type DomainAuditFindingStatus = "mitigated" | "triggered" | "not_applicable" | "not_evaluated";

export interface DomainAuditFinding {
  id: string;
  domain: string;
  severity: RiskCatalogSeverity;
  /** Calibrated effective severity when downgraded below the catalog card's severity (monotonic: effectiveSeverity <= severity). Omitted when equal to `severity` or when status !== "triggered". */
  effectiveSeverity?: RiskCatalogSeverity;
  status: DomainAuditFindingStatus;
  stagesAffected: string[];
  evidence: string;
  summary: string;
}

export interface DomainAuditResult {
  domain: string;
  title: string;
  findings: DomainAuditFinding[];
  durationMs: number;
  error?: string;
}

export interface CellRiskAuditReport {
  version: 1;
  evalId: string;
  caseId: string;
  cellId: string;
  runId: string;
  catalogVersion: string;
  catalogHash: string;
  auditorHarness: string;
  auditorModel: string | null;
  auditorEffort: EffortLevel | null;
  createdAt: string;
  durationMs: number;
  domains: DomainAuditResult[];
  summary: {
    total: number;
    triggered: number;
    mitigated: number;
    notApplicable: number;
    notEvaluated: number;
    criticalTriggered: number;
    materialTriggered: number;
    strongTriggered: number;
  };
}

export interface TargetRiskAuditSummary {
  evalId: string;
  caseId: string;
  catalogVersion: string;
  catalogHash: string;
  auditor: string;
  createdAt: string;
  cells: Array<{
    cellId: string;
    label: string;
    runId: string;
    cached: boolean;
    auditPath: string;
    summary: CellRiskAuditReport["summary"];
    triggeredIds: string[];
    downgradedTriggered?: Record<string, RiskCatalogSeverity>;
    errorCount: number;
  }>;
}

export interface StageJudgment {
  stage: string;
  outcomeScores: CriterionScore[];
  flowScores: CriterionScore[];
  outcomeWeighted: number; // 0..100
  flowWeighted: number; // 0..100
  essentialPassed: boolean;
  goldenCoverage: GoldenCoverageItem[];
  riskChecks?: RiskCheckItem[];
  auditDisputes?: AuditDisputeItem[];
  criticalDefects: CriticalDefect[];
  goldenCandidates?: GoldenCandidate[];
  summary: string;
  judgeFailed?: boolean;
}

export interface CellEvalArtifact {
  cell: MatrixCellSpec;
  caseId: string;
  runId: string;
  runHomeDir: string;
  repoCheckoutDir: string;
  repoSource?: string;
  diffPatchPath?: string;
  resultBundlePath?: string;
  baseCommit: string;
  headCommit: string;
  flowVersion?: string | null;
  flowCommit?: string | null;
  flowHash?: string | null;
  flowMetrics: FlowMetrics;
  checks: CheckResult[];
  riskAudit?: CellRiskAuditReport;
  error?: string;
}

export interface CellEvalReport extends CellEvalArtifact {
  judgments: Record<string, StageJudgment>;
  overallOutcomeScore: number; // 0..100
  overallFlowScore: number; // 0..100
  combinedScore: number; // 0..100
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
  judgeFailed?: boolean;
  failedJudgeStages?: string[];
}

export interface MatrixRankingEntry {
  rank: number;
  cellId: string;
  label: string;
  overallOutcomeScore: number;
  overallFlowScore: number;
  combinedScore: number;
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
}

export type JudgeMode = "pipelined" | "after-all" | "none";

export interface ExecutionCellSummary {
  cellId: string;
  label: string;
  harness: string;
  model: string | null;
  resolvedModel?: string | null;
  effort?: EffortLevel | null;
  modelRevision?: string | null;
  profileName?: string | null;
  flow: string;
  flowVersion?: string | null;
  flowCommit?: string | null;
  flowHash?: string | null;
  runId: string;
  runStatus: string;
  checksPassed: number;
  checksTotal: number;
  allChecksPassed: boolean;
  totalWorks: number;
  repairRounds: number;
  hitlTurns: number;
  durationMs: number;
  usage: UsageSnapshot | null;
  error?: string;
}

export interface ExecutionSummaryReport {
  evalId: string;
  caseId: string;
  caseDir: string;
  caseTier?: string | null;
  caseComplexity?: number | null;
  caseFlow?: string;
  createdAt: string;
  status: "completed" | "failed";
  cells: ExecutionCellSummary[];
}

export interface MatrixEvalReport {
  evalId: string;
  caseId: string;
  caseDir: string;
  caseTier?: string | null;
  caseComplexity?: number | null;
  caseFlow?: string;
  createdAt: string;
  judgeHarness: string;
  judgeModel: string | null;
  judgeEffort?: EffortLevel | null;
  judgeSlug?: string;
  assessmentVersion?: string | null;
  assessmentHash?: string;
  judgingScheme?: string;
  judgeMode?: JudgeMode;
  executionSummary?: ExecutionSummaryReport;
  cells: CellEvalReport[];
  ranking: MatrixRankingEntry[];
  grandJudgeSummary: string | null;
}
