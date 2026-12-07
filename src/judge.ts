import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HarnessAdapter } from "@deksden-com/dd-flow-cli";
import { scoreAxis } from "./scoring.js";
import type {
  AssessmentSpec,
  CellEvalArtifact,
  CellEvalReport,
  CriticalDefect,
  DefectAttribution,
  GoldenCoverageItem,
  StageAssessmentSpec,
  StageJudgment,
} from "./types.js";

const MAX_ARTIFACT_BYTES = 18_000;
const MAX_ATTEMPT_BYTES = 8_000;
const MAX_DIFF_BYTES = 24_000;

/**
 * String-aware balanced `{ ... }` scanner that handles backticks and braces inside JSON strings
 * as well as prose containing stray `{` or `}` before/after the JSON payload.
 */
function findBalancedJsonObjects(text: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let startIdx = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) startIdx = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && startIdx !== -1) {
          const candidate = text.slice(startIdx, i + 1);
          try {
            const parsed = JSON.parse(candidate) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              results.push(parsed as Record<string, unknown>);
            }
          } catch {
            // not valid JSON; continue scanning
          }
          startIdx = -1;
        }
      }
    }
  }
  return results;
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  // 1. Direct JSON
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // try balanced scanning
  }

  // 2. Prefer the last balanced JSON object that looks like a StageJudgment (or last valid object)
  const objects = findBalancedJsonObjects(trimmed);
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i]!;
    if ("outcome_scores" in obj || "flow_scores" in obj || "summary" in obj) {
      return obj;
    }
  }
  if (objects.length > 0) {
    return objects[objects.length - 1]!;
  }

  throw new Error(`Judge did not return a valid JSON object. Raw output head: ${trimmed.slice(0, 300)}`);
}

