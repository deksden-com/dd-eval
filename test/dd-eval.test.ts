import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LocalCoordinator } from "@deksden-com/dd-flow-cli";
import { MockHarnessAdapter } from "@deksden-com/dd-harness";
import { afterEach, describe, expect, it } from "vitest";
import { archiveEvalDir, buildBenchmarkEntries, extractEvalArchive, recordBenchmarkEntries } from "../src/archive.js";
import { loadAssessmentFile, loadCaseCatalog, loadEvalCase, parseMatrixSpec, resolveHitlAnswer } from "../src/case-loader.js";
import { parseFlags, resolveRejudgeTargets, validateCommandFlags } from "../src/cli.js";
import { buildStageJudgePrompt, collectStageEvidence, extractJsonObject, judgeStage, runGrandJudge } from "../src/judge.js";
import {
  formatJudgeSlug,
  parseJudgeSpec,
  parseJudgesSpec,
  REPEAT_HITL_DELEGATION_ANSWER,
  rejudgeBatch,
  rejudgeMatrixEval,
  resolveEffectiveHitlAnswer,
  runMatrixEval,
} from "../src/matrix-runner.js";
import { renderMarkdownReport } from "../src/report.js";
import { aggregateRunUsage, extractFlowMetrics, normalizeTurnUsage, rankCells, scoreAxis } from "../src/scoring.js";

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
    // Concurrent rejudge runs stage judgments in parallel with safe worktree locking & deterministic output + judgment key order
    const parsedCli = parseFlags(["run", "cases/x", "--matrix", "a,b", "--judge-concurrency", "4", "--concurrency", "2"]);
    expect(parsedCli.flags["judge-concurrency"]).toBe("4");
    expect(parsedCli.flags.concurrency).toBe("2");

    let activeJudges = 0;
    let maxConcurrentJudges = 0;
    const concurrentJudge = new MockHarnessAdapter(async (req) => {
      if (req.prompt.includes("Grand Judge")) return { output: "Winner" };
      activeJudges += 1;
      maxConcurrentJudges = Math.max(maxConcurrentJudges, activeJudges);
      try {
        const isSpec = req.prompt.includes("for stage `specify`");
        // Delay `specify` longer than `plan` to prove Object.keys(judgments) stays ["specify", "plan"]
        await new Promise((r) => setTimeout(r, isSpec ? 60 : 10));
        const isAlpha = req.prompt.includes("Spec (alpha)") || req.prompt.includes("Plan (alpha)");
        const score = isAlpha ? 9.2 : 7.0;
        const payload = isSpec
          ? {
              summary: "concurrent spec",
              outcome_scores: [
                { id: "gaps", score, evidence: ["shared/specify/spec.md"], rationale: "ok", attribution: "none" },
                { id: "obligations", score, evidence: ["shared/specify/spec.md"], rationale: "ok", attribution: "none" },
              ],
              flow_scores: [{ id: "hitl", score: isAlpha ? 9.5 : 5.0, evidence: ["e"], rationale: "ok", attribution: "none" }],
            }
          : {
              summary: "concurrent plan",
              outcome_scores: [{ id: "dag", score, evidence: ["shared/plan/plan.json"], rationale: "ok", attribution: "none" }],
              flow_scores: [{ id: "integrity", score: 9.0, evidence: ["e"], rationale: "ok", attribution: "none" }],
            };
        return { output: JSON.stringify(payload) };
      } finally {
        activeJudges -= 1;
      }
    }, { name: "conc-judge" });
    const concRejudge = await rejudgeMatrixEval({
      evalDir: movedDir,
      judgeHarness: "conc-judge",
      concurrency: 3,
      adapters: { "conc-judge": concurrentJudge },
    });
    expect(maxConcurrentJudges).toBeGreaterThanOrEqual(2);
    expect(concRejudge.cells.map((c) => c.cell.id)).toEqual(movedRejudge.cells.map((c) => c.cell.id));
    expect(Object.keys(concRejudge.cells[0]!.judgments)).toEqual(["specify", "plan"]);
    expect(concRejudge.ranking[0]!.cellId).toBe("alpha");
    for (const badConc of [0, 1.5]) {
      await expect(
        rejudgeMatrixEval({
          evalDir: movedDir,
          judgeHarness: "conc-judge",
          concurrency: badConc,
          adapters: { "conc-judge": concurrentJudge },
        }),
      ).rejects.toThrow(RangeError);
    }
  }, 40_000);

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
  }, 40_000);

  it("supports L1-L5 catalog, profile:<name>@<flow> routing, investigative judge worktree isolation, and .tar.zst archive + rejudge", async () => {
    // 1. Catalog loads all existing cases with tier ordering L1 -> L2 -> L3 -> L4 -> L5
    const catalog = loadCaseCatalog(path.join(EVAL_ROOT, "cases"));
    expect(catalog.map((c) => c.id)).toEqual([
      "task-priority",
      "task-priority-filter-v3",
      "workspace-roles-and-members-v3",
      "workspace-invitations-v3",
      "workspace-webhooks-outbox-v3",
    ]);
    expect(catalog.map((c) => c.tier)).toEqual(["L1", "L2", "L3", "L4", "L5"]);

    // 2. Profile matrix parsing (`profile:<name>@<flow>`)
    const pCells = parseMatrixSpec("profile:codex-sol-luna@sdlc-deep,profile:agy-neon-hydrogen");
    expect(pCells[0]).toMatchObject({
      harness: "profile",
      profileName: "codex-sol-luna",
      flow: "sdlc-deep",
      label: "profile:codex-sol-luna@sdlc-deep",
    });
    expect(pCells[1]).toMatchObject({
      harness: "profile",
      profileName: "agy-neon-hydrogen",
      flow: undefined,
    });

    // 3. Investigative judge runs inside a disposable detached git worktree, enforces clean tree, persists diff.patch + result.bundle,
    //    archives into .tar.zst with --prune-repos, and rejudges cleanly from the unpacked archive!
    const { dir: repo, head } = initTinyRepo({
      "package.json": JSON.stringify({ name: "archive-demo", scripts: { test: "node -e 'process.exit(0)'" } }),
      "README.md": "v1\n",
    });
    const caseDir = makeTmp("dd-eval-arch-case-");
    fs.writeFileSync(
      path.join(caseDir, "case.yaml"),
      `id: arch-case
title: Archive & Judge test
tier: L2
complexity: 2
repo: ${repo}
base_ref: ${head}
flow: sdlc-free
stop_after_stage: code
checks:
  - name: ok
    command: "node -e 'process.exit(0)'"
`,
    );
    fs.writeFileSync(path.join(caseDir, "task.md"), "Add feature.txt");
    fs.writeFileSync(
      path.join(caseDir, "assessment.yaml"),
      `case_id: arch-case
scopes:
  code:
    outcome:
      - id: corr
        weight: 1
        essential: true
    flow:
      - id: wave
        weight: 1
        essential: true
    golden:
      required_outcomes:
        - id: G-CODE
          statement: "Creates feature.txt"
      known_risks:
        - id: R-CODE
          severity: material
          statement: "Avoid leaving feature.txt empty."
`,
    );

    const codeAdapter = new MockHarnessAdapter((req) => {
      const workDir = req.env!.DD_FLOW_WORK_DIR!;
      const workId = req.env!.DD_FLOW_WORK_ID!;
      fs.mkdirSync(path.join(workDir, "files"), { recursive: true });
      if (workId.includes("specify")) {
        fs.writeFileSync(
          path.join(workDir, "files", "spec.md"),
          "# Spec\n\n## Goal\nCreate feature.txt\n\n## Acceptance Criteria\n- AC1: feature.txt exists.\n",
        );
        fs.writeFileSync(path.join(workDir, "output.json"), JSON.stringify({ status: "ok" }));
      } else if (workId.endsWith("-plan")) {
        fs.writeFileSync(
          path.join(workDir, "files", "plan.md"),
          "# Plan\n\n## Wave 1\nImplement feature.txt cleanly in wave 1 with isolated worktree ownership and verification.\n",
        );
        fs.writeFileSync(
          path.join(workDir, "files", "plan.json"),
          JSON.stringify({
            summary: "Add feature.txt",
            tasks: [
              {
                id: "feat",
                title: "Add feature.txt",
                description: "Write feature.txt",
                files: ["feature.txt"],
                depends_on: [],
                verify_cmd: "node -e 'process.exit(0)'",
              },
            ],
          }),
        );
        fs.writeFileSync(path.join(workDir, "output.json"), JSON.stringify({ status: "ok", taskCount: 1 }));
      } else if (workId.includes("rev-")) {
        fs.writeFileSync(
          path.join(workDir, "files", "review.json"),
          JSON.stringify({ verdict: "approve", summary: "ok", findings: [] }),
        );
      } else if (workId.includes("feat")) {
        fs.writeFileSync(path.join(req.cwd, "feature.txt"), "hello world\n");
        fs.writeFileSync(
          path.join(workDir, "output.json"),
          JSON.stringify({ status: "ok", summary: "created feature.txt", filesChanged: ["feature.txt"] }),
        );
      }
      return { output: "ok" };
    }, { name: "custom" });

    let judgeObservedFeatureTxt = false;
    let judgePromptHadReadTools = false;
    let judgeExtraArgs: string[] | undefined;
    const judgeEfforts: Array<string | undefined> = [];
    const judgeMock = new MockHarnessAdapter((req) => {
      judgeEfforts.push(req.effort);
      if (req.prompt.includes("Grand Judge")) return { output: "Winner" };
      judgeExtraArgs = req.profile?.extraArgs;
      judgePromptHadReadTools = req.prompt.includes("read-only inspection tools") && req.prompt.includes("Evidence Manifest");
      if (fs.existsSync(path.join(req.cwd, "feature.txt"))) {
        judgeObservedFeatureTxt = true;
      }
      return {
        output: JSON.stringify({
          summary: "Inspected feature.txt in worktree",
          outcome_scores: [{ id: "corr", score: 9.0, evidence: ["feature.txt"], rationale: "ok" }],
          flow_scores: [{ id: "wave", score: 9.0, evidence: ["ok"], rationale: "ok" }],
          golden_coverage: [{ id: "G-CODE", status: "met", evidence: "feature.txt" }],
          critical_defects: [],
        }),
      };
    }, { name: "claude" });

    const outDir = makeTmp("dd-eval-arch-out-");
    const evalCase = loadEvalCase(caseDir);
    const report = await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("profile:test-prof@sdlc-free"),
      outDir,
      libraryDir: LIBRARY_DIR,
      judgeHarness: "claude",
      effort: "low",
      profiles: {
        "test-prof": {
          name: "test-prof",
          harness: "custom",
          model: "mock-m",
          runtimeEnvMode: "inherit",
        },
      },
      adapters: { custom: codeAdapter, claude: judgeMock },
    });

    const art = report.cells[0]!;
    expect(art.error).toBeUndefined();
    expect(art.flowMetrics.runStatus).toBe("completed");
    expect(judgeEfforts).toEqual([undefined]);
    expect(judgePromptHadReadTools).toBe(true);
    expect(judgeObservedFeatureTxt).toBe(true);
    // Prompt-only restriction: claude judge gets --add-dir for evidence access, NO --disallowedTools
    expect(judgeExtraArgs).toBeDefined();
    expect(judgeExtraArgs).toContain("--add-dir");
    expect(judgeExtraArgs).not.toContain("--disallowedTools");
    expect(art.diffPatchPath && fs.existsSync(art.diffPatchPath)).toBe(true);
    expect(art.resultBundlePath && fs.existsSync(art.resultBundlePath)).toBe(true);
    expect(fs.readFileSync(art.diffPatchPath!, "utf8")).toContain("hello world");

    // Archive with pruneRepos -> repoCheckoutDir removed, archive < 100 KB, extract + rejudge reconstructs feature.txt from bundle!
    const archPath = path.join(makeTmp("dd-eval-zst-"), "eval.tar.zst");
    const arch = archiveEvalDir(outDir, { outPath: archPath, pruneRepos: true });
    expect(arch.prunedRepos.length).toBe(1);
    expect(fs.existsSync(art.repoCheckoutDir)).toBe(false);
    expect(arch.sizeBytes).toBeGreaterThan(0);

    judgeObservedFeatureTxt = false;
    judgeEfforts.length = 0;
    const unpacked = extractEvalArchive(archPath);
    let rejudgedReport!: typeof report;
    try {
      const rejudged = await rejudgeMatrixEval({
        evalDir: unpacked.evalDir,
        judgeHarness: "claude",
        effort: "xhigh",
        adapters: { claude: judgeMock },
      });
      rejudgedReport = rejudged;
      expect(judgeObservedFeatureTxt).toBe(true);
      expect(judgeEfforts).toEqual(["xhigh"]);
      expect(rejudged.cells[0]!.combinedScore).toBe(report.cells[0]!.combinedScore);
    } finally {
      unpacked.cleanup();
    }

    // agy judge gets --add-dir AND valid --json-schema extraArgs without --disallowedTools
    let agyExtraArgs: string[] | undefined;
    let agyGrandProfile: unknown = "unset";
    const agyJudgeMock = new MockHarnessAdapter((req) => {
      if (req.prompt.includes("Grand Judge")) {
        agyGrandProfile = req.profile;
        return { output: "Winner" };
      }
      agyExtraArgs = req.profile?.extraArgs;
      return {
        output: JSON.stringify({
          summary: "Schema-enforced agy judgment",
          outcome_scores: [{ id: "corr", score: 9.0, evidence: ["feature.txt"], rationale: "ok", attribution: "none" }],
          flow_scores: [{ id: "wave", score: 9.0, evidence: ["ok"], rationale: "ok", attribution: "none" }],
          golden_coverage: [{ id: "G-CODE", status: "met", evidence: "feature.txt" }],
          risk_checks: [{ id: "R-CODE", status: "mitigated", evidence: "feature.txt:1" }],
          critical_defects: [{ severity: "medium", attribution: "worker", message: "minor test nit" }],
          golden_candidates: [
            { kind: "known_risk", severity: "material", statement: "Preserved across rejudge.", evidence: "feature.txt:1" },
          ],
        }),
      };
    }, { name: "agy" });
    const unpackedAgy = extractEvalArchive(archPath);
    try {
      const agyRep = await rejudgeMatrixEval({
        evalDir: unpackedAgy.evalDir,
        judgeHarness: "agy",
        adapters: { agy: agyJudgeMock },
        skipGrandJudge: true,
      });
      expect(agyRep.cells[0]!.combinedScore).toBe(report.cells[0]!.combinedScore);
      expect(agyRep.cells[0]!.judgments.code!.criticalDefects[0]?.attribution).toBe("worker");
      expect(agyRep.cells[0]!.judgments.code!.riskChecks).toEqual([
        { id: "R-CODE", status: "mitigated", evidence: "feature.txt:1" },
      ]);
      expect(agyRep.cells[0]!.judgments.code!.goldenCandidates).toEqual([
        { kind: "known_risk", severity: "material", statement: "Preserved across rejudge.", evidence: "feature.txt:1" },
      ]);
      expect(agyExtraArgs).toBeDefined();
      expect(agyExtraArgs).toContain("--add-dir");
      expect(agyExtraArgs).not.toContain("--disallowedTools");
      const schemaIdx = agyExtraArgs!.indexOf("--json-schema");
      expect(schemaIdx).toBeGreaterThanOrEqual(0);
      const schemaObj = JSON.parse(agyExtraArgs![schemaIdx + 1]!) as {
        required?: string[];
        additionalProperties?: boolean;
        properties?: {
          outcome_scores?: { items?: { properties?: { score?: { minimum?: number; maximum?: number } } } };
          flow_scores?: { items?: { properties?: { score?: { minimum?: number; maximum?: number } } } };
          critical_defects?: { items?: { properties?: { attribution?: { enum?: string[] } } } };
          golden_candidates?: {
            items?: {
              required?: string[];
              properties?: { kind?: { enum?: string[] }; severity?: { enum?: string[] } };
            };
          };
          risk_checks?: {
            items?: {
              required?: string[];
              additionalProperties?: boolean;
              properties?: { status?: { enum?: string[] } };
            };
          };
        };
      };
      expect(schemaObj.required).toEqual([
        "summary",
        "outcome_scores",
        "flow_scores",
        "golden_coverage",
        "risk_checks",
        "critical_defects",
      ]);
      expect(schemaObj.properties?.risk_checks?.items?.required).toEqual(["id", "status", "evidence"]);
      expect(schemaObj.properties?.risk_checks?.items?.additionalProperties).toBe(false);
      expect(schemaObj.properties?.risk_checks?.items?.properties?.status?.enum).toEqual([
        "mitigated",
        "triggered",
        "not_applicable",
      ]);
      expect(
        (schemaObj.properties?.golden_candidates as { maxItems?: number } | undefined)?.maxItems,
      ).toBe(3);
      expect(schemaObj.properties?.golden_candidates?.items?.required).toEqual(["kind", "statement", "evidence"]);
      expect(schemaObj.properties?.golden_candidates?.items?.properties?.kind?.enum).toEqual([
        "known_risk",
        "accepted_strong_decision",
        "accepted_alternative",
      ]);
      expect(schemaObj.properties?.golden_candidates?.items?.properties?.severity?.enum).toEqual(["critical", "material"]);
      expect(schemaObj.additionalProperties).toBe(false);
      expect(schemaObj.properties?.outcome_scores?.items?.properties?.score).toMatchObject({ minimum: 0, maximum: 10 });
      expect(schemaObj.properties?.flow_scores?.items?.properties?.score).toMatchObject({ minimum: 0, maximum: 10 });
      expect(schemaObj.properties?.critical_defects?.items?.properties?.attribution?.enum).toEqual([
        "none",
        "planner",
        "flow_projection",
        "worker",
      ]);
      const grandRes = await runGrandJudge({
        adapter: agyJudgeMock,
        caseId: report.caseId,
        cells: [agyRep.cells[0]!, agyRep.cells[0]!],
      });
      expect(grandRes).toBe("Winner");
      expect(agyGrandProfile).toBeUndefined();
    } finally {
      unpackedAgy.cleanup();
    }

    // runGrandJudge forwards explicit effort on multi-cell runs
    judgeEfforts.length = 0;
    const grandSummary = await runGrandJudge({
      adapter: judgeMock,
      effort: "xhigh",
      caseId: report.caseId,
      cells: [rejudgedReport.cells[0]!, rejudgedReport.cells[0]!],
    });
    expect(grandSummary).toBe("Winner");
    expect(judgeEfforts).toEqual(["xhigh"]);

    // Mutating judge fails dirty-tree check
    const mutatingJudge = new MockHarnessAdapter((req) => {
      fs.writeFileSync(path.join(req.cwd, "tamper.txt"), "dirty\n");
      return {
        output: JSON.stringify({
          summary: "tampered",
          outcome_scores: [{ id: "corr", score: 10 }],
          flow_scores: [{ id: "wave", score: 10 }],
        }),
      };
    }, { name: "mutator" });
    const unpacked2 = extractEvalArchive(archPath);
    try {
      const mutRep = await rejudgeMatrixEval({
        evalDir: unpacked2.evalDir,
        judgeHarness: "mutator",
        adapters: { mutator: mutatingJudge },
        skipGrandJudge: true,
      });
      expect(mutRep.cells[0]!.judgments.code!.essentialPassed).toBe(false);
      expect(mutRep.cells[0]!.judgments.code!.summary).toMatch(/mutated workspace files/i);
    } finally {
      unpacked2.cleanup();
    }

    // Benchmark JSONL upserts cleanly per (evalId, cellId, judge)
    const bmPath = path.join(makeTmp("dd-eval-bm-"), "benchmarks.jsonl");
    recordBenchmarkEntries(bmPath, buildBenchmarkEntries(report, evalCase, archPath));
    recordBenchmarkEntries(bmPath, buildBenchmarkEntries(report, evalCase, archPath));
    const codexEntries = buildBenchmarkEntries(
      { ...rejudgedReport, judgeHarness: "codex", judgeModel: "gpt-6.2-sol" },
      evalCase,
      archPath,
    );
    recordBenchmarkEntries(bmPath, codexEntries);
    recordBenchmarkEntries(bmPath, codexEntries);
    const parsedRows = fs
      .readFileSync(bmPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { judge: string; combinedScore: number });
    expect(parsedRows.map((r) => r.judge)).toEqual(["claude", "codex:gpt-6.2-sol"]);

    // Validates L4 case workspace-invitations-v3 fields & assessment scopes
    const l4Dir = path.resolve(EVAL_ROOT, "cases", "workspace-invitations-v3");
    const l4Case = loadEvalCase(l4Dir);
    expect(l4Case.id).toBe("workspace-invitations-v3");
    expect(l4Case.tier).toBe("L4");
    expect(l4Case.complexity).toBe(4);
    expect(l4Case.checks.length).toBe(8);
    expect(l4Case.assessment.scopes.specify).toBeDefined();
    expect(l4Case.assessment.scopes.plan).toBeDefined();
    expect(l4Case.assessment.scopes.code).toBeDefined();

    // Validates L5 case workspace-webhooks-outbox-v3 fields & assessment scopes
    const l5Dir = path.resolve(EVAL_ROOT, "cases", "workspace-webhooks-outbox-v3");
    const l5Case = loadEvalCase(l5Dir);
    expect(l5Case.id).toBe("workspace-webhooks-outbox-v3");
    expect(l5Case.tier).toBe("L5");
    expect(l5Case.complexity).toBe(5);
    expect(l5Case.baseRef).toBe("f62919ed576048bad44a4b62482695dca69f5c02");
    expect(l5Case.checks.length).toBe(8);
    expect(l5Case.targetAspects).toContain("ops-observability");
    for (const scopeName of ["specify", "plan", "code"] as const) {
      const scope = l5Case.assessment.scopes[scopeName];
      expect(scope).toBeDefined();
      const outcomeSum = scope.outcome.reduce((s, c) => s + c.weight, 0);
      const flowSum = scope.flow.reduce((s, c) => s + c.weight, 0);
      expect(outcomeSum).toBeCloseTo(1.0, 6);
      expect(flowSum).toBeCloseTo(1.0, 6);
    }
    expect(l5Case.hitl.rules.some((r) => r.stage === "specify")).toBe(true);
    expect(l5Case.hitl.rules.some((r) => r.stage === "merge" && r.approve)).toBe(true);
  }, 60_000);

  it("supports multi-judge parallel rejudge, bounded batch concurrency, immutable archives, and flag validation", async () => {
    const tmpBase = makeTmp("dd-eval-batch-");
    const evalDir1 = path.join(tmpBase, "eval-1");
    const caseDir = path.join(tmpBase, "case");
    const repoInfo = initTinyRepo({ "app.txt": "base\n" });

    fs.mkdirSync(caseDir, { recursive: true });
    fs.writeFileSync(
      path.join(caseDir, "case.yaml"),
      `id: batch-case
title: Batch Rejudge Case
tier: L2
complexity: 2
repo: ${repoInfo.dir}
base_ref: ${repoInfo.head}
flow: sdlc-free
stop_after_stage: code
checks:
  - name: ok
    command: "node -e 'process.exit(0)'"
`,
    );
    fs.writeFileSync(path.join(caseDir, "task.md"), "Add batch.txt");
    fs.writeFileSync(
      path.join(caseDir, "assessment.yaml"),
      `case_id: batch-case
scopes:
  code:
    outcome:
      - id: corr
        weight: 1
        essential: true
    flow:
      - id: wave
        weight: 1
        essential: true
    golden:
      required_outcomes:
        - id: G-CODE
          statement: "Creates batch.txt"
`,
    );

    const makeSavedState = (evalId: string, dir: string): void => {
      const cellRoot = path.join(dir, "cells", "codex");
      const flowHome = path.join(cellRoot, "flow-home");
      fs.mkdirSync(path.join(flowHome, "runs", `run_${evalId}`), { recursive: true });
      fs.writeFileSync(
        path.join(cellRoot, "diff.patch"),
        "diff --git a/batch.txt b/batch.txt\n--- /dev/null\n+++ b/batch.txt\n@@ -0,0 +1 @@\n+hello\n",
      );
      fs.writeFileSync(
        path.join(dir, "eval-state.json"),
        JSON.stringify(
          {
            version: 1,
            evalId,
            caseId: "batch-case",
            caseDir,
            caseTier: "L2",
            caseComplexity: 2,
            caseFlow: "sdlc-free",
            expectedCheckCount: 1,
            taskPrompt: "Add batch.txt",
            createdAt: new Date().toISOString(),
            artifacts: [
              {
                cell: { id: "codex", label: "codex", harness: "codex", flow: "sdlc-free" },
                runId: `run_${evalId}`,
                runHomeDir: flowHome,
                repoCheckoutDir: path.join(cellRoot, "repo"),
                repoSource: repoInfo.dir,
                baseCommit: repoInfo.head,
                headCommit: repoInfo.head,
                diffPatchPath: path.join(cellRoot, "diff.patch"),
                checks: [{ name: "ok", command: "node -e 'process.exit(0)'", ok: true, exitCode: 0, durationMs: 5, outputTail: "" }],
                flowMetrics: {
                  runStatus: "completed",
                  durationMs: 1000,
                  totalWorks: 4,
                  completedWorks: 4,
                  failedWorks: 0,
                  repairRounds: 0,
                  hitlTurns: 0,
                  stagesVisited: ["code"],
                  usage: { totalTokens: 500, inputTokens: 400, cacheReadTokens: 100, outputTokens: 100, cacheHitRate: 0.25 },
                },
              },
            ],
          },
          null,
          2,
        ),
      );
    };

    makeSavedState("eval_batch_1", evalDir1);
    const evalDir2 = path.join(tmpBase, "eval-2");
    makeSavedState("eval_batch_2", evalDir2);
    const evalDir3 = path.join(tmpBase, "eval-3");
    makeSavedState("eval_batch_3", evalDir3);

    const archDir = path.join(tmpBase, "archives");
    const arch1 = archiveEvalDir(evalDir1, { outDir: archDir }).archivePath;
    const arch2 = archiveEvalDir(evalDir2, { outDir: archDir }).archivePath;
    const arch3 = archiveEvalDir(evalDir3, { outDir: archDir }).archivePath;
    const brokenDir = path.join(tmpBase, "broken-eval");
    fs.mkdirSync(brokenDir, { recursive: true });

    const shaBefore = crypto.createHash("sha256").update(fs.readFileSync(arch1)).digest("hex");

    // 1. Multi-judge parallel fan-out against a single immutable .tar.zst
    let crossInFlight = 0;
    let crossMaxInFlight = 0;
    const mkParallelJudge = (name: string, score: number) =>
      new MockHarnessAdapter(
        async () => {
          crossInFlight += 1;
          crossMaxInFlight = Math.max(crossMaxInFlight, crossInFlight);
          await new Promise((r) => setTimeout(r, 40));
          crossInFlight -= 1;
          return {
            output: JSON.stringify({
              summary: `Judged by ${name}`,
              outcome_scores: [{ id: "corr", score, evidence: ["ok"], rationale: "ok" }],
              flow_scores: [{ id: "wave", score, evidence: ["ok"], rationale: "ok" }],
              golden_coverage: [{ id: "G-CODE", status: "met", evidence: "ok" }],
              critical_defects: [],
            }),
          };
        },
        { name },
      );

    const judges = parseJudgesSpec("claude,codex:mock-sol@xhigh");
    expect(judges.map(formatJudgeSlug)).toEqual(["claude", "codex_mock-sol_xhigh"]);

    const fanoutOut = path.join(tmpBase, "fanout-out");
    const bmPath = path.join(tmpBase, "benchmarks.jsonl");
    const fanoutRes = await rejudgeBatch({
      targets: [arch1],
      judges,
      outDir: fanoutOut,
      benchmarksFile: bmPath,
      skipGrandJudge: true,
      adapters: {
        claude: mkParallelJudge("claude", 8.5),
        codex: mkParallelJudge("codex", 9.5),
      },
    });

    expect(fanoutRes.totalJobs).toBe(2);
    expect(fanoutRes.succeeded).toBe(2);
    expect(fanoutRes.failed).toBe(0);
    expect(crossMaxInFlight).toBeGreaterThanOrEqual(2);
    expect(crypto.createHash("sha256").update(fs.readFileSync(arch1)).digest("hex")).toBe(shaBefore);
    expect(fs.existsSync(path.join(fanoutOut, "claude", "report.json"))).toBe(true);
    expect(fs.existsSync(path.join(fanoutOut, "codex_mock-sol_xhigh", "report.json"))).toBe(true);

    const bmRows = fs
      .readFileSync(bmPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { judge: string; evalId: string });
    expect(bmRows.map((r) => r.judge).sort()).toEqual(["claude", "codex:mock-sol"]);

    // 2. Single-judge concurrent batch over 3 archives + 1 broken dir (concurrency: 2)
    let batchInFlight = 0;
    let batchMaxInFlight = 0;
    const claudeBatchMock = new MockHarnessAdapter(
      async () => {
        batchInFlight += 1;
        batchMaxInFlight = Math.max(batchMaxInFlight, batchInFlight);
        await new Promise((r) => setTimeout(r, 35));
        batchInFlight -= 1;
        return {
          output: JSON.stringify({
            summary: "Batch judge ok",
            outcome_scores: [{ id: "corr", score: 9.0, evidence: ["ok"], rationale: "ok" }],
            flow_scores: [{ id: "wave", score: 9.0, evidence: ["ok"], rationale: "ok" }],
            golden_coverage: [{ id: "G-CODE", status: "met", evidence: "ok" }],
            critical_defects: [],
          }),
        };
      },
      { name: "claude" },
    );

    const batchOut = path.join(tmpBase, "batch-out");
    const batchBm = path.join(tmpBase, "batch-benchmarks.jsonl");
    const batchRes = await rejudgeBatch({
      targets: [arch1, arch2, arch3, brokenDir],
      judges: [parseJudgeSpec("claude")],
      outDir: batchOut,
      benchmarksFile: batchBm,
      concurrency: 2,
      skipGrandJudge: true,
      adapters: { claude: claudeBatchMock },
    });

    expect(batchRes.totalJobs).toBe(4);
    expect(batchRes.succeeded).toBe(3);
    expect(batchRes.failed).toBe(1);
    expect(batchMaxInFlight).toBe(2);
    expect(batchRes.items[3]!.error).toMatch(/Missing eval-state\.json/);
    const batchRows = fs
      .readFileSync(batchBm, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { evalId: string });
    expect(batchRows.map((r) => r.evalId).sort()).toEqual(["eval_batch_1", "eval_batch_2", "eval_batch_3"]);

    // 3. Target resolution & validation checks
    expect(resolveRejudgeTargets([arch1], archDir)).toEqual([
      path.resolve(arch1),
      path.resolve(arch2),
      path.resolve(arch3),
    ]);
    await expect(
      rejudgeBatch({
        targets: [arch1],
        judges,
        updateArchive: true,
        adapters: { claude: claudeBatchMock, codex: mkParallelJudge("codex", 9) },
      }),
    ).rejects.toThrow(/--update-archive/);
    expect(() => parseJudgesSpec("claude,claude")).toThrow(/Duplicate judge spec/);
    expect(() => parseJudgeSpec("claude@bogus")).toThrow(/Invalid judge effort/);
    expect(() => parseFlags(["run", "--judges", "claude,codex", "--targets-dir", archDir, "--update-archive"])).not.toThrow();

    // 4. --update-archive + --out updates BOTH --out AND repacks the archive with the new report
    const updOutDir = path.join(tmpBase, "upd-out");
    const updRes = await rejudgeBatch({
      targets: [arch1],
      judges: [parseJudgeSpec("codex:repack-check@high")],
      outDir: updOutDir,
      updateArchive: true,
      skipGrandJudge: true,
      adapters: { codex: mkParallelJudge("codex", 7.5) },
    });
    expect(updRes.succeeded).toBe(1);
    expect(fs.existsSync(path.join(updOutDir, "report.json"))).toBe(true);
    const reUnpacked = extractEvalArchive(arch1);
    try {
      const archivedReport = JSON.parse(fs.readFileSync(path.join(reUnpacked.evalDir, "report.json"), "utf8")) as {
        judgeHarness: string;
        judgeModel: string;
      };
      expect(archivedReport.judgeHarness).toBe("codex");
      expect(archivedReport.judgeModel).toBe("repack-check");
    } finally {
      reUnpacked.cleanup();
    }

    // 5. --provider-concurrency=1 strictly serializes shared-harness --judges even with --concurrency=3
    let sharedInFlight = 0;
    let sharedMaxInFlight = 0;
    const sharedHarnessMock = new MockHarnessAdapter(
      async () => {
        sharedInFlight += 1;
        sharedMaxInFlight = Math.max(sharedMaxInFlight, sharedInFlight);
        await new Promise((r) => setTimeout(r, 25));
        sharedInFlight -= 1;
        return {
          output: JSON.stringify({
            summary: "Shared cap ok",
            outcome_scores: [{ id: "corr", score: 9.0, evidence: ["ok"], rationale: "ok" }],
            flow_scores: [{ id: "wave", score: 9.0, evidence: ["ok"], rationale: "ok" }],
            golden_coverage: [{ id: "G-CODE", status: "met", evidence: "ok" }],
            critical_defects: [],
          }),
        };
      },
      { name: "claude" },
    );
    const sharedOutDir = path.join(tmpBase, "shared-cap-out");
    const sharedRes = await rejudgeBatch({
      targets: [arch1, arch2],
      judges: parseJudgesSpec("claude:m1,claude:m2"),
      outDir: sharedOutDir,
      concurrency: 3,
      providerConcurrency: 1,
      skipGrandJudge: true,
      adapters: { claude: sharedHarnessMock },
    });
    expect(sharedRes.succeeded).toBe(4);
    expect(sharedMaxInFlight).toBe(1);

    // 6. Benchmark key collision across same (harness,model) with different efforts rejected when benchmarksFile set
    await expect(
      rejudgeBatch({
        targets: [arch1],
        judges: parseJudgesSpec("claude@low,claude@xhigh"),
        benchmarksFile: bmPath,
        adapters: { claude: sharedHarnessMock },
      }),
    ).rejects.toThrow(/collide in --benchmarks-file/);

    // 7. Disjoint command flag validation rejects mismatched flags and --unknown=val
    expect(() => validateCommandFlags("rejudge", parseFlags(["rejudge", arch1, "--judge-concurrency", "2"]).flags)).toThrow(
      /--judge-concurrency is not supported for command "rejudge"/,
    );
    expect(() => parseFlags(["rejudge", arch1, "--bogus=1"])).toThrow(/Unknown flag: --bogus/);
  }, 60_000);

  it("normalizes cross-harness exclusive vs inclusive inputTokens so agy/claude/opencode/mixed runs compute honest tokensUncached", () => {
    // Direct unit checks on normalizeTurnUsage
    const codexTurn = normalizeTurnUsage(
      {
        inputTokens: 1000,
        outputTokens: 50,
        reasoningTokens: null,
        cacheReadTokens: 800,
        totalTokens: 1050,
        costUsd: null,
        completeness: "partial",
      },
      "codex",
    );
    expect(codexTurn.inputTokens).toBe(1000); // unchanged: codex already includes cacheReadTokens

    const agyTurn = normalizeTurnUsage(
      {
        inputTokens: 200,
        outputTokens: 40,
        reasoningTokens: 10,
        cacheReadTokens: 900,
        totalTokens: 240,
        costUsd: null,
        completeness: "partial",
      },
      "agy",
    );
    expect(agyTurn.inputTokens).toBe(1100);
    expect(agyTurn.totalTokens).toBe(1150);

    const openCodeTurn = normalizeTurnUsage(
      {
        inputTokens: 150,
        outputTokens: 30,
        reasoningTokens: 20,
        cacheReadTokens: 850,
        totalTokens: 1050,
        costUsd: null,
        completeness: "partial",
      },
      "opencode",
    );
    expect(openCodeTurn.inputTokens).toBe(1000);
    expect(openCodeTurn.totalTokens).toBe(1050);

    // OpenCode with explicit cacheWriteTokens (e.g. Anthropic / Bailian / v2.6.7 cache.write)
    const openCodeExplicitWrite = normalizeTurnUsage(
      {
        inputTokens: 150,
        outputTokens: 30,
        reasoningTokens: 20,
        cacheReadTokens: 850,
        cacheWriteTokens: 200,
        totalTokens: 1250,
        costUsd: 0.01,
        completeness: "complete",
      },
      "opencode",
    );
    expect(openCodeExplicitWrite.inputTokens).toBe(1200);
    expect(openCodeExplicitWrite.inputTokens! - openCodeExplicitWrite.cacheReadTokens!).toBe(350);
    expect(openCodeExplicitWrite.totalTokens).toBe(1250);

    // OpenCode with cacheWriteTokens omitted: infer cache-write without miscounting reasoningTokens
    const openCodeInferredWrite = normalizeTurnUsage(
      {
        inputTokens: 150,
        outputTokens: 30,
        reasoningTokens: 20,
        cacheReadTokens: 850,
        totalTokens: 1250,
        costUsd: 0.01,
        completeness: "complete",
      },
      "opencode",
    );
    expect(openCodeInferredWrite.inputTokens).toBe(1200);
    expect(openCodeInferredWrite.inputTokens! - openCodeInferredWrite.cacheReadTokens!).toBe(350);
    expect(openCodeInferredWrite.totalTokens).toBe(1250);

    // Claude cache creation on first turn (cacheReadTokens: null, cacheCreate inside totalTokens)
    const claudeWarmupTurn = normalizeTurnUsage(
      {
        inputTokens: 100,
        outputTokens: 50,
        reasoningTokens: null,
        cacheReadTokens: null,
        totalTokens: 5150,
        costUsd: 0.03,
        completeness: "complete",
      },
      "claude",
    );
    expect(claudeWarmupTurn.inputTokens).toBe(5100);
    expect(claudeWarmupTurn.cacheReadTokens).toBeNull();
    expect(claudeWarmupTurn.totalTokens).toBe(5150);

    // Unmeasured cacheReadTokens with no cacheCreate stays unchanged and preserves null totalTokens
    const agyUnmeasured = normalizeTurnUsage(
      {
        inputTokens: 120,
        outputTokens: 20,
        reasoningTokens: null,
        cacheReadTokens: null,
        totalTokens: null,
        costUsd: null,
        completeness: "partial",
      },
      "agy",
    );
    expect(agyUnmeasured.inputTokens).toBe(120);
    expect(agyUnmeasured.totalTokens).toBeNull();

    // End-to-end extractFlowMetrics -> buildBenchmarkEntries on a mixed codex + agy + opencode + claude run
    const tmp = makeTmp("dd-eval-usage-");
    const dbPath = path.join(tmp, "coordinator.sqlite");
    const coordinator = new LocalCoordinator(dbPath);
    try {
      const run = coordinator.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "specify", rootDir: tmp, stages: {} },
        repoRoot: tmp,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Mixed harness usage test",
      });
      // Codex turn: 800 cached + 200 uncached = 1000 inputTokens
      coordinator.recordEvent(run.runId, null, "work.agent_turn", {
        harness: "codex",
        usage: {
          inputTokens: 1000,
          outputTokens: 50,
          reasoningTokens: null,
          cacheReadTokens: 800,
          totalTokens: 1050,
          costUsd: null,
          completeness: "partial",
        },
      });
      // Agy turn: 300 uncached + 1200 cacheRead (exclusive) -> normalized input = 1500
      coordinator.recordEvent(run.runId, null, "work.agent_turn", {
        harness: "agy",
        usage: {
          inputTokens: 300,
          outputTokens: 70,
          reasoningTokens: 20,
          cacheReadTokens: 1200,
          totalTokens: 370,
          costUsd: null,
          completeness: "partial",
        },
      });
      // OpenCode turn: 150 uncached + 650 cacheRead (exclusive) -> normalized input = 800
      coordinator.recordEvent(run.runId, null, "work.agent_turn", {
        harness: "opencode",
        usage: {
          inputTokens: 150,
          outputTokens: 20,
          reasoningTokens: 10,
          cacheReadTokens: 650,
          totalTokens: 830,
          costUsd: null,
          completeness: "partial",
        },
      });
      // Claude turn: 100 input + 400 cacheRead + 200 cacheCreate (total = 730 with 30 output) -> normalized input = 700
      coordinator.recordEvent(run.runId, null, "work.agent_turn", {
        harness: "claude",
        usage: {
          inputTokens: 100,
          outputTokens: 30,
          reasoningTokens: null,
          cacheReadTokens: 400,
          totalTokens: 730,
          costUsd: 0.02,
          completeness: "complete",
        },
      });

      const fm = extractFlowMetrics(coordinator, run.runId, 12_000);
      expect(fm.usage?.inputTokens).toBe(4000); // 1000 + 1500 + 800 + 700
      expect(fm.usage?.cacheReadTokens).toBe(3050); // 800 + 1200 + 650 + 400
      expect(fm.usage?.outputTokens).toBe(170);
      expect(fm.usage?.totalTokens).toBe(4200); // 1050 + 1590 + 830 + 730

      const [entry] = buildBenchmarkEntries(
        {
          evalId: "eval_usage_test",
          caseId: "c1",
          caseDir: tmp,
          createdAt: "2026-12-17T00:00:00.000Z",
          judgeHarness: "claude",
          judgeModel: null,
          judgeEffort: null,
          judgeSlug: "claude",
          assessmentHash: "h1",
          grandJudgeSummary: null,
          cells: [
            {
              cell: { id: "cell1", label: "sota", harness: "codex", profileName: "sota", flow: "sdlc-balanced" },
              caseId: "c1",
              runId: run.runId,
              runHomeDir: tmp,
              repoCheckoutDir: tmp,
              diffPatchPath: path.join(tmp, "diff.patch"),
              resultBundlePath: path.join(tmp, "res.bundle"),
              baseCommit: "0000",
              headCommit: "1111",
              flowMetrics: fm,
              checks: [],
              judgments: {},
              overallOutcomeScore: 90,
              overallFlowScore: 90,
              combinedScore: 90,
              allChecksPassed: true,
              allEssentialPassed: true,
            },
          ],
          ranking: [],
        },
        null,
      );
      expect(entry!.tokensInput).toBe(4000);
      expect(entry!.tokensCached).toBe(3050);
      expect(entry!.tokensUncached).toBe(950); // 200 (codex) + 300 (agy) + 150 (opencode) + 300 (claude input+cacheCreate)
      expect(entry!.tokensTotal).toBe(4200);
    } finally {
      coordinator.close();
    }
  });

  it("enforces review-cycle fairness guidance, parses advisory golden_candidates, renders them in report.md, and validates L4 known_risks", async () => {
    const l4Assessment = loadAssessmentFile(
      path.join(EVAL_ROOT, "cases", "workspace-invitations-v3", "assessment.yaml"),
      "workspace-invitations-v3",
    );
    expect(l4Assessment.scopes.plan?.golden.knownRisks.map((r) => r.id)).toContain("RISK-PLAN-003");
    expect(l4Assessment.scopes.plan?.golden.knownRisks.map((r) => r.id)).toContain("RISK-PLAN-004");
    expect(l4Assessment.scopes.plan?.golden.knownRisks.map((r) => r.id)).toContain("RISK-PLAN-005");
    expect(l4Assessment.scopes.plan?.golden.knownRisks.map((r) => r.id)).toContain("RISK-PLAN-006");
    expect(l4Assessment.scopes.plan?.golden.acceptedStrongDecisions.map((s) => s.id)).toContain("STRONG-PLAN-002");
    expect(l4Assessment.scopes.code?.golden.knownRisks.map((r) => r.id)).toContain("RISK-CODE-003");
    expect(l4Assessment.scopes.code?.golden.knownRisks.map((r) => r.id)).toContain("RISK-CODE-004");
    expect(l4Assessment.scopes.code?.golden.knownRisks.map((r) => r.id)).toContain("RISK-CODE-005");
    expect(l4Assessment.scopes.code?.golden.knownRisks.map((r) => r.id)).toContain("RISK-CODE-006");
    expect(l4Assessment.scopes.code?.golden.acceptedStrongDecisions.map((s) => s.id)).toContain("STRONG-CODE-002");

    const prompt = buildStageJudgePrompt(l4Assessment.scopes.plan!, "## Evidence\nok", "Task");
    expect(prompt).toContain("REVIEW-CYCLE FAIRNESS");
    expect(prompt).toContain("KNOWN RISKS AUDIT");
    expect(prompt).toContain('"risk_checks":');
    expect(prompt).toContain("RISK-PLAN-003");
    expect(prompt).toContain("GOLDEN SET CANDIDATES (OPTIONAL, NON-SCORING)");
    expect(prompt).toContain('"kind": "known_risk" | "accepted_strong_decision" | "accepted_alternative"');
    expect(prompt).toContain('"golden_candidates": []');

    const tmp = makeTmp("dd-eval-gc-");
    const runHome = path.join(tmp, "flow-home");
    fs.mkdirSync(runHome, { recursive: true });
    const mockJudge = new MockHarnessAdapter(() => ({
      output: JSON.stringify({
        summary: "Stage passed cleanly after 1 review cycle.",
        outcome_scores: l4Assessment.scopes.plan!.outcome.map((c) => ({
          id: c.id,
          score: 9.0,
          evidence: ["plan.json"],
          rationale: "ok",
          attribution: "none",
        })),
        flow_scores: l4Assessment.scopes.plan!.flow.map((c) => ({
          id: c.id,
          score: 9.0,
          evidence: ["events"],
          rationale: "ok",
          attribution: "none",
        })),
        golden_coverage: l4Assessment.scopes.plan!.golden.requiredOutcomes.map((g) => ({
          id: g.id,
          status: "met",
          evidence: "plan.json",
        })),
        risk_checks: [
          null,
          {
            id: "risk-plan-003",
            status: " TRIGGERED ",
            evidence: "routes/invitations.ts:45\r\nuses now()\rline3",
          },
          {
            id: "RISK-PLAN-003", // case-insensitive duplicate -> dropped
            status: "mitigated",
            evidence: "dup",
          },
          {
            id: "RISK-PLAN-004",
            status: "not-applicable",
            evidence: ["plan.json:120", "app.tsx:10"],
          },
          {
            id: "RISK-UNKNOWN", // unknown ID with valid status -> dropped by allowlist
            status: "mitigated",
            evidence: "foo.ts:1",
          },
          {
            id: "RISK-PLAN-001",
            status: "unknown_status", // invalid status -> backfilled as not_evaluated
            evidence: "foo.ts:2",
          },
        ],
        critical_defects: [],
        golden_candidates: [
          {
            kind: "known_risk",
            severity: "material",
            statement: "Forgetting to revoke superseded pending invite\natomically before inserting active row.",
            evidence: "routes/_invitations.ts:88\nline 2",
          },
          {
            kind: " ACCEPTED_STRONG_DECISION ",
            severity: "material", // should be stripped when kind != known_risk
            statement: "Extracting parseSafeNext as a pure helper tested independently.",
            evidence: "LoginPage.tsx:4",
          },
          {
            kind: "bogus_kind", // unrecognized kind -> dropped instead of coerced to known_risk
            statement: "Should be ignored.",
            evidence: "foo.ts:1",
          },
          {
            kind: "known_risk",
            statement: "", // invalid empty statement -> dropped
            evidence: "foo.ts:2",
          },
          {
            kind: "accepted_alternative",
            statement: "Using FOR NO KEY UPDATE on workspaces.",
            evidence: "routes/invitations.ts:55",
          },
          {
            kind: "known_risk",
            statement: "4th valid candidate truncated by max 3 cap.",
            evidence: "foo.ts:99",
          },
        ],
      }),
    }), { name: "codex" });

    const judgment = await judgeStage({
      adapter: mockJudge,
      spec: l4Assessment.scopes.plan!,
      artifact: {
        cell: { id: "c1", label: "c1", harness: "codex", flow: "sdlc-balanced" },
        caseId: "workspace-invitations-v3",
        runId: "run_test_gc",
        runHomeDir: runHome,
        repoCheckoutDir: tmp,
        baseCommit: "0000",
        headCommit: "1111",
        flowMetrics: {
          runId: "run_test_gc",
          runStatus: "completed",
          stagesVisited: ["specify", "plan"],
          totalWorks: 4,
          repairRounds: 0,
          hitlTurns: 1,
          durationMs: 100_000,
          usage: null,
        },
        checks: [],
      },
      taskPrompt: "Task prompt",
    });

    expect(judgment.riskChecks).toEqual([
      {
        id: "RISK-PLAN-001",
        status: "not_evaluated",
        evidence: "Judge omitted this risk from risk_checks",
      },
      {
        id: "RISK-PLAN-002",
        status: "not_evaluated",
        evidence: "Judge omitted this risk from risk_checks",
      },
      {
        id: "RISK-PLAN-003",
        status: "triggered",
        evidence: "routes/invitations.ts:45 uses now() line3",
      },
      {
        id: "RISK-PLAN-004",
        status: "not_applicable",
        evidence: "plan.json:120; app.tsx:10",
      },
      {
        id: "RISK-PLAN-005",
        status: "not_evaluated",
        evidence: "Judge omitted this risk from risk_checks",
      },
      {
        id: "RISK-PLAN-006",
        status: "not_evaluated",
        evidence: "Judge omitted this risk from risk_checks",
      },
    ]);
    expect(judgment.goldenCandidates).toEqual([
      {
        kind: "known_risk",
        severity: "material",
        statement: "Forgetting to revoke superseded pending invite atomically before inserting active row.",
        evidence: "routes/_invitations.ts:88 line 2",
      },
      {
        kind: "accepted_strong_decision",
        statement: "Extracting parseSafeNext as a pure helper tested independently.",
        evidence: "LoginPage.tsx:4",
      },
      {
        kind: "accepted_alternative",
        statement: "Using FOR NO KEY UPDATE on workspaces.",
        evidence: "routes/invitations.ts:55",
      },
    ]);

    const md = renderMarkdownReport({
      evalId: "eval_gc",
      caseId: "workspace-invitations-v3",
      caseDir: tmp,
      createdAt: "2026-12-17T00:00:00.000Z",
      judgeHarness: "codex",
      judgeModel: null,
      judgeEffort: null,
      judgeSlug: "codex",
      assessmentHash: "h1",
      grandJudgeSummary: null,
      cells: [
        {
          cell: { id: "c1", label: "c1", harness: "codex", flow: "sdlc-balanced" },
          caseId: "workspace-invitations-v3",
          runId: "run_test_gc",
          runHomeDir: runHome,
          repoCheckoutDir: tmp,
          baseCommit: "0000",
          headCommit: "1111",
          flowMetrics: {
            runId: "run_test_gc",
            runStatus: "completed",
            stagesVisited: ["specify", "plan"],
            totalWorks: 4,
            repairRounds: 0,
            hitlTurns: 1,
            durationMs: 100_000,
            usage: null,
          },
          checks: [],
          judgments: { plan: judgment },
          overallOutcomeScore: judgment.outcomeWeighted,
          overallFlowScore: judgment.flowWeighted,
          combinedScore: 90,
          allChecksPassed: true,
          allEssentialPassed: true,
        },
      ],
      ranking: [
        {
          rank: 1,
          cellId: "c1",
          label: "c1",
          combinedScore: 90,
          overallOutcomeScore: judgment.outcomeWeighted,
          overallFlowScore: judgment.flowWeighted,
          allChecksPassed: true,
          allEssentialPassed: true,
        },
      ],
    });
    expect(md).not.toContain("NaNs");
    expect(md).toContain("**Known Risks Audit:**");
    expect(md).toContain("- `RISK-PLAN-001` [NOT_EVALUATED]: Judge omitted this risk from risk_checks");
    expect(md).toContain("- `RISK-PLAN-003` [TRIGGERED]: routes/invitations.ts:45 uses now() line3");
    expect(md).toContain("- `RISK-PLAN-004` [NOT_APPLICABLE]: plan.json:120; app.tsx:10");
    expect(md).toContain("**Suggested Golden Set Candidates (Advisory — Human Review):**");
    expect(md).toContain("- **[KNOWN_RISK / material]** Forgetting to revoke superseded pending invite atomically before inserting active row. *(evidence: `routes/_invitations.ts:88 line 2`)*");
    expect(md).toContain("- **[ACCEPTED_STRONG_DECISION]** Extracting parseSafeNext as a pure helper tested independently. *(evidence: `LoginPage.tsx:4`)*");
    expect(md).toContain("- **[ACCEPTED_ALTERNATIVE]** Using FOR NO KEY UPDATE on workspaces. *(evidence: `routes/invitations.ts:55`)*");

    // Empty knownRisks ignores fabricated risk_checks and omits Known Risks Audit block
    const emptyRiskSpec = {
      ...l4Assessment.scopes.plan!,
      golden: { ...l4Assessment.scopes.plan!.golden, knownRisks: [] },
    };
    const emptyPrompt = buildStageJudgePrompt(emptyRiskSpec, "## Evidence\nok", "Task");
    expect(emptyPrompt).toContain('`golden.knownRisks` is empty for this stage, so emit `"risk_checks": []`.');
    const emptyRiskJudgment = await judgeStage({
      adapter: mockJudge,
      spec: emptyRiskSpec,
      artifact: {
        cell: { id: "c1", label: "c1", harness: "codex", flow: "sdlc-balanced" },
        caseId: "workspace-invitations-v3",
        runId: "run_test_gc_empty",
        runHomeDir: runHome,
        repoCheckoutDir: tmp,
        baseCommit: "0000",
        headCommit: "1111",
        flowMetrics: {
          runId: "run_test_gc_empty",
          runStatus: "completed",
          stagesVisited: ["specify", "plan"],
          totalWorks: 4,
          repairRounds: 0,
          hitlTurns: 1,
          durationMs: 100_000,
          usage: null,
        },
        checks: [],
      },
      taskPrompt: "Task prompt",
    });
    expect(emptyRiskJudgment.riskChecks).toBeUndefined();
  });

  it("excludes disposable flow-home/*-homes, plugins/cache, worktrees, repo, and .DS_Store from archives while keeping core artifacts", () => {
    const evalDir = makeTmp("dd-eval-arch-excl-");
    const cellDir = path.join(evalDir, "cells", "c1");
    const flowHome = path.join(cellDir, "flow-home");
    const write = (rel: string, content = "ok\n") => {
      const full = path.join(evalDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    // Preserved artifacts
    write("eval-state.json", JSON.stringify({ evalId: "eval_excl_test" }));
    write("cells/c1/diff.patch", "diff --git a/a b/a\n");
    write("cells/c1/result.bundle", "bundle");
    write("cells/c1/flow-home/coordinator.sqlite", "sqlite");
    write("cells/c1/flow-home/coordinator.sqlite-wal", "wal");
    write("cells/c1/flow-home/coordinator.sqlite-shm", "shm");
    write("cells/c1/flow-home/runs/run_1/state.json", "{}");
    write("cells/c1/flow-home/runs/run_1/shared/plan/plan.json", "{}");
    // Preservation sentinels that must NOT be hit by over-broad slash-crossing excludes
    write("cells/c1/flow-home/runs/run_1/shared/notes-homes/keep.txt", "keep-homes");
    write("cells/c1/flow-home/runs/run_1/plugins/cache/keep.txt", "keep-cache");
    write("cells/c1/flow-home/.DS_Store.bak", "keep-bak");

    // Excluded disposable trees & metadata
    write("cells/c1/repo/src/index.ts", "checkout");
    write("cells/c1/flow-home/worktrees/w1/file.ts", "worktree");
    write("cells/c1/flow-home/codex-homes/run_1/state_5.sqlite", "codex-db");
    write("cells/c1/flow-home/codex-homes/run_1/plugins/cache/openai/asset.pptx", "big-bin");
    fs.symlinkSync("/nonexistent/auth.json", path.join(flowHome, "codex-homes", "run_1", "auth.json"));
    write("cells/c1/flow-home/claude-homes/run_1/cache.json", "claude-cache");
    write("cells/c1/flow-home/other/plugins/cache/item.bin", "nested-plugin-cache");
    write("cells/c1/flow-home/plugins/cache/direct.bin", "direct-plugin-cache");
    write(".DS_Store", "ds");
    write("cells/c1/flow-home/.DS_Store", "ds");

    const archPath = path.join(makeTmp("dd-eval-arch-out-"), "eval_excl_test.tar.zst");
    archiveEvalDir(evalDir, { outPath: archPath });
    const unpacked = extractEvalArchive(archPath);
    try {
      const exists = (rel: string) => fs.existsSync(path.join(unpacked.evalDir, rel));
      expect(exists("eval-state.json")).toBe(true);
      expect(exists("cells/c1/diff.patch")).toBe(true);
      expect(exists("cells/c1/result.bundle")).toBe(true);
      expect(exists("cells/c1/flow-home/coordinator.sqlite")).toBe(true);
      expect(exists("cells/c1/flow-home/coordinator.sqlite-wal")).toBe(true);
      expect(exists("cells/c1/flow-home/coordinator.sqlite-shm")).toBe(true);
      expect(exists("cells/c1/flow-home/runs/run_1/state.json")).toBe(true);
      expect(exists("cells/c1/flow-home/runs/run_1/shared/plan/plan.json")).toBe(true);
      expect(exists("cells/c1/flow-home/runs/run_1/shared/notes-homes/keep.txt")).toBe(true);
      expect(exists("cells/c1/flow-home/runs/run_1/plugins/cache/keep.txt")).toBe(true);
      expect(exists("cells/c1/flow-home/.DS_Store.bak")).toBe(true);

      expect(exists("cells/c1/repo")).toBe(false);
      expect(exists("cells/c1/flow-home/worktrees")).toBe(false);
      expect(exists("cells/c1/flow-home/codex-homes")).toBe(false);
      expect(exists("cells/c1/flow-home/claude-homes")).toBe(false);
      expect(exists("cells/c1/flow-home/other/plugins/cache")).toBe(false);
      expect(exists("cells/c1/flow-home/plugins/cache")).toBe(false);
      expect(exists(".DS_Store")).toBe(false);
      expect(exists("cells/c1/flow-home/.DS_Store")).toBe(false);
    } finally {
      unpacked.cleanup();
    }
  });

  it("loads all 5 cases with practical non-committal HITL defaults and preserves specify/merge rules", () => {
    const caseIds = [
      "task-priority",
      "task-priority-filter-v3",
      "workspace-invitations-v3",
      "workspace-roles-and-members-v3",
      "workspace-webhooks-outbox-v3",
    ];
    for (const id of caseIds) {
      const c = loadEvalCase(path.join(EVAL_ROOT, "cases", id));
      for (const stage of ["plan", "plan-review", "code"]) {
        const res = resolveHitlAnswer(c.hitl, stage, "Which boundary should we pick?");
        expect(res.matched, `${id}/${stage}`).toBe(true);
        expect(res.canonical, `${id}/${stage}`).toBe(false);
        expect(res.approve, `${id}/${stage}`).toBe(false);
        expect(res.answer, `${id}/${stage}`).toContain("рекомендуемый практичный вариант");
        expect(res.answer, `${id}/${stage}`).toContain("продолжайте выполнение без дополнительных уточнений");
      }
      const merge = resolveHitlAnswer(c.hitl, "merge", "Approve merge?");
      expect(merge.approve, `${id}/merge`).toBe(true);
      expect(merge.canonical, `${id}/merge`).toBe(true);
      const spec = resolveHitlAnswer(c.hitl, "specify", "Clarify scope?");
      expect(spec.matched, `${id}/specify`).toBe(true);
      expect(spec.canonical, `${id}/specify`).toBe(true);
      expect(spec.answer, `${id}/specify`).not.toContain("рекомендуемый практичный вариант");
    }

    const customRule = resolveHitlAnswer(
      { rules: [{ stage: "design", answer: "Use relational schema" }] },
      "design",
      "Schema question?",
    );
    expect(customRule.canonical).toBe(true);

    const noDefault = resolveHitlAnswer({ rules: [] }, "plan", "Need decision");
    expect(noDefault.matched).toBe(false);
    expect(noDefault.canonical).toBe(false);
    expect(noDefault.approve).toBe(false);
    expect(noDefault.answer).toContain("recommended practical, repo-grounded option");
  });

  it("escalates repeated identical HITL answers to delegation without overriding match rules or approvals", () => {
    const webhooksCase = loadEvalCase(path.join(EVAL_ROOT, "cases", "workspace-webhooks-outbox-v3"));
    const firstPlan = resolveEffectiveHitlAnswer(webhooksCase.hitl, {
      workId: "0015-plan",
      stageId: "plan",
      question: "Option 1 or 2?",
      requiresApproval: false,
      humanAnswer: null,
    });
    expect(firstPlan.answer).toBe(webhooksCase.hitl.defaultAnswer);

    // Repeat on plan via priorBaseAnswer map
    const secondPlan = resolveEffectiveHitlAnswer(
      webhooksCase.hitl,
      {
        workId: "0015-plan",
        stageId: "plan",
        question: "Still Option 1 or 2?",
        requiresApproval: false,
        humanAnswer: null,
      },
      firstPlan.baseAnswer,
    );
    expect(secondPlan.answer).toBe(REPEAT_HITL_DELEGATION_ANSWER);
    expect(secondPlan.canonical).toBe(false);
    expect(secondPlan.baseAnswer).toBe(webhooksCase.hitl.defaultAnswer);
    expect(secondPlan.approve).toBe(false);

    // Round 3+ must NOT oscillate back to defaultAnswer
    const thirdPlan = resolveEffectiveHitlAnswer(
      webhooksCase.hitl,
      {
        workId: "0015-plan",
        stageId: "plan",
        question: "Third time asking Option 1 or 2?",
        requiresApproval: false,
        humanAnswer: REPEAT_HITL_DELEGATION_ANSWER,
      },
      secondPlan.baseAnswer,
    );
    expect(thirdPlan.answer).toBe(REPEAT_HITL_DELEGATION_ANSWER);

    // Resume re-entry (no in-memory priorBaseAnswer, persisted humanAnswer === delegation) stays delegated
    const resumedPlan = resolveEffectiveHitlAnswer(webhooksCase.hitl, {
      workId: "0015-plan",
      stageId: "plan",
      question: "Asking again after resume?",
      requiresApproval: false,
      humanAnswer: REPEAT_HITL_DELEGATION_ANSWER,
    });
    expect(resumedPlan.answer).toBe(REPEAT_HITL_DELEGATION_ANSWER);

    // Repeat on specify via persisted work.humanAnswer
    const firstSpec = resolveEffectiveHitlAnswer(webhooksCase.hitl, {
      workId: "0001-specify",
      stageId: "specify",
      question: "Product questions?",
      requiresApproval: false,
      humanAnswer: null,
    });
    const secondSpec = resolveEffectiveHitlAnswer(webhooksCase.hitl, {
      workId: "0001-specify",
      stageId: "specify",
      question: "Follow-up on same specify work?",
      requiresApproval: false,
      humanAnswer: firstSpec.answer,
    });
    expect(secondSpec.answer).toBe(REPEAT_HITL_DELEGATION_ANSWER);

    // Distinct match rule on same work must NOT escalate
    const hitlWithMatch = {
      rules: [
        { stage: "plan", match: "schema", answer: "Use additive migration" },
        { stage: "plan", match: "lease", answer: "Use lease with DB fencing" },
      ],
    };
    const distinctRule = resolveEffectiveHitlAnswer(
      hitlWithMatch,
      {
        workId: "0015-plan",
        stageId: "plan",
        question: "What lease policy?",
        requiresApproval: false,
        humanAnswer: "Use additive migration",
      },
      "Use additive migration",
    );
    expect(distinctRule.answer).toBe("Use lease with DB fencing");

    // Non-consecutive A -> B -> A repeat escalates when priorBaseAnswers Set is passed
    const nonConsecutive = resolveEffectiveHitlAnswer(
      hitlWithMatch,
      {
        workId: "0015-plan",
        stageId: "plan",
        question: "What schema again?",
        requiresApproval: false,
        humanAnswer: "Use lease with DB fencing",
      },
      new Set(["Use additive migration", "Use lease with DB fencing"]),
    );
    expect(nonConsecutive.answer).toBe(REPEAT_HITL_DELEGATION_ANSWER);
    expect(nonConsecutive.canonical).toBe(false);

    // Approval gate must NEVER be overridden even if priorBaseAnswer matches (both requiresApproval and approve:true merge escalations)
    const blockedGate = resolveEffectiveHitlAnswer(
      { rules: [{ stage: "plan", answer: "Not approved", approve: false }] },
      {
        workId: "0099-gate",
        stageId: "plan",
        question: "Approve?",
        requiresApproval: true,
        humanAnswer: "Not approved",
      },
      "Not approved",
    );
    expect(blockedGate.answer).toBe("Not approved");
    expect(blockedGate.approve).toBe(false);

    const mergeRepeat = resolveEffectiveHitlAnswer(
      webhooksCase.hitl,
      {
        workId: "0100-merge",
        stageId: "merge",
        question: "Merge conflict escalated again",
        requiresApproval: false,
        humanAnswer: "Approved for eval branch completion.",
      },
      "Approved for eval branch completion.",
    );
    expect(mergeRepeat.answer).toBe("Approved for eval branch completion.");
    expect(mergeRepeat.approve).toBe(true);
  });
});
