import type { EffortLevel, UsageSnapshot } from "@deksden-com/dd-harness";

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
  tier?: "L1" | "L2" | "L3" | "L4";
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

export interface StageJudgment {
  stage: string;
  outcomeScores: CriterionScore[];
  flowScores: CriterionScore[];
  outcomeWeighted: number; // 0..100
  flowWeighted: number; // 0..100
  essentialPassed: boolean;
  goldenCoverage: GoldenCoverageItem[];
  riskChecks?: RiskCheckItem[];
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
  flowMetrics: FlowMetrics;
  checks: CheckResult[];
  error?: string;
}

export interface CellEvalReport extends CellEvalArtifact {
  judgments: Record<string, StageJudgment>;
  overallOutcomeScore: number; // 0..100
  overallFlowScore: number; // 0..100
  combinedScore: number; // 0..100
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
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
  flow: string;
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
  assessmentHash?: string;
  judgeMode?: JudgeMode;
  executionSummary?: ExecutionSummaryReport;
  cells: CellEvalReport[];
  ranking: MatrixRankingEntry[];
  grandJudgeSummary: string | null;
}