function readTruncated(filePath: string, limit = MAX_ARTIFACT_BYTES): string {
  const raw = fs.readFileSync(filePath, "utf8");
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}\n...[truncated ${raw.length - limit} chars]`;
}

function matchesStageDirName(dirName: string, stage: string): boolean {
  if (dirName === stage) return true;
  if (/^\d+-/.test(dirName)) {
    return dirName.slice(dirName.indexOf("-") + 1) === stage;
  }
  return false;
}

function readHitlAndFailureEvents(runHomeDir: string, runId: string): string[] {
  const dbPath = path.join(runHomeDir, "coordinator.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT work_id, type, payload_json, created_at FROM events WHERE run_id = ? AND type IN ('work.waiting_human', 'work.human_answered', 'work.failed', 'session.fallback') ORDER BY id ASC",
      )
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map(
      (r) => `[${String(r.created_at)}] ${String(r.type)} (${String(r.work_id ?? "run")}): ${String(r.payload_json).slice(0, 1200)}`,
    );
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Collects bounded, verifiable candidate evidence from a completed dd-flow run directory,
 * including historical `_attempts/<nnn>/output.json` & `context-pack.md` (preserving original `need_human` questions!)
 * plus coordinator HITL events and `git diff`.
 */
export function collectStageEvidence(artifact: CellEvalArtifact, stage: string): string {
  const runDir = path.join(artifact.runHomeDir, "runs", artifact.runId);
  const parts: string[] = [
    "## Run & Flow Metrics",
    JSON.stringify(artifact.flowMetrics, null, 2),
  ];

  if (artifact.error) {
    parts.push(`## Cell Execution Error\n${artifact.error}`);
  }

  if (artifact.checks.length > 0) {
    parts.push("## Objective Product Checks", JSON.stringify(artifact.checks, null, 2));
  }

  const events = readHitlAndFailureEvents(artifact.runHomeDir, artifact.runId);
  if (events.length > 0) {
    parts.push(`## Coordinator HITL & Lifecycle Events\n\`\`\`\n${events.join("\n")}\n\`\`\``);
  }

  // Collect shared artifacts (portable cross-stage handoffs)
  const sharedDir = path.join(runDir, "shared");
  if (fs.existsSync(sharedDir)) {
    const walkShared = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkShared(full);
        } else if (entry.isFile() && /\.(md|json|yaml|yml|txt)$/i.test(entry.name)) {
          const rel = path.relative(runDir, full).split(path.sep).join("/");
          parts.push(`### Artifact \`${rel}\`\n\`\`\`\n${readTruncated(full)}\n\`\`\``);
        }
      }
    };
    walkShared(sharedDir);
  }

  // Collect stage-specific work artifacts + bounded historical `_attempts` (preserves need_human questions & pre-repair context packs)
  const stagesDir = path.join(runDir, "stages");
  if (fs.existsSync(stagesDir)) {
    const matchingStages = fs
      .readdirSync(stagesDir)
      .filter((d) => matchesStageDirName(d, stage))
      .sort();
    for (const sDirName of matchingStages) {
      const sDir = path.join(stagesDir, sDirName);
      const walkStage = (dir: string, depth: number, inAttempts: boolean): void => {
        if (depth > 4) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkStage(full, depth + 1, inAttempts || entry.name === "_attempts");
          } else if (entry.isFile() && entry.name !== "code.bundle") {
            const rel = path.relative(runDir, full).split(path.sep).join("/");
            if (inAttempts) {
              if (entry.name === "output.json" || entry.name === "context-pack.md" || entry.name === "prepare.json") {
                parts.push(`### Historical Attempt File \`${rel}\`\n\`\`\`\n${readTruncated(full, MAX_ATTEMPT_BYTES)}\n\`\`\``);
              }
            } else if (/\.(md|json|patch)$/i.test(entry.name)) {
              parts.push(`### Stage File \`${rel}\`\n\`\`\`\n${readTruncated(full, 12_000)}\n\`\`\``);
            }
          }
        }
      };
      walkStage(sDir, 0, false);
    }
  }

  // Collect git diff if code changed
  if (artifact.headCommit && artifact.baseCommit && artifact.headCommit !== artifact.baseCommit) {
    if (fs.existsSync(artifact.repoCheckoutDir)) {
      try {
        const stat = execFileSync("git", ["diff", "--stat", `${artifact.baseCommit}..${artifact.headCommit}`], {
          cwd: artifact.repoCheckoutDir,
          encoding: "utf8",
        });
        const diff = execFileSync("git", ["diff", `${artifact.baseCommit}..${artifact.headCommit}`], {
          cwd: artifact.repoCheckoutDir,
          encoding: "utf8",
        });
        const diffBody =
          diff.length > MAX_DIFF_BYTES
            ? `${diff.slice(0, MAX_DIFF_BYTES)}\n...[truncated ${diff.length - MAX_DIFF_BYTES} chars]`
            : diff;
        parts.push(
          `### Git Diff Stat (${artifact.baseCommit.slice(0, 10)}..${artifact.headCommit.slice(0, 10)})\n\`\`\`\n${stat.trim()}\n\`\`\``,
          `### Git Diff\n\`\`\`diff\n${diffBody}\n\`\`\``,
        );
      } catch (err) {
        parts.push(`### Git Diff\n(unavailable: ${err instanceof Error ? err.message : String(err)})`);
      }
    } else {
      parts.push(`### Git Diff\n(repo checkout not found at ${artifact.repoCheckoutDir} during detached rejudge)`);
    }
  }

  return parts.join("\n\n");
}

