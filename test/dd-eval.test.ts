import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockHarnessAdapter } from "@deksden-com/dd-flow-cli";
import { afterEach, describe, expect, it } from "vitest";
import { loadEvalCase, parseMatrixSpec, resolveHitlAnswer } from "../src/case-loader.js";
import { collectStageEvidence, extractJsonObject } from "../src/judge.js";
import { rejudgeMatrixEval, runMatrixEval } from "../src/matrix-runner.js";
import { renderMarkdownReport } from "../src/report.js";
import { aggregateRunUsage, rankCells, scoreAxis } from "../src/scoring.js";

const EVAL_ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIBRARY_DIR = fileURLToPath(new URL("../../dd-memorybank", import.meta.url));
const TASK_PRIORITY_DIR = path.join(EVAL_ROOT, "cases", "task-priority");

const cleanupDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function initTinyRepo(files: Record<string, string>): { dir: string; head: string } {
  const dir = makeTmp("dd-eval-repo-");
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@local", "commit", "-m", "init"], {
    cwd: dir,
    stdio: "ignore",
  });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  return { dir, head };
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 5: dd-eval v3 case loading, HITL resolution, 2-axis scoring, matrix execution, and rejudge", () => {
  it("loads and validates the ported task-priority golden case on dd-tasks", () => {
    const c = loadEvalCase(TASK_PRIORITY_DIR);
    expect(c.id).toBe("task-priority");
    expect(c.flow).toBe("sdlc-free");
    expect(c.stopAfterStage).toBe("code");
    expect(Object.keys(c.assessment.scopes)).toEqual(["specify", "plan", "code"]);
    expect(c.assessment.scopes.plan!.golden.workerContexts.length).toBe(4);

    const hitl = resolveHitlAnswer(c.hitl, "specify", "What priority values should be supported?");
    expect(hitl.matched).toBe(true);
    expect(hitl.answer).toContain("urgent");

    const mergeHitl = resolveHitlAnswer(c.hitl, "merge", "Approve merge?");
    expect(mergeHitl.approve).toBe(true);
  });

  it("parses matrix specs, extracts fenced JSON, computes weighted 2-axis scores, and preserves null usage", () => {
    const cells = parseMatrixSpec("codex:o3,claude:sonnet@sdlc,opencode");
    expect(cells.map((c) => ({ h: c.harness, m: c.model, f: c.flow }))).toEqual([
      { h: "codex", m: "o3", f: undefined },
      { h: "claude", m: "sonnet", f: "sdlc" },
      { h: "opencode", m: undefined, f: undefined },
    ]);

    const extracted = extractJsonObject('Here is my verdict:\n```json\n{"summary": "good", "outcome_scores": []}\n```\n');
    expect(extracted.summary).toBe("good");

    const axisPass = scoreAxis(
      [
        { id: "a", weight: 0.6, essential: true },
        { id: "b", weight: 0.4, essential: false },
      ],
      [
        { id: "a", score: 8, rationale: "solid" },
        { id: "b", score: 5, rationale: "ok" },
      ],
    );
    expect(axisPass.weighted).toBe(68);
    expect(axisPass.essentialPassed).toBe(true);

    const axisFail = scoreAxis(
      [{ id: "a", weight: 1, essential: true }],
      [{ id: "a", score: 4.5, rationale: "missed requirement" }],
    );
    expect(axisFail.essentialPassed).toBe(false);

    // Honest UsageSnapshot aggregation keeps null when any turn lacked costUsd
    const agg = aggregateRunUsage([
      { inputTokens: 100, outputTokens: 20, reasoningTokens: null, cacheReadTokens: 10, totalTokens: 120, costUsd: 0.01, completeness: "complete" },
      { inputTokens: 50, outputTokens: 10, reasoningTokens: null, cacheReadTokens: 5, totalTokens: 60, costUsd: null, completeness: "partial" },
    ]);
    expect(agg).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      reasoningTokens: null,
      cacheReadTokens: 15,
      totalTokens: 180,
      costUsd: null,
      completeness: "partial",
    });
  });

  it("runs a 2-cell matrix over dd-flow Work Pool with HITL auto-answering, Judge, Grand Judge, and rejudge without re-running subjects", async () => {
    const { dir: repo, head } = initTinyRepo({
      "package.json": JSON.stringify({ name: "eval-demo", scripts: { test: "node -e 'process.exit(0)'" } }),
      "README.md": "# Eval Demo\n",
    });

    const caseDir = makeTmp("dd-eval-case-");
    fs.writeFileSync(
      path.join(caseDir, "case.yaml"),
      `id: mini-priority
repo: ${repo}
base_ref: ${head}
flow: sdlc-free
stop_after_stage: plan
checks:
  - name: smoke-check
    command: "node -e 'process.exit(0)'"
`,
    );
    fs.writeFileSync(path.join(caseDir, "task.md"), "Add task priority (ask clarifying questions first).");
    fs.writeFileSync(
      path.join(caseDir, "hitl-answers.yaml"),
      `answers:\n  - stage: specify\n    answer: "Use none, low, medium, high, urgent."\n`,
    );
    fs.writeFileSync(
      path.join(caseDir, "assessment.yaml"),
      `case_id: mini-priority
scopes:
  specify:
    outcome:
      - id: gaps
        weight: 0.5
        essential: true
      - id: obligations
        weight: 0.5
        essential: true
    flow:
      - id: hitl
        weight: 1.0
        essential: true
    golden:
      required_outcomes:
        - id: GOLD-SPEC-1
          statement: "Captures 5 priority values after HITL."
  plan:
    outcome:
      - id: dag
        weight: 1.0
        essential: true
    flow:
      - id: integrity
        weight: 1.0
        essential: true
    golden:
      required_outcomes:
        - id: GOLD-PLAN-1
          statement: "Produces valid plan.json DAG."
`,
    );

    let subjectTurns = 0;
    const makeSubject = (name: string, askHitl: boolean) =>
      new MockHarnessAdapter(
        (req, ctx) => {
          subjectTurns += 1;
          const workDir = req.env!.DD_FLOW_WORK_DIR!;
          const workId = req.env!.DD_FLOW_WORK_ID!;
          if (workId.includes("specify")) {
            if (askHitl && ctx.turnIndex === 1) {
              fs.writeFileSync(
                path.join(workDir, "output.json"),
                JSON.stringify({ status: "need_human", question: "Which priority values?" }),
              );
              return { output: "asking human" };
            }
            fs.writeFileSync(
              path.join(workDir, "spec.md"),
              `# Spec (${name})\n\n## Goal\nPriority values: none, low, medium, high, urgent.\n\n## Acceptance Criteria\n- Default none.\n`,
            );
            fs.writeFileSync(path.join(workDir, "output.json"), JSON.stringify({ status: "ok" }));
            return { output: "spec ready" };
          }
          if (workId.includes("plan")) {
            fs.writeFileSync(
              path.join(workDir, "plan.md"),
              `# Plan (${name})\n\nTwo tasks in a clean wave-executable DAG with verification.\n`,
            );
            fs.writeFileSync(
              path.join(workDir, "plan.json"),
              JSON.stringify({
                summary: "Plan",
                tasks: [{ id: "db", title: "DB", description: "Add priority column", depends_on: [] }],
              }),
            );
            return { output: "plan ready" };
          }
          return { output: "ok" };
        },
        { name, capabilities: { resume: true, nativeFork: true, usage: true } },
      );

    let judgeCalls = 0;
    const judgeMock = new MockHarnessAdapter(
      (req) => {
        judgeCalls += 1;
        if (req.prompt.includes("Grand Judge")) {
          return { output: "Cell alpha outperformed beta due to proper HITL clarification." };
        }
        const isAlpha = req.prompt.includes("Spec (alpha)") || req.prompt.includes("Plan (alpha)");
        const isSpec = req.prompt.includes("for stage `specify`");
        const score = isAlpha ? 9.2 : 7.0;
        const payload = isSpec
          ? {
              summary: isAlpha ? "Alpha asked HITL and produced crisp spec." : "Beta skipped HITL.",
              outcome_scores: [
                { id: "gaps", score, evidence: ["shared/specify/spec.md"], rationale: "clear", attribution: "none" },
                { id: "obligations", score, evidence: ["shared/specify/spec.md"], rationale: "complete", attribution: "none" },
              ],
              flow_scores: [
                { id: "hitl", score: isAlpha ? 9.5 : 5.0, evidence: ["hitlTurns"], rationale: isAlpha ? "asked" : "skipped", attribution: "none" },
              ],
              golden_coverage: [{ id: "GOLD-SPEC-1", status: "met", evidence: "spec.md" }],
              critical_defects: [],
            }
          : {
              summary: "Valid plan DAG.",
              outcome_scores: [{ id: "dag", score, evidence: ["shared/plan/plan.json"], rationale: "valid", attribution: "none" }],
              flow_scores: [{ id: "integrity", score, evidence: ["plan.json"], rationale: "clean", attribution: "none" }],
              golden_coverage: [{ id: "GOLD-PLAN-1", status: "met", evidence: "plan.json" }],
              critical_defects: [],
            };
        return { output: `\`\`\`json\n${JSON.stringify(payload)}\n\`\`\`` };
      },
      { name: "judge" },
    );

    const outDir = makeTmp("dd-eval-out-");
    const evalCase = loadEvalCase(caseDir);
    const adapters = {
      alpha: makeSubject("alpha", true),
      beta: makeSubject("beta", false),
      judge: judgeMock,
    };

    const report = await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("alpha,beta"),
      outDir,
      libraryDir: LIBRARY_DIR,
      judgeHarness: "judge",
      adapters,
    });

    expect(report.cells.length).toBe(2);
    expect(report.cells.every((c) => c.flowMetrics.runStatus === "completed")).toBe(true);
    expect(report.ranking[0]!.cellId).toBe("alpha");
    expect(report.ranking[0]!.allEssentialPassed).toBe(true);
    expect(report.ranking[1]!.cellId).toBe("beta");
    expect(report.ranking[1]!.allEssentialPassed).toBe(false);
    expect(report.grandJudgeSummary).toContain("alpha");
    expect(fs.existsSync(path.join(outDir, "report.json"))).toBe(true);
    expect(fs.existsSync(path.join(outDir, "report.md"))).toBe(true);

    const md = renderMarkdownReport(report);
    expect(md).toContain("Executive Comparison Matrix");
    expect(md).toContain("Grand Judge Comparative Analysis");

    // Rejudge MUST NOT re-run subject flows (subjectTurns stays identical while judgeCalls increases!)
    const turnsBeforeRejudge = subjectTurns;
    const judgeCallsBefore = judgeCalls;
    const rejudged = await rejudgeMatrixEval({
      evalDir: outDir,
      judgeHarness: "judge",
      adapters: { judge: judgeMock },
    });
    expect(subjectTurns).toBe(turnsBeforeRejudge);
    expect(judgeCalls).toBeGreaterThan(judgeCallsBefore);
    expect(rankCells(rejudged.cells)[0]!.cellId).toBe("alpha");

    // Verify collectStageEvidence preserves historical _attempts/001/output.json (original need_human question!)
    const alphaArtifact = report.cells.find((c) => c.cell.id === "alpha")!;
    const specEvidence = collectStageEvidence(alphaArtifact, "specify");
    expect(specEvidence).toContain("Which priority values?");
    expect(specEvidence).toContain("work.waiting_human");

    // Verify moved evalDir rejudge works via relative fallback paths!
    const movedDir = path.join(makeTmp("dd-eval-moved-"), "relocated");
    fs.cpSync(outDir, movedDir, { recursive: true });
    fs.rmSync(outDir, { recursive: true, force: true });
    const movedRejudge = await rejudgeMatrixEval({
      evalDir: movedDir,
      judgeHarness: "judge",
      adapters: { judge: judgeMock },
    });
    expect(movedRejudge.ranking[0]!.cellId).toBe("alpha");
  }, 20_000);

  it("handles review edge cases: matrix ID dedup, brace/backtick JSON extraction, crashed cell ranking, bad concurrency, and judge resilience", async () => {
    // 1. Matrix ID collision dedup ("codex,codex_2,codex")
    const dupCells = parseMatrixSpec("codex,codex_2,codex");
    expect(new Set(dupCells.map((c) => c.id)).size).toBe(3);

    // 2. String-aware JSON extractor handles braces in prose + backticks inside rationale
    const tricky = 'Note: {prose} before.\n```json\n{"summary":"ok","outcome_scores":[{"id":"a","score":8,"rationale":"use ```ts\\nconst x = {};\\n```"}]}\n```\nTrailing {brace}';
    const parsed = extractJsonObject(tricky);
    expect(parsed.summary).toBe("ok");

    // 3. Stage-specific HITL match takes precedence over wildcard "*" match
    const hitlSpec = {
      rules: [
        { stage: "*", match: "priority", answer: "wildcard-answer" },
        { stage: "specify", match: "priority", answer: "stage-specific-answer" },
      ],
    };
    expect(resolveHitlAnswer(hitlSpec, "specify", "What priority?").answer).toBe("stage-specific-answer");

    // 4. Invalid concurrency rejected cleanly; crashed cell gets allChecksPassed=false & ranks below complete cell; judge failure degrades cleanly
    const { dir: repo, head } = initTinyRepo({ "README.md": "# demo\n" });
    const caseDir = makeTmp("dd-eval-err-case-");
    fs.writeFileSync(
      path.join(caseDir, "case.yaml"),
      `id: err-case\nrepo: ${repo}\nbase_ref: ${head}\nflow: sdlc-free\nstop_after_stage: specify\nchecks:\n  - name: ok\n    command: "node -e 'process.exit(0)'"\n`,
    );
    fs.writeFileSync(path.join(caseDir, "task.md"), "Do task");
    fs.writeFileSync(
      path.join(caseDir, "assessment.yaml"),
      `case_id: err-case\nscopes:\n  specify:\n    outcome:\n      - id: g\n        weight: 1\n        essential: true\n    flow:\n      - id: f\n        weight: 1\n        essential: true\n    golden:\n      required_outcomes:\n        - id: G1\n          statement: "Must work"\n`,
    );
    const evalCase = loadEvalCase(caseDir);

    const goodAdapter = new MockHarnessAdapter((req) => {
      const workDir = req.env!.DD_FLOW_WORK_DIR!;
      fs.writeFileSync(path.join(workDir, "spec.md"), "# Spec\n\n## Goal\nValid complete spec with acceptance criteria.\n");
      return { output: "ok" };
    }, { name: "good" });
    const brokenAdapter = new MockHarnessAdapter(() => ({ exitCode: 1, output: "", error: "boom" }), { name: "broken" });
    const flakyJudge = new MockHarnessAdapter(() => ({ output: "NOT JSON AT ALL" }), { name: "flaky" });

    await expect(
      runMatrixEval({
        evalCase,
        cells: parseMatrixSpec("good"),
        outDir: makeTmp("dd-eval-bad-conc-"),
        libraryDir: LIBRARY_DIR,
        judgeHarness: "flaky",
        concurrency: Number.NaN,
        adapters: { good: goodAdapter, flaky: flakyJudge },
      }),
    ).rejects.toThrow(RangeError);

    const outDir = makeTmp("dd-eval-resilient-");
    const report = await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("broken,good"),
      outDir,
      libraryDir: LIBRARY_DIR,
      judgeHarness: "flaky",
      adapters: { good: goodAdapter, broken: brokenAdapter, flaky: flakyJudge },
      skipGrandJudge: true,
    });
    // Judge JSON failure did NOT crash runMatrixEval; report.json written; good ranks #1 ahead of broken!
    expect(fs.existsSync(path.join(outDir, "report.json"))).toBe(true);
    expect(report.ranking[0]!.cellId).toBe("good");
    const brokenReport = report.cells.find((c) => c.cell.id === "broken")!;
    expect(brokenReport.allChecksPassed).toBe(false);
    expect(brokenReport.allEssentialPassed).toBe(false);

    // 5. Preflight auth guard rejects unauthenticated judge before running subject cells OR overwriting rejudge reports
    const unauthedJudge = {
      name: "unauthed",
      capabilities: { resume: false, nativeFork: false, usage: false },
      async preflightAuth() {
        return { ok: false, error: "missing test token" };
      },
      async start() {
        return { exitCode: 0, output: "{}", nativeSessionId: null };
      },
      async send() {
        return { exitCode: 0, output: "{}", nativeSessionId: null };
      },
    };
    const failOutDir = path.join(makeTmp("dd-eval-unauthed-"), "eval-out");
    await expect(
      runMatrixEval({
        evalCase,
        cells: parseMatrixSpec("good"),
        outDir: failOutDir,
        libraryDir: LIBRARY_DIR,
        judgeHarness: "unauthed",
        adapters: { good: goodAdapter, unauthed: unauthedJudge },
      }),
    ).rejects.toThrow(/preflight failed: missing test token/);
    expect(fs.existsSync(failOutDir)).toBe(false);

    const existingReport = fs.readFileSync(path.join(outDir, "report.json"), "utf8");
    await expect(
      rejudgeMatrixEval({
        evalDir: outDir,
        judgeHarness: "unauthed",
        adapters: { unauthed: unauthedJudge },
      }),
    ).rejects.toThrow(/preflight failed: missing test token/);
    expect(fs.readFileSync(path.join(outDir, "report.json"), "utf8")).toBe(existingReport);
  }, 20_000);
});
