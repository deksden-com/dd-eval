import type { UsageSnapshot } from "@deksden-com/dd-harness";
import type { LocalCoordinator } from "@deksden-com/dd-flow-cli";
import type {
  CellEvalReport,
  CriterionDef,
  CriterionScore,
  FlowMetrics,
  MatrixRankingEntry,
  StageJudgment,
} from "./types.js";

export const ESSENTIAL_PASS_THRESHOLD = 6.0; // out of 10

function clampScore(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(10, Math.round(n * 100) / 100));
}

/**
 * Normalizes weights and computes a 0..100 weighted score plus essential gate verification.
 */
export function scoreAxis(
  criteria: CriterionDef[],
  rawScores: Array<{
    id: string;
    score: number;
    evidence?: string[];
    rationale?: string;
    attribution?: CriterionScore["attribution"];
  }>,
): { scores: CriterionScore[]; weighted: number; essentialPassed: boolean } {
  const byId = new Map(rawScores.map((r) => [r.id, r]));
  const totalWeight = criteria.reduce((acc, c) => acc + c.weight, 0) || 1;

  let weightedSum = 0;
  let essentialPassed = true;
  const scores: CriterionScore[] = [];

  for (const c of criteria) {
    const found = byId.get(c.id);
    const s = clampScore(found?.score ?? 0);
    const passedEssential = !c.essential || s >= ESSENTIAL_PASS_THRESHOLD;
    if (!passedEssential) essentialPassed = false;
    weightedSum += (s / 10) * (c.weight / totalWeight) * 100;
    scores.push({
      id: c.id,
      score: s,
      weight: c.weight,
      essential: c.essential,
      passedEssential,
      evidence: Array.isArray(found?.evidence) ? found.evidence.map(String) : [],
      rationale: typeof found?.rationale === "string" ? found.rationale : "No rationale provided.",
      attribution: found?.attribution,
    });
  }

  return {
    scores,
    weighted: Math.round(weightedSum * 10) / 10,
    essentialPassed,
  };
}

const EXCLUSIVE_INPUT_HARNESSES = new Set(["agy", "claude", "opencode"]);

/**
 * Normalizes adapter turn UsageSnapshot so `inputTokens` is always cache-inclusive
 * across harnesses (codex/grok already report cache-inclusive `inputTokens`, whereas
 * agy/claude/opencode report non-cached `inputTokens` separately from `cacheReadTokens`,
 * and claude also tracks `cache_creation_input_tokens` inside `totalTokens`).
 */
export function normalizeTurnUsage(usage: UsageSnapshot, harness?: string | null): UsageSnapshot {
  if (!harness || !EXCLUSIVE_INPUT_HARNESSES.has(harness)) {
    return usage;
  }
  if (typeof usage.inputTokens !== "number" || !Number.isFinite(usage.inputTokens)) {
    return usage;
  }
  const hasCacheRead = typeof usage.cacheReadTokens === "number" && Number.isFinite(usage.cacheReadTokens);
  const baseCacheRead = hasCacheRead ? usage.cacheReadTokens! : 0;
  const hasOutput = typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens);
  const outputForMax = hasOutput ? usage.outputTokens! : 0;
  const reasoningForMax =
    typeof usage.reasoningTokens === "number" && Number.isFinite(usage.reasoningTokens) ? usage.reasoningTokens : 0;
  const hasTotal = typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens);

  // Claude/OpenCode report cache-write separately from inputTokens and cacheReadTokens;
  // prefer explicit cacheWriteTokens when present, else infer from totalTokens minus reasoning.
  const explicitCacheWrite =
    typeof usage.cacheWriteTokens === "number" &&
    Number.isFinite(usage.cacheWriteTokens) &&
    usage.cacheWriteTokens >= 0
      ? usage.cacheWriteTokens
      : null;
  const inferredCacheWrite =
    (harness === "claude" || harness === "opencode") && hasTotal && hasOutput
      ? Math.max(0, usage.totalTokens! - (usage.inputTokens + baseCacheRead + outputForMax + reasoningForMax))
      : 0;
  const cacheWrite = explicitCacheWrite ?? inferredCacheWrite;

  if (!hasCacheRead && cacheWrite === 0) {
    return usage;
  }

  const normalizedInput = usage.inputTokens + baseCacheRead + cacheWrite;
  const normalizedTotal = hasTotal
    ? Math.max(usage.totalTokens!, normalizedInput + outputForMax + reasoningForMax)
    : null;
  return {
    ...usage,
    inputTokens: normalizedInput,
    totalTokens: normalizedTotal,
  };
}

/**
 * Aggregates honest UsageSnapshot across all `work.agent_turn` events in a run.
 * Preserves `null` whenever a counter was unmeasured (null/undefined/NaN) on ANY turn (never fakes `0`).
 */
export function aggregateRunUsage(usages: UsageSnapshot[]): UsageSnapshot | null {
  if (usages.length === 0) return null;
  const sumField = (getter: (u: UsageSnapshot) => number | null | undefined): number | null => {
    let total = 0;
    for (const u of usages) {
      const v = getter(u);
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      total += v;
    }
    return total;
  };
  const inputTokens = sumField((u) => u.inputTokens);
  const outputTokens = sumField((u) => u.outputTokens);
  const reasoningTokens = sumField((u) => u.reasoningTokens);
  const cacheReadTokens = sumField((u) => u.cacheReadTokens);
  const totalTokens = sumField((u) => u.totalTokens);
  const costUsdRaw = sumField((u) => u.costUsd);
  const costUsd = costUsdRaw === null ? null : Math.round(costUsdRaw * 1_000_000) / 1_000_000;
  const completeness =
    usages.every((u) => u.completeness === "complete") && inputTokens !== null && outputTokens !== null && costUsd !== null
      ? "complete"
      : "partial";
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    totalTokens,
    costUsd,
    completeness,
  };
}