export function buildStageJudgePrompt(
  spec: StageAssessmentSpec,
  evidence: string,
  taskPrompt: string,
): string {
  return [
    `You are an independent, strict, read-only evaluation Judge for stage \`${spec.stage}\`.`,
    `Evaluate ONLY the provided candidate evidence against the stage's golden standard and criteria.`,
    `Do NOT modify files or run tools. Do NOT penalize valid \`accepted_alternatives\`.`,
    `When a defect occurs in \`plan\` or \`code\`, distinguish \`attribution\`:`,
    `- "planner" (missing/wrong decision in plan itself),`,
    `- "flow_projection" (knowledge existed in plan/spec but was lost in Context Pack projection),`,
    `- "worker" (implementation/execution defect),`,
    `- "none" (no defect).`,
    "",
    "## Original Task Prompt",
    taskPrompt,
    "",
    `## Stage Assessment Rubric & Golden Standard (\`${spec.stage}\`)`,
    spec.note ? `Note: ${spec.note}` : "",
    JSON.stringify(spec, null, 2),
    "",
    "## Candidate Evidence",
    evidence,
    "",
    "## Required JSON Output (reply with ONLY a single valid JSON object matching this exact schema)",
    "```json",
    JSON.stringify(
      {
        summary: "2-3 sentence factual verdict grounded in evidence",
        outcome_scores: spec.outcome.map((c) => ({
          id: c.id,
          score: 8.5,
          evidence: ["path/or/artifact citation"],
          rationale: "concise evidence-backed reason",
          attribution: "none",
        })),
        flow_scores: spec.flow.map((c) => ({
          id: c.id,
          score: 9.0,
          evidence: ["metric/artifact citation"],
          rationale: "concise evidence-backed reason",
          attribution: "none",
        })),
        golden_coverage: spec.golden.requiredOutcomes.map((g) => ({
          id: g.id,
          status: "met",
          evidence: "exact artifact/section proving coverage or gap",
        })),
        critical_defects: [
          {
            severity: "high",
            attribution: "planner",
            message: "only include real critical/high/medium defects; use [] if none",
            evidence: "artifact/file reference",
          },
        ],
      },
      null,
      2,
    ),
    "```",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseAttribution(val: unknown): DefectAttribution {
  if (val === "planner" || val === "flow_projection" || val === "worker") return val;
  return "none";
}

function parseAxisArray(
  raw: unknown,
  axisName: string,
  expectedIds: string[],
): Array<{ id: string; score: number; evidence: string[]; rationale: string; attribution: DefectAttribution }> {
  if (!Array.isArray(raw)) {
    throw new Error(`Judge JSON missing "${axisName}" array`);
  }
  const items = (raw as Array<Record<string, unknown>>).map((r, idx) => {
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    const score = typeof r?.score === "number" ? r.score : Number.NaN;
    if (!id || !Number.isFinite(score)) {
      throw new Error(`Judge JSON ${axisName}[${idx}] requires string id and finite numeric score`);
    }
    return {
      id,
      score,
      evidence: Array.isArray(r.evidence) ? r.evidence.map(String) : [],
      rationale: typeof r.rationale === "string" ? r.rationale : "",
      attribution: parseAttribution(r.attribution),
    };
  });
  const gotIds = new Set(items.map((i) => i.id));
  const missing = expectedIds.filter((id) => !gotIds.has(id));
  if (missing.length > 0) {
    throw new Error(`Judge JSON ${axisName} missing required criterion id(s): ${missing.join(", ")}`);
  }
  return items;
}

export function buildFailedStageJudgment(spec: StageAssessmentSpec, errorMessage: string): StageJudgment {
  const zeroOutcome = scoreAxis(
    spec.outcome,
    spec.outcome.map((c) => ({ id: c.id, score: 0, rationale: `Judge failed: ${errorMessage}` })),
  );
  const zeroFlow = scoreAxis(
    spec.flow,
    spec.flow.map((c) => ({ id: c.id, score: 0, rationale: `Judge failed: ${errorMessage}` })),
  );
  return {
    stage: spec.stage,
    outcomeScores: zeroOutcome.scores,
    flowScores: zeroFlow.scores,
    outcomeWeighted: 0,
    flowWeighted: 0,
    essentialPassed: false,
    goldenCoverage: spec.golden.requiredOutcomes.map((g) => ({
      id: g.id,
      status: "missed",
      evidence: `Not evaluated due to judge error: ${errorMessage}`,
    })),
    criticalDefects: [
      {
        severity: "critical",
        stage: spec.stage,
        attribution: "none",
        message: `Judge failed for stage "${spec.stage}": ${errorMessage}`,
      },
    ],
    summary: `Judge evaluation failed: ${errorMessage}`,
  };
}

export async function judgeStage(params: {
  adapter: HarnessAdapter;
  model?: string;
  spec: StageAssessmentSpec;
  artifact: CellEvalArtifact;
  taskPrompt: string;
  timeoutMs?: number;
}): Promise<StageJudgment> {
  const evidence = collectStageEvidence(params.artifact, params.spec.stage);
  const prompt = buildStageJudgePrompt(params.spec, evidence, params.taskPrompt);
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-judge-"));

  try {
    const res = await params.adapter.start({
      prompt,
      cwd: scratchDir,
      model: params.model,
      timeoutMs: params.timeoutMs ?? 180_000,
    });
    if (res.exitCode !== 0) {
      throw new Error(`Judge (${params.adapter.name}) failed with exit ${res.exitCode}: ${res.error ?? res.output}`);
    }

    const parsed = extractJsonObject(res.output);
    const outcomeItems = parseAxisArray(
      parsed.outcome_scores,
      "outcome_scores",
      params.spec.outcome.map((c) => c.id),
    );
    const flowItems = parseAxisArray(
      parsed.flow_scores,
      "flow_scores",
      params.spec.flow.map((c) => c.id),
    );

    const outcome = scoreAxis(params.spec.outcome, outcomeItems);
    const flow = scoreAxis(params.spec.flow, flowItems);

    const goldenCoverage: GoldenCoverageItem[] = Array.isArray(parsed.golden_coverage)
      ? (parsed.golden_coverage as Array<Record<string, unknown>>).map((g) => {
          const st = String(g.status ?? "missed").toLowerCase();
          return {
            id: String(g.id ?? ""),
            status: st === "met" || st === "partial" ? st : "missed",
            evidence: String(g.evidence ?? ""),
          };
        })
      : [];

    const criticalDefects: CriticalDefect[] = Array.isArray(parsed.critical_defects)
      ? (parsed.critical_defects as Array<Record<string, unknown>>)
          .filter((d) => d && typeof d.message === "string" && d.message.trim().length > 0)
          .map((d) => {
            const sev = String(d.severity ?? "medium").toLowerCase();
            return {
              severity: sev === "critical" || sev === "high" ? sev : "medium",
              stage: params.spec.stage,
              attribution: parseAttribution(d.attribution),
              message: String(d.message).trim(),
              evidence: typeof d.evidence === "string" ? d.evidence : undefined,
            };
          })
      : [];

    return {
      stage: params.spec.stage,
      outcomeScores: outcome.scores,
      flowScores: flow.scores,
      outcomeWeighted: outcome.weighted,
      flowWeighted: flow.weighted,
      essentialPassed: outcome.essentialPassed && flow.essentialPassed,
      goldenCoverage,
      criticalDefects,
      summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
    };
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function runGrandJudge(params: {
  adapter: HarnessAdapter;
  model?: string;
  caseId: string;
  cells: CellEvalReport[];
  timeoutMs?: number;
}): Promise<string> {
  if (params.cells.length < 2) {
    return "Single-cell run; comparative Grand Judge synthesis skipped.";
  }
  const compact = params.cells.map((c) => ({
    cell: c.cell.label,
    runStatus: c.flowMetrics.runStatus,
    error: c.error ?? null,
    overallOutcomeScore: c.overallOutcomeScore,
    overallFlowScore: c.overallFlowScore,
    combinedScore: c.combinedScore,
    allEssentialPassed: c.allEssentialPassed,
    allChecksPassed: c.allChecksPassed,
    repairs: c.flowMetrics.repairRounds,
    hitlTurns: c.flowMetrics.hitlTurns,
    durationSec: Number((c.flowMetrics.durationMs / 1000).toFixed(1)),
    usage: c.flowMetrics.usage,
    stages: Object.fromEntries(
      Object.entries(c.judgments).map(([k, j]) => [
        k,
        {
          outcome: j.outcomeWeighted,
          flow: j.flowWeighted,
          essential: j.essentialPassed,
          summary: j.summary,
          criticalDefects: j.criticalDefects,
        },
      ]),
    ),
  }));

  const prompt = [
    `You are the Grand Judge comparing ${params.cells.length} matrix cells for eval case \`${params.caseId}\`.`,
    `Produce a concise, evidence-grounded Markdown comparison (max 20 lines) covering:`,
    `1. Winner and why (separating Outcome quality vs Flow discipline vs Cost/Latency),`,
    `2. Key architectural/quality differences between cells,`,
    `3. Whether any observed failures stem from the candidate model/harness vs flow/Context-Pack projection.`,
    `Do NOT run any tools.`,
    "",
    "## Structured Cell Reports",
    JSON.stringify(compact, null, 2),
  ].join("\n");

  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-grand-"));
  try {
    const res = await params.adapter.start({
      prompt,
      cwd: scratchDir,
      model: params.model,
      timeoutMs: params.timeoutMs ?? 120_000,
    });
    if (res.exitCode !== 0) {
      return `Grand Judge failed (exit ${res.exitCode}): ${res.error ?? "unknown error"}`;
    }
    return res.output.trim();
  } catch (err) {
    return `Grand Judge threw error: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export function selectEvaluatedStages(assessment: AssessmentSpec, stagesVisited: string[]): StageAssessmentSpec[] {
  const visitedSet = new Set(stagesVisited);
  const matched = Object.values(assessment.scopes).filter((s) => visitedSet.has(s.stage));
  if (matched.length === 0) {
    const first = Object.values(assessment.scopes)[0];
    return first ? [first] : [];
  }
  return matched;
}