const UNMEASURED_USAGE: UsageSnapshot = {
  inputTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  cacheReadTokens: null,
  totalTokens: null,
  costUsd: null,
  completeness: "partial",
};

export function extractFlowMetrics(
  coordinator: LocalCoordinator,
  runId: string,
  durationMs: number,
): FlowMetrics {
  const run = coordinator.getRun(runId);
  const works = coordinator.listWorks(runId);
  const events = coordinator.listEvents(runId);

  const stagesVisited: string[] = [];
  for (const w of works) {
    if (w.parentWorkId === null && !stagesVisited.includes(w.stageId)) {
      stagesVisited.push(w.stageId);
    }
  }
  const repairRounds = works.reduce((acc, w) => acc + w.repairRound, 0);
  const hitlTurns = events.filter((e) => e.type === "work.human_answered").length;

  // Include EVERY work.agent_turn event: turns with usage: null force honest null/partial aggregation
  const usages: UsageSnapshot[] = [];
  const resolvedModels: string[] = [];
  const seenResolved = new Set<string>();
  for (const ev of events) {
    if (ev.type === "work.agent_turn") {
      if (typeof ev.payload?.resolvedModel === "string") {
        const rm = ev.payload.resolvedModel.trim();
        if (rm && !seenResolved.has(rm)) {
          seenResolved.add(rm);
          resolvedModels.push(rm);
        }
      }
      if (ev.payload?.usage && typeof ev.payload.usage === "object") {
        const turnHarness = typeof ev.payload?.harness === "string" ? ev.payload.harness : null;
        usages.push(normalizeTurnUsage(ev.payload.usage as UsageSnapshot, turnHarness));
      } else {
        usages.push(UNMEASURED_USAGE);
      }
    }
  }

  return {
    runId,
    runStatus: run?.status ?? "unknown",
    stagesVisited,
    totalWorks: works.length,
    repairRounds,
    hitlTurns,
    durationMs,
    usage: aggregateRunUsage(usages),
    ...(resolvedModels.length > 0 ? { resolvedModels } : {}),
  };
}

export function summarizeCellScores(
  judgments: Record<string, StageJudgment>,
  opts?: { error?: string; runStatus?: string },
): {
  overallOutcomeScore: number;
  overallFlowScore: number;
  combinedScore: number;
  allEssentialPassed: boolean;
} {
  const list = Object.values(judgments);
  if (list.length === 0) {
    return { overallOutcomeScore: 0, overallFlowScore: 0, combinedScore: 0, allEssentialPassed: false };
  }
  const avg = (nums: number[]): number => Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
  const overallOutcomeScore = avg(list.map((j) => j.outcomeWeighted));
  const overallFlowScore = avg(list.map((j) => j.flowWeighted));
  const combinedScore = Math.round((overallOutcomeScore * 0.6 + overallFlowScore * 0.4) * 10) / 10;
  const completedCleanly = !opts?.error && (!opts?.runStatus || opts.runStatus === "completed");
  const allEssentialPassed = completedCleanly && list.every((j) => j.essentialPassed);
  return { overallOutcomeScore, overallFlowScore, combinedScore, allEssentialPassed };
}

export function rankCells(cells: CellEvalReport[]): MatrixRankingEntry[] {
  const isCleanComplete = (c: CellEvalReport): boolean => !c.error && c.flowMetrics.runStatus === "completed";
  const sorted = [...cells].sort((a, b) => {
    if (isCleanComplete(a) !== isCleanComplete(b)) return isCleanComplete(a) ? -1 : 1;
    if (a.allEssentialPassed !== b.allEssentialPassed) return a.allEssentialPassed ? -1 : 1;
    if (a.allChecksPassed !== b.allChecksPassed) return a.allChecksPassed ? -1 : 1;
    if (b.combinedScore !== a.combinedScore) return b.combinedScore - a.combinedScore;
    if (b.overallOutcomeScore !== a.overallOutcomeScore) return b.overallOutcomeScore - a.overallOutcomeScore;
    if (a.flowMetrics.repairRounds !== b.flowMetrics.repairRounds) {
      return a.flowMetrics.repairRounds - b.flowMetrics.repairRounds;
    }
    if (a.flowMetrics.durationMs !== b.flowMetrics.durationMs) {
      return a.flowMetrics.durationMs - b.flowMetrics.durationMs;
    }
    return a.cell.id.localeCompare(b.cell.id);
  });

  return sorted.map((c, idx) => ({
    rank: idx + 1,
    cellId: c.cell.id,
    label: c.cell.label,
    overallOutcomeScore: c.overallOutcomeScore,
    overallFlowScore: c.overallFlowScore,
    combinedScore: c.combinedScore,
    allChecksPassed: c.allChecksPassed,
    allEssentialPassed: c.allEssentialPassed,
  }));
}
