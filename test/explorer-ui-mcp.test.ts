import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { transformSync } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildBenchmarkEntries } from "../src/archive.js";
import { computeModelGroup } from "../src/explorer/analytics-db.js";
import {
  buildExplorerIndex,
  createEvalExplorerService,
  ensureUnpackedArchive,
  makeCellKey,
  maybeRefreshExistingProjection,
  queryAnalyticsOverview,
  readCellStageBreakdown,
  readContainedTextFile,
  readProjectionCatalog,
  startEvalUiServer,
  syncAnalyticsProjection,
} from "../src/explorer/index.js";
import { inspectEvalStatus } from "../src/job.js";
import { loadEvalProfiles } from "../src/profiles.js";
import { extractFlowMetrics } from "../src/scoring.js";
import { runDdEvalSetup } from "../src/setup.js";
import { planInstall, readApp } from "@deksden/dd-mcp-apps";
import type { LocalCoordinator } from "@deksden-com/dd-flow-cli";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function createSyntheticCoordinatorDb(dbPath: string, opts?: { legacyStageCol?: boolean }): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    const stageCol = opts?.legacyStageCol ? "current_stage" : "current_stage_id";
    db.exec(`
      CREATE TABLE runs (
        run_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        ${stageCol} TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE works (
        run_id TEXT NOT NULL,
        work_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        slug TEXT NOT NULL,
        stage_id TEXT NOT NULL,
        stage_seq INTEGER NOT NULL,
        parent_work_id TEXT,
        status TEXT NOT NULL,
        outcome TEXT,
        repair_round INTEGER NOT NULL DEFAULT 0,
        harness TEXT,
        model TEXT,
        effort TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        work_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    db.prepare("INSERT INTO runs (run_id, status, " + stageCol + ", created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
      "run_1",
      "running",
      "plan",
      "2026-12-25T10:00:00.000Z",
      "2026-12-25T10:05:00.000Z",
    );

    const insertWork = db.prepare(`
      INSERT INTO works (
        run_id, work_id, seq, slug, stage_id, stage_seq, parent_work_id, status, outcome,
        repair_round, harness, model, effort, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // plan visit #1: two parallel works overlapping [10:00:00 .. 10:00:20] -> wall duration 20s (not 40s!)
    insertWork.run("run_1", "w1", 1, "plan-a", "plan", 1, null, "done", "ok", 0, "agy", "gemini-helium-xhigh", "xhigh", null, "2026-12-25T10:00:00.000Z", "2026-12-25T10:00:20.000Z");
    insertWork.run("run_1", "w2", 2, "plan-b", "plan", 1, "w1", "done", "ok", 1, "agy", "gemini-helium-xhigh", "xhigh", null, "2026-12-25T10:00:05.000Z", "2026-12-25T10:00:20.000Z");
    // plan visit #2: 10s -> total plan wall duration = 30s, visits = 2
    insertWork.run("run_1", "w3", 3, "plan-revisit", "plan", 3, null, "done", "ok", 0, "opencode", "deepseek-v4.1-flash-free", "high", null, "2026-12-25T10:01:00.000Z", "2026-12-25T10:01:10.000Z");
    insertWork.run("run_1", "w4", 4, "code-main", "code", 4, null, "running", null, 0, "claude", "claude-sonnet", null, null, "2026-12-25T10:02:00.000Z", "2026-12-25T10:02:15.000Z");

    const insertEv = db.prepare("INSERT INTO events (run_id, work_id, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)");
    // agy reports exclusive inputTokens -> normalized input = 1000 + 4000 = 5000
    insertEv.run(
      "run_1",
      "w1",
      "work.agent_turn",
      JSON.stringify({
        harness: "agy",
        usage: { inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 500, totalTokens: 5500, costUsd: 0.01, completeness: "complete" },
      }),
      "2026-12-25T10:00:10.000Z",
    );
    // opencode explicit cacheWriteTokens -> normalized input = 200 + 800 + 300 = 1300
    insertEv.run(
      "run_1",
      "w3",
      "work.agent_turn",
      JSON.stringify({
        harness: "opencode",
        usage: { inputTokens: 200, cacheReadTokens: 800, cacheWriteTokens: 300, outputTokens: 100, totalTokens: 1400, costUsd: 0, completeness: "complete" },
      }),
      "2026-12-25T10:01:05.000Z",
    );
  } finally {
    db.close();
  }
}

function buildFixtureWorkspace(): {
  resultsDir: string;
  casesDir: string;
  cacheDir: string;
  slotsFile: string;
  keyA: string;
  keyB: string;
  keyUnjudged: string;
} {
  const root = makeTmpDir("dd-eval-explorer-fixture-");
  const resultsDir = path.join(root, "results");
  const casesDir = path.join(root, "cases");
  const cacheDir = path.join(root, "cache");
  const slotsFile = path.join(root, "host-slots.json");
  fs.mkdirSync(path.join(resultsDir, "archives"), { recursive: true });

  // Case metadata: assessment.yaml + risk-catalog
  const caseDir = path.join(casesDir, "demo-case");
  fs.mkdirSync(path.join(caseDir, "risk-catalog", "auth"), { recursive: true });
  fs.writeFileSync(
    path.join(caseDir, "assessment.yaml"),
    `case_id: demo-case
assessment_version: v2
scopes:
  plan:
    outcome:
      - id: correctness
        weight: 2
        essential: true
        description: Plan correctness
    flow:
      - id: scoping
        weight: 1
        essential: false
        description: Plan scoping
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(caseDir, "risk-catalog", "index.md"),
    `---
case_id: demo-case
catalog_version: v2
domains:
  - id: auth
    dir: auth
    title: Auth & Access
---
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(caseDir, "risk-catalog", "auth", "AUTH-01.md"),
    `---
id: AUTH-01
domain: auth
severity: critical
stages: [plan, code]
title: Missing tenant guard
---
Checks tenant ownership enforcement.
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(caseDir, "risk-catalog", "auth", "AUTH-02.md"),
    `---
id: AUTH-02
domain: auth
severity: material
stages: [code]
title: Weak role check
---
Checks role hierarchy.
`,
    "utf8",
  );

  // Build archived eval A (tar.gz so test doesn't require zstd)
  const stageA = makeTmpDir("dd-eval-arch-a-");
  const cellADir = path.join(stageA, "cells", "cell_a");
  fs.mkdirSync(path.join(cellADir, "flow-home", "runs", "run_a", "shared", "specify"), { recursive: true });
  fs.writeFileSync(path.join(cellADir, "flow-home", "runs", "run_a", "shared", "specify", "spec.md"), "# Spec A\nDetails A\n", "utf8");
  fs.writeFileSync(path.join(cellADir, "diff.patch"), "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n", "utf8");
  createSyntheticCoordinatorDb(path.join(cellADir, "flow-home", "coordinator.sqlite"));
  fs.writeFileSync(
    path.join(stageA, "eval-state.json"),
    JSON.stringify({
      evalId: "eval_a",
      caseId: "demo-case",
      artifacts: [
        {
          cell: { id: "cell_a", label: "profile:model-a@sdlc-free", harness: "agy", model: "model-a", flow: "sdlc-free" },
          checks: [{ name: "unit", command: "pnpm test", ok: true, exitCode: 0, durationMs: 1200, outputTail: "all passed" }],
          flowMetrics: { runId: "run_a", runStatus: "completed", stagesVisited: ["plan"], totalWorks: 4, repairRounds: 1, hitlTurns: 0, durationMs: 60000, usage: null },
        },
      ],
    }),
    "utf8",
  );
  const archiveA = path.join(resultsDir, "archives", "eval_a.tar.gz");
  execFileSync("tar", ["-czf", archiveA, "-C", stageA, "."]);

  // Build local unjudged eval C
  const evalCDir = path.join(resultsDir, "run-c");
  fs.mkdirSync(evalCDir, { recursive: true });
  fs.writeFileSync(
    path.join(evalCDir, "eval-state.json"),
    JSON.stringify({
      evalId: "eval_c",
      caseId: "demo-case",
      artifacts: [
        {
          cell: { id: "cell_c", label: "profile:model-c@sdlc-free", harness: "opencode", model: "model-c", flow: "sdlc-free" },
          checks: [],
          flowMetrics: { runId: "run_c", runStatus: "completed", stagesVisited: ["plan"], totalWorks: 2, repairRounds: 0, hitlTurns: 0, durationMs: 30000, usage: null },
        },
      ],
    }),
    "utf8",
  );

  // Standalone audit files (A has downgraded AUTH-01 critical -> material, B mitigated)
  const auditDir = path.join(resultsDir, "audit-v2-demo");
  fs.mkdirSync(path.join(auditDir, "cells", "cell_a"), { recursive: true });
  fs.mkdirSync(path.join(auditDir, "cells", "cell_b"), { recursive: true });
  const baseAudit = {
    version: 1,
    caseId: "demo-case",
    runId: "r",
    catalogVersion: "v2",
    catalogHash: "abc123456789ffff",
    auditorHarness: "codex",
    auditorModel: "gpt-6.2-sol",
    auditorEffort: "high",
    createdAt: "2026-12-25T10:00:00.000Z",
    durationMs: 1000,
  };
  fs.writeFileSync(
    path.join(auditDir, "cells", "cell_a", "risk-audit.json"),
    JSON.stringify({
      ...baseAudit,
      evalId: "eval_a",
      cellId: "cell_a",
      domains: [
        {
          domain: "auth",
          title: "Auth & Access",
          durationMs: 500,
          findings: [
            {
              id: "AUTH-01",
              domain: "auth",
              severity: "critical",
              effectiveSeverity: "material",
              status: "triggered",
              stagesAffected: ["plan"],
              evidence: "Plan omitted guard, fixed later in HEAD",
              summary: "Downgraded finding",
            },
            {
              id: "AUTH-02",
              domain: "auth",
              severity: "material",
              status: "mitigated",
              stagesAffected: [],
              evidence: "Role check present",
              summary: "OK",
            },
          ],
        },
      ],
      summary: { total: 2, triggered: 1, mitigated: 1, notApplicable: 0, notEvaluated: 0, criticalTriggered: 0, materialTriggered: 1, strongTriggered: 0 },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(auditDir, "cells", "cell_b", "risk-audit.json"),
    JSON.stringify({
      ...baseAudit,
      evalId: "eval_b",
      cellId: "cell_b",
      domains: [
        {
          domain: "auth",
          title: "Auth & Access",
          durationMs: 500,
          findings: [
            {
              id: "AUTH-01",
              domain: "auth",
              severity: "critical",
              status: "mitigated",
              stagesAffected: [],
              evidence: "Tenant check enforced in both plan and code",
              summary: "OK",
            },
            {
              id: "AUTH-02",
              domain: "auth",
              severity: "material",
              status: "mitigated",
              stagesAffected: [],
              evidence: "Role check present",
              summary: "OK",
            },
          ],
        },
      ],
      summary: { total: 2, triggered: 0, mitigated: 2, notApplicable: 0, notEvaluated: 0, criticalTriggered: 0, materialTriggered: 0, strongTriggered: 0 },
    }),
    "utf8",
  );

  // Standalone rejudge report for cell_a with auditDispute on AUTH-01
  const rejudgeDir = path.join(resultsDir, "rejudge-demo", "claude");
  fs.mkdirSync(rejudgeDir, { recursive: true });
  fs.writeFileSync(
    path.join(rejudgeDir, "report.json"),
    JSON.stringify({
      evalId: "eval_a",
      caseId: "demo-case",
      createdAt: "2026-12-25T10:10:00.000Z",
      judgeHarness: "claude",
      judgeModel: null,
      judgingScheme: "risk-audit:v2",
      cells: [
        {
          cell: { id: "cell_a", label: "profile:model-a@sdlc-free", harness: "agy", model: "model-a", flow: "sdlc-free" },
          judgments: {
            plan: {
              stage: "plan",
              outcomeScores: [{ id: "correctness", score: 8, weight: 2, essential: true, passedEssential: true, evidence: ["src/a.ts:10"], rationale: "Good plan" }],
              flowScores: [{ id: "scoping", score: 7, weight: 1, essential: false, passedEssential: true, evidence: [], rationale: "Tight scope" }],
              outcomeWeighted: 80,
              flowWeighted: 70,
              essentialPassed: true,
              goldenCoverage: [],
              auditDisputes: [{ id: "AUTH-01", reason: "Fixed before commit", evidence: "HEAD check" }],
              criticalDefects: [],
              summary: "Solid",
            },
          },
          checks: [],
          flowMetrics: { runId: "run_a", runStatus: "completed", stagesVisited: ["plan"], totalWorks: 4, repairRounds: 1, hitlTurns: 0, durationMs: 60000, usage: null },
        },
      ],
      ranking: [],
      grandJudgeSummary: null,
    }),
    "utf8",
  );

  // benchmarks.jsonl (plus one intentionally invalid line to test resilience)
  const benchRows = [
    {
      evalId: "eval_a",
      createdAt: "2026-12-25T10:10:00.000Z",
      caseId: "demo-case",
      tier: "L3",
      complexity: 3,
      cellId: "cell_a",
      label: "profile:model-a@sdlc-free",
      harness: "agy",
      model: "model-a",
      profileName: "model-a",
      flow: "sdlc-free",
      flowVersion: "1.0",
      judge: "claude",
      judgingScheme: "risk-audit:v2",
      riskCatalogVersion: "v2",
      riskCatalogHash: "abc123456789",
      combinedScore: 80,
      outcomeScore: 80,
      flowScore: 80,
      allChecksPassed: true,
      allEssentialPassed: true,
      totalWorks: 4,
      repairRounds: 1,
      hitlTurns: 0,
      durationSec: 60,
      tokensTotal: 10000,
      tokensInput: 8000,
      tokensCached: 6000,
      tokensUncached: 2000,
      tokensOutput: 2000,
      archivePath: archiveA,
    },
    {
      evalId: "eval_a",
      createdAt: "2026-12-25T10:12:00.000Z",
      caseId: "demo-case",
      tier: "L3",
      complexity: 3,
      cellId: "cell_a",
      label: "profile:model-a@sdlc-free",
      harness: "agy",
      model: "model-a",
      profileName: "model-a",
      flow: "sdlc-free",
      flowVersion: "1.0",
      judge: "codex:gpt-6.2-sol",
      judgeEffort: "xhigh",
      judgingScheme: "risk-audit:v2",
      riskCatalogVersion: "v2",
      riskCatalogHash: "abc123456789",
      combinedScore: 90,
      outcomeScore: 90,
      flowScore: 90,
      allChecksPassed: true,
      allEssentialPassed: true,
      totalWorks: 4,
      repairRounds: 1,
      hitlTurns: 0,
      durationSec: 60,
      tokensTotal: 10000,
      tokensInput: 8000,
      tokensCached: 6000,
      tokensUncached: 2000,
      tokensOutput: 2000,
      archivePath: archiveA,
    },
    {
      evalId: "eval_b",
      createdAt: "2026-12-25T10:15:00.000Z",
      caseId: "demo-case",
      tier: "L3",
      complexity: 3,
      cellId: "cell_b",
      label: "profile:model-b@sdlc-balanced",
      harness: "codex",
      model: "model-b",
      profileName: "model-b",
      flow: "sdlc-balanced",
      flowVersion: "2.4",
      judge: "claude",
      judgingScheme: "risk-audit:v2",
      riskCatalogVersion: "v2",
      riskCatalogHash: "abc123456789",
      combinedScore: 88,
      outcomeScore: 86,
      flowScore: 91,
      allChecksPassed: true,
      allEssentialPassed: true,
      totalWorks: 6,
      repairRounds: 0,
      hitlTurns: 1,
      durationSec: 90,
      tokensTotal: 12000,
      tokensInput: 10000,
      tokensCached: 8000,
      tokensUncached: 2000,
      tokensOutput: 2000,
      archivePath: null,
    },
  ];
  fs.writeFileSync(
    path.join(resultsDir, "benchmarks.jsonl"),
    [...benchRows.map((r) => JSON.stringify(r)), "{bad json line"].join("\n") + "\n",
    "utf8",
  );
  fs.writeFileSync(slotsFile, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), slots: [] }), "utf8");

  return {
    resultsDir,
    casesDir,
    cacheDir,
    slotsFile,
    keyA: makeCellKey("eval_a", "cell_a", "risk-audit:v2"),
    keyB: makeCellKey("eval_b", "cell_b", "risk-audit:v2"),
    keyUnjudged: makeCellKey("eval_c", "cell_c", "unjudged"),
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("dd-eval live SQLite status fix", () => {
  it("reads current_stage_id and legacy current_stage safely", () => {
    for (const legacy of [false, true]) {
      const evalDir = makeTmpDir("dd-eval-status-");
      const cellHome = path.join(evalDir, "cells", "cell_1", "flow-home");
      createSyntheticCoordinatorDb(path.join(cellHome, "coordinator.sqlite"), { legacyStageCol: legacy });
      const status = inspectEvalStatus(evalDir);
      expect(status.cells).toHaveLength(1);
      expect(status.cells[0]!.stage).toBe("plan");
      expect(status.cells[0]!.worksDone).toBe(3);
      expect(status.cells[0]!.worksRunning).toBe(1);
    }
  });
});

describe("dd-eval Explorer engine, archive cache, SQLite stages", () => {
  it("aggregates parallel works without double-counting wall time and normalizes exclusive harness tokens", () => {
    const tmp = makeTmpDir("dd-eval-sqlite-");
    const dbPath = path.join(tmp, "coordinator.sqlite");
    createSyntheticCoordinatorDb(dbPath);
    const res = readCellStageBreakdown(dbPath);
    expect(res.runId).toBe("run_1");
    const plan = res.stages.find((s) => s.stageId === "plan")!;
    expect(plan.visits).toBe(2);
    expect(plan.workCount).toBe(3);
    expect(plan.repairRounds).toBe(1);
    // visit #1 = 20s, visit #2 = 10s => 30s
    expect(plan.durationMs).toBe(30_000);
    // w1 normalized input: 5000 (cached 4000), w3 normalized input: 1300 (cached 800)
    expect(plan.tokensInput).toBe(6300);
    expect(plan.tokensCached).toBe(4800);
    expect(plan.tokensUncached).toBe(1500);
    expect(plan.cacheHitPct).toBe(76.2);
  });

  it("enforces path containment, symlink rejection, extension whitelist, and binary rejection", () => {
    const root = makeTmpDir("dd-eval-contain-");
    const outside = makeTmpDir("dd-eval-outside-");
    fs.writeFileSync(path.join(root, "ok.md"), "hello", "utf8");
    fs.writeFileSync(path.join(root, "bin.txt"), Buffer.from([1, 2, 0, 3]));
    fs.writeFileSync(path.join(root, "secret.sqlite"), "nope", "utf8");
    fs.writeFileSync(path.join(outside, "leak.md"), "secret", "utf8");
    fs.symlinkSync(path.join(outside, "leak.md"), path.join(root, "sym.md"));

    expect(readContainedTextFile(root, "ok.md").content).toBe("hello");
    expect(() => readContainedTextFile(root, "../outside/leak.md")).toThrow(/escapes|disallowed/);
    expect(() => readContainedTextFile(root, "/etc/passwd")).toThrow(/relative/);
    expect(() => readContainedTextFile(root, "sym.md")).toThrow(/symlink/i);
    expect(() => readContainedTextFile(root, "secret.sqlite")).toThrow(/extension/i);
    expect(() => readContainedTextFile(root, "bin.txt")).toThrow(/binary/i);
  });

  it("indexes benchmarks, tolerates corrupt lines, includes unjudged evals, and compares stages/criteria/risks", async () => {
    const fx = buildFixtureWorkspace();
    const idx = buildExplorerIndex({ resultsDir: fx.resultsDir, cacheDir: fx.cacheDir });
    expect(idx.response.totalCells).toBe(3);
    expect(idx.response.warnings.some((w) => w.includes("benchmarks.jsonl line 4"))).toBe(true);

    const aSummary = idx.byKey.get(fx.keyA)!.summary;
    expect(aSummary.judgeCount).toBe(2);
    expect(aSummary.meanCombined).toBe(85);
    expect(aSummary.judgeSpread).toBe(10);
    expect(aSummary.cacheHitPct).toBe(75);
    expect(aSummary.riskSummary?.materialTriggered).toBe(1);
    expect(idx.byKey.has(fx.keyUnjudged)).toBe(true);

    const explorer = createEvalExplorerService({
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: fx.slotsFile,
    });
    const comp = await explorer.compareCells([fx.keyA, fx.keyB]);
    expect(comp.sameCase).toBe(true);
    expect(comp.alignedStages).toContain("plan");
    expect(comp.alignedCriteria).toHaveLength(2);
    const crit = comp.alignedCriteria.find((c) => c.id === "correctness")!;
    expect(crit.scoresByCell[fx.keyA]?.byJudge.claude?.rationale).toBe("Good plan");

    const auth01 = comp.alignedRisks.find((r) => r.id === "AUTH-01")!;
    expect(auth01.hasDiff).toBe(true);
    expect(auth01.byCell[fx.keyA]?.effectiveSeverity).toBe("material");
    expect(auth01.byCell[fx.keyA]?.disputes).toHaveLength(1);
    const auth02 = comp.alignedRisks.find((r) => r.id === "AUTH-02")!;
    expect(auth02.hasDiff).toBe(false);

    const art = await explorer.readCellArtifact(fx.keyA, "diff.patch");
    expect(art.content).toContain("diff --git");
    await expect(explorer.readCellArtifact(fx.keyA, "../../etc/passwd")).rejects.toThrow(/escapes|disallowed/);

    // Archive LRU reuse check
    const unpacked1 = await ensureUnpackedArchive(path.join(fx.resultsDir, "archives", "eval_a.tar.gz"), fx.cacheDir);
    const unpacked2 = await ensureUnpackedArchive(path.join(fx.resultsDir, "archives", "eval_a.tar.gz"), fx.cacheDir);
    expect(unpacked1).toBe(unpacked2);
  });

  it("syncs SQLite analytical projection incrementally, rebuilds on schema mismatch, filters by riskId, and aggregates overview", () => {
    const fx = buildFixtureWorkspace();
    const dbPath = path.join(fx.cacheDir, "analytics.sqlite");

    const first = syncAnalyticsProjection({ resultsDir: fx.resultsDir, dbPath });
    expect(first.rebuilt).toBe(true);
    expect(first.unpackedArchives).toBe(1);
    expect(first.stats.totalCells).toBe(3);
    expect(first.stats.totalStages).toBeGreaterThanOrEqual(2);
    expect(first.stats.totalRisks).toBe(4);
    expect(first.stats.totalCriteria).toBe(2);

    // Warm sync must reuse every file with zero archive unpacks
    const second = syncAnalyticsProjection({ resultsDir: fx.resultsDir, dbPath });
    expect(second.rebuilt).toBe(false);
    expect(second.updatedFiles).toBe(0);
    expect(second.unpackedArchives).toBe(0);
    expect(second.reusedFiles).toBe(first.updatedFiles);

    // Filter catalog by triggered risk ID directly via SQLite
    const filtered = readProjectionCatalog(dbPath, { riskId: "AUTH-01", riskStatus: "triggered" });
    expect(filtered.response.totalCells).toBe(1);
    expect(filtered.response.cells[0]!.cellId).toBe("cell_a");
    expect(filtered.response.facets.riskIds).toContain("AUTH-01");
    expect(filtered.response.facets.harnesses).toEqual(["agy", "codex", "opencode"]);

    // Overview SQL aggregations
    const analytics = queryAnalyticsOverview(dbPath, { tier: "L3" });
    expect(analytics.leaderboard).toHaveLength(2);
    expect(analytics.stageProfile.some((s) => s.stageId === "plan")).toBe(true);
    const auth01 = analytics.riskHeatmap.find((r) => r.riskId === "AUTH-01")!;
    expect(auth01.triggeredCount).toBe(1);
    expect(auth01.auditedCount).toBe(2);
    expect(auth01.triggerRatePct).toBe(50);

    // Schema user_version mismatch triggers atomic rebuild
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA user_version = 999;");
    rawDb.close();
    const rebuilt = syncAnalyticsProjection({ resultsDir: fx.resultsDir, dbPath });
    expect(rebuilt.rebuilt).toBe(true);
    expect(rebuilt.schemaVersion).toBe(4);
  });

  it("rejects symlink entries in tar archives and prevents cross-scheme audit leakage onto direct cells", async () => {
    const symSrc = makeTmpDir("dd-eval-sym-tar-");
    fs.writeFileSync(path.join(symSrc, "ok.txt"), "ok", "utf8");
    fs.symlinkSync("/etc/passwd", path.join(symSrc, "evil"));
    const badTar = path.join(makeTmpDir("dd-eval-bad-arch-"), "bad.tar.gz");
    execFileSync("tar", ["-czf", badTar, "-C", symSrc, "ok.txt", "evil"]);
    await expect(ensureUnpackedArchive(badTar, makeTmpDir("dd-eval-sym-cache-"))).rejects.toThrow(/non-file\/non-dir/i);

    // Cross-scheme: direct cell must NOT receive risk-audit:v2 for same (evalId, cellId)
    const fx = buildFixtureWorkspace();
    const benchPath = path.join(fx.resultsDir, "benchmarks.jsonl");
    const directRow = {
      evalId: "eval_a",
      createdAt: "2026-12-25T10:05:00.000Z",
      caseId: "demo-case",
      tier: "L3",
      complexity: 3,
      cellId: "cell_a",
      label: "profile:model-a@sdlc-free",
      harness: "agy",
      model: "model-a",
      profileName: "model-a",
      flow: "sdlc-free",
      flowVersion: "1.0",
      judge: "claude",
      judgingScheme: "direct",
      combinedScore: 79,
      outcomeScore: 79,
      flowScore: 79,
      allChecksPassed: true,
      allEssentialPassed: true,
      totalWorks: 4,
      repairRounds: 1,
      hitlTurns: 0,
      durationSec: 60,
      tokensTotal: 10000,
      tokensInput: 8000,
      tokensCached: 6000,
      tokensUncached: 2000,
      tokensOutput: 2000,
      archivePath: null,
    };
    fs.appendFileSync(benchPath, `${JSON.stringify(directRow)}\n`, "utf8");
    const dbPath = path.join(fx.cacheDir, "analytics.sqlite");
    syncAnalyticsProjection({ resultsDir: fx.resultsDir, dbPath });
    const cat = readProjectionCatalog(dbPath);
    const directKey = makeCellKey("eval_a", "cell_a", "direct");
    expect(cat.byKey.get(directKey)!.summary.hasRiskAudit).toBe(false);
    expect(cat.byKey.get(directKey)!.summary.riskSummary).toBeNull();
    // Deduplicated heatmap must count physical (eval_a, cell_a) once
    const ana = queryAnalyticsOverview(dbPath, { tier: "L3" });
    expect(ana.riskHeatmap.find((r) => r.riskId === "AUTH-01")!.auditedCount).toBe(2);

    // maybeRefreshExistingProjection must refuse to overwrite another resultsDir's DB via DD_EVAL_ANALYTICS_DB
    const otherDir = makeTmpDir("dd-eval-other-res-");
    const prevEnv = process.env.DD_EVAL_ANALYTICS_DB;
    process.env.DD_EVAL_ANALYTICS_DB = dbPath;
    try {
      maybeRefreshExistingProjection(otherDir);
    } finally {
      if (prevEnv === undefined) delete process.env.DD_EVAL_ANALYTICS_DB;
      else process.env.DD_EVAL_ANALYTICS_DB = prevEnv;
    }
    expect(readProjectionCatalog(dbPath).response.totalCells).toBe(4);
  });

  it("discovers standalone audits inside results/archives/audit-*", () => {
    const fx = buildFixtureWorkspace();
    const archAuditDir = path.join(fx.resultsDir, "archives", "audit-eval_c", "cells", "cell_c");
    fs.mkdirSync(archAuditDir, { recursive: true });
    fs.writeFileSync(
      path.join(archAuditDir, "risk-audit.json"),
      JSON.stringify({
        version: 1,
        evalId: "eval_c",
        caseId: "demo-case",
        cellId: "cell_c",
        runId: "run_c",
        catalogVersion: "v2",
        catalogHash: "abc123456789ffff",
        auditorHarness: "codex",
        auditorModel: "gpt-6.2-sol",
        auditorEffort: "high",
        createdAt: "2026-12-25T10:20:00.000Z",
        durationMs: 100,
        domains: [{ domain: "auth", title: "Auth", durationMs: 100, findings: [{ id: "AUTH-01", domain: "auth", severity: "critical", status: "triggered", stagesAffected: ["code"], evidence: "e", summary: "s" }] }],
        summary: { total: 1, triggered: 1, mitigated: 0, notApplicable: 0, notEvaluated: 0, criticalTriggered: 1, materialTriggered: 0, strongTriggered: 0 },
      }),
      "utf8",
    );
    const dbPath = path.join(fx.cacheDir, "analytics.sqlite");
    syncAnalyticsProjection({ resultsDir: fx.resultsDir, dbPath });
    const cat = readProjectionCatalog(dbPath);
    expect(cat.byKey.get(fx.keyUnjudged)!.summary.hasRiskAudit).toBe(true);
    expect(cat.byKey.get(fx.keyUnjudged)!.summary.riskSummary?.criticalTriggered).toBe(1);
  });
});

describe("dd-eval ui HTTP server & HTML hygiene", () => {
  it("keeps built single-file HTML bundles clean, small, and free of dangerous sinks or external URLs", () => {
    const browserHtml = fs.readFileSync(path.join(repoRoot, "dist", "ui", "dd-eval-browser.html"), "utf8");
    const mcpHtml = fs.readFileSync(path.join(repoRoot, "dist", "mcp", "ui", "dd-eval-app.html"), "utf8");
    for (const [name, html] of [
      ["browser", browserHtml],
      ["mcp", mcpHtml],
    ] as const) {
      expect(Buffer.byteLength(html, "utf8"), name).toBeLessThan(2 * 1024 * 1024);
      expect(html, name).not.toMatch(/\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(/);
    }
    const strippedBrowserSvg = browserHtml.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "");
    expect(strippedBrowserSvg, "browser").not.toMatch(/https?:\/\//);
    expect(mcpHtml, "mcp").not.toMatch(/<(script|link|img)[^>]+(src|href)=["']https?:\/\//i);
    expect(mcpHtml, "mcp").not.toMatch(/url\(\s*["']?https?:\/\//i);
    expect(mcpHtml, "mcp").not.toMatch(/\bfetch\s*\(|\bnew\s+WebSocket\s*\(/);
    expect(mcpHtml).not.toContain("localStorage");
    expect(mcpHtml).not.toContain("sessionStorage");
    expect(mcpHtml).not.toContain("XMLHttpRequest");
  });

  it("serves read-only API endpoints with strict CSP and rejects mutations/traversal", async () => {
    const fx = buildFixtureWorkspace();
    const handle = await startEvalUiServer({
      port: 0,
      open: false,
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: fx.slotsFile,
    });
    try {
      expect(handle.host).toBe("127.0.0.1");
      const home = await fetch(`${handle.url}/`);
      expect(home.status).toBe(200);
      expect(home.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(home.headers.get("x-content-type-options")).toBe("nosniff");

      const catRes = await fetch(`${handle.url}/api/catalog`);
      expect(catRes.status).toBe(200);
      const cat = (await catRes.json()) as { totalCells: number };
      expect(cat.totalCells).toBe(3);

      const riskCatRes = await fetch(`${handle.url}/api/catalog?riskId=AUTH-01&riskStatus=triggered`);
      expect(riskCatRes.status).toBe(200);
      const riskCat = (await riskCatRes.json()) as { totalCells: number; cells: Array<{ cellId: string }> };
      expect(riskCat.totalCells).toBe(1);
      expect(riskCat.cells[0]!.cellId).toBe("cell_a");

      const analyticsRes = await fetch(`${handle.url}/api/analytics?tier=L3`);
      expect(analyticsRes.status).toBe(200);
      const analyticsBody = (await analyticsRes.json()) as { leaderboard: unknown[]; riskHeatmap: unknown[] };
      expect(analyticsBody.leaderboard).toHaveLength(2);
      expect(analyticsBody.riskHeatmap.length).toBeGreaterThanOrEqual(2);

      const cmpUrl = new URL(`${handle.url}/api/compare`);
      cmpUrl.searchParams.append("id", fx.keyA);
      cmpUrl.searchParams.append("id", fx.keyB);
      const cmpRes = await fetch(cmpUrl);
      expect(cmpRes.status).toBe(200);

      const badMethod = await fetch(`${handle.url}/api/catalog`, { method: "POST" });
      expect(badMethod.status).toBe(405);

      const badPath = await fetch(`${handle.url}/api/artifact?id=${encodeURIComponent(fx.keyA)}&path=../../etc/passwd`);
      expect(badPath.status).toBe(403);

      const unknownCompare = await fetch(`${handle.url}/api/compare?id=does_not_exist`);
      expect(unknownCompare.status).toBe(404);

      const tooManyUrl = new URL(`${handle.url}/api/compare`);
      for (let i = 0; i < 7; i++) tooManyUrl.searchParams.append("id", `k${i}`);
      expect((await fetch(tooManyUrl)).status).toBe(400);

      // DNS rebinding Host header guard (use node http to set forbidden Host header)
      const httpMod = await import("node:http");
      const rebindStatus = await new Promise<number>((resolve, reject) => {
        const req = httpMod.request(
          { hostname: "127.0.0.1", port: handle.port, path: "/api/catalog", headers: { Host: "evil.example:9999" } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(rebindStatus).toBe(403);
    } finally {
      await handle.close();
    }
  });
});

describe("dd-eval setup & stdio MCP server", () => {
  it("rejects symlinked setup parents before any writes", () => {
    for (const force of [false, true]) {
      for (const relative of [".gemini", ".gemini/config/plugins/dd-eval", ".gemini/config/plugins/dd-eval/assets"]) {
        const userHome = makeTmpDir("dd-eval-home-");
        const outside = makeTmpDir("dd-eval-outside-");
        const link = path.join(userHome, relative);
        fs.mkdirSync(path.dirname(link), { recursive: true });
        fs.symlinkSync(outside, link);
        fs.writeFileSync(path.join(outside, "logo.svg"), "untouched");
        expect(() => runDdEvalSetup({ userHome, force })).toThrow(/Unsafe setup parent/);
        expect(fs.readdirSync(outside)).toEqual(["logo.svg"]);
        expect(fs.readFileSync(path.join(outside, "logo.svg"), "utf8")).toBe("untouched");
        if (relative.endsWith("assets")) expect(fs.readdirSync(path.dirname(link))).toEqual(["assets"]);
      }
    }
  });

  it("preserves Flow-managed setup and permits unchanged legacy setup", async () => {
    const userHome = fs.realpathSync(makeTmpDir("dd-eval-home-"));
    const root = fs.realpathSync(repoRoot);
    const app = readApp(root, "dd-eval");
    const dataArgs = ["--results-dir", path.join(userHome, "results"), "--cases-dir", path.join(userHome, "cases")];
    const pluginDir = path.join(userHome, ".gemini/config/plugins/dd-eval");
    const runAgy = async () => JSON.stringify(fs.existsSync(path.join(pluginDir, "plugin.json")) ? [{ name: "dd-eval", enabled: true, path: pluginDir }] : []);
    const target = { host: "antigravity" as const, root, app, dataArgs, extras: [] };
    expect((await (await planInstall([target], { home: userHome, runAgy })).apply())[0]?.status).toBe("ok");
    const files = ["plugin.json", "mcp_config.json", "assets/logo.svg"].map((name) => path.join(pluginDir, name));
    const record = path.join(userHome, ".config/dd-mcp-apps/antigravity/dd-eval.json");
    const before = [...files, record].map((file) => fs.readFileSync(file));
    expect(runDdEvalSetup({ userHome, resultsDir: "/different", casesDir: "/different" }).ok).toBe(true);
    expect(() => runDdEvalSetup({ userHome, force: true, resultsDir: "/different", casesDir: "/different" })).toThrow(/dd-flow plugins install dd-eval --host antigravity/);
    expect([...files, record].map((file) => fs.readFileSync(file))).toEqual(before);
    expect((await (await planInstall([target], { home: userHome, runAgy })).apply())[0]?.status).toBe("unchanged");
    fs.unlinkSync(files[2]!);
    expect(() => runDdEvalSetup({ userHome })).toThrow(/dd-flow plugins install/);
    expect(fs.existsSync(files[2]!)).toBe(false);
  });

  it("rejects invalid browser builds in direct ChatGPT setup", () => {
    const root = makeTmpDir("dd-eval-build-");
    const home = makeTmpDir("dd-eval-home-");
    fs.cpSync(path.join(repoRoot, "dist"), path.join(root, "dist"), { recursive: true });
    fs.cpSync(path.join(repoRoot, "plugin"), path.join(root, "plugin"), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, "package.json"), path.join(root, "package.json"));
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"));
    const browser = path.join(root, "dist/ui/dd-eval-browser.html");
    const outside = path.join(home, "outside.html");
    fs.writeFileSync(outside, "outside");
    fs.mkdirSync(path.join(home, "sub"));
    fs.writeFileSync(path.join(home, "target.html"), "outside");
    fs.writeFileSync(path.join(root, "dist/ui/target.html"), "inside");
    fs.symlinkSync(path.join(home, "sub"), path.join(root, "dist/ui/pivot"));
    for (const invalid of ["missing", "directory", "outside", "nested outside", "oversized"]) {
      fs.rmSync(browser, { recursive: true, force: true });
      if (invalid === "directory") fs.mkdirSync(browser);
      if (invalid === "outside") fs.symlinkSync(outside, browser);
      if (invalid === "nested outside") fs.symlinkSync("pivot/../target.html", browser);
      if (invalid === "oversized") fs.writeFileSync(browser, Buffer.alloc(2 * 1024 * 1024 + 1));
      for (const args of [[], ["--dry-run"]]) {
        const result = spawnSync(process.execPath, [path.join(root, "dist/cli.js"), "setup", "--host", "chatgpt", ...args], {
          cwd: root, env: { HOME: home, CODEX_HOME: path.join(home, ".codex"), TMPDIR: home, PATH: process.env.PATH }, encoding: "utf8",
        });
        expect(result.status, invalid).not.toBe(0);
        expect(result.stderr, invalid).toContain("Missing or invalid dd-eval browser UI");
        expect(fs.existsSync(path.join(home, ".config/dd-mcp-apps"))).toBe(false);
      }
    }
  });

  it("supports dryRun and writes plugin manifest & mcp_config without secrets", () => {
    const userHome = makeTmpDir("dd-eval-home-");
    const dry = runDdEvalSetup({ userHome, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(fs.existsSync(dry.manifestPath)).toBe(false);

    const real = runDdEvalSetup({ userHome });
    expect(fs.existsSync(real.manifestPath)).toBe(true);
    expect(fs.existsSync(real.mcpConfigPath)).toBe(true);
    expect(fs.existsSync(real.logoPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(real.manifestPath, "utf8")) as { name: string };
    expect(manifest.name).toBe("dd-eval");
    const mcpCfg = JSON.parse(fs.readFileSync(real.mcpConfigPath, "utf8")) as { mcpServers: { console: { args: string[] } } };
    expect(mcpCfg.mcpServers.console.args).toContain("mcp-server");
    expect(real.antigravityPluginLink).toBe("customization://dd-eval");

    // Verify force=false preserves existing manifest while force=true overwrites
    fs.writeFileSync(real.manifestPath, "{\"custom\":true}\n", "utf8");
    runDdEvalSetup({ userHome, force: false });
    expect(fs.readFileSync(real.manifestPath, "utf8")).toContain("custom");
    runDdEvalSetup({ userHome, force: true });
    expect(fs.readFileSync(real.manifestPath, "utf8")).toContain("\"name\": \"dd-eval\"");
  });

  it("speaks clean JSON-RPC over stdio and lazily manages dd-eval ui browser", async () => {
    const fx = buildFixtureWorkspace();
    const cliEntry = path.join(repoRoot, "dist", "cli.js");
    const child = spawn(
      process.execPath,
      [cliEntry, "mcp-server", "--results-dir", fx.resultsDir, "--cases-dir", fx.casesDir, "--cache-dir", fx.cacheDir],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    let buf = "";
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const parsed = JSON.parse(line) as { id?: number } & Record<string, unknown>;
          if (typeof parsed.id === "number") {
            pending.get(parsed.id)?.(parsed);
            pending.delete(parsed.id);
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    const send = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 8000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    try {
      const init = await send(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      expect(init.result).toBeTruthy();
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

      const toolsResp = (await send(2, "tools/list")) as { result: { tools: Array<{ name: string; inputSchema: unknown; annotations?: unknown; _meta?: Record<string, unknown> }> } };
      // Baseline captured from fe6e43d before changing registration.
      const baseline = toolsResp.result.tools.map(({ name, inputSchema, annotations, _meta }) => ({
        name, inputSchema, annotations, ui: _meta?.ui,
        "ui/resourceUri": _meta?.["ui/resourceUri"], "openai/outputTemplate": _meta?.["openai/outputTemplate"],
      }));
      expect(createHash("sha256").update(JSON.stringify(baseline)).digest("hex")).toBe("f174c613b52c01d368e16bf336a6bd2faf3775b1ee482bd266685546bd55b094");
      const names = toolsResp.result.tools.map((t) => t.name);
      expect(names).toContain("dd_eval_console");
      expect(names).toContain("dd_eval_ui_open_browser");

      const consoleTool = toolsResp.result.tools.find((t) => t.name === "dd_eval_console")!;
      const agyUi = consoleTool._meta?.["com.google.antigravity/ui"] as { entrypoints?: Array<{ type: string }> } | undefined;
      expect(agyUi?.entrypoints?.map((e) => e.type)).toEqual(["aux_pane", "global"]);
      for (const appOnlyName of [
        "dd_eval_ui_poll",
        "dd_eval_ui_compare",
        "dd_eval_ui_cell_detail",
        "dd_eval_ui_read_artifact",
        "dd_eval_ui_live_detail",
        "dd_eval_ui_read_live_artifact",
        "dd_eval_ui_open_browser",
      ]) {
        const t = toolsResp.result.tools.find((tool) => tool.name === appOnlyName);
        expect(t, appOnlyName).toBeTruthy();
        expect((t!._meta?.ui as { visibility?: string[] } | undefined)?.visibility, appOnlyName).toEqual(["app"]);
      }

      const resRead = (await send(3, "resources/read", { uri: "ui://dd-eval/console.html" })) as {
        result: { contents: Array<{ mimeType: string; text: string }> };
      };
      expect(resRead.result.contents[0]!.mimeType).toBe("text/html;profile=mcp-app");
      expect(resRead.result.contents[0]!.text).toContain("<!doctype html>");

      const conCall = (await send(4, "tools/call", { name: "dd_eval_console", arguments: {} })) as {
        result: { structuredContent: { catalog: { totalCells: number } } };
      };
      expect(conCall.result.structuredContent.catalog.totalCells).toBe(3);

      const cmpCall = (await send(5, "tools/call", {
        name: "dd_eval_compare_summary",
        arguments: { cellKeys: [fx.keyA, fx.keyB] },
      })) as { result: { structuredContent: { comparison: { totalDiffRisks: number } } } };
      expect(cmpCall.result.structuredContent.comparison.totalDiffRisks).toBe(1);

      const openCall = (await send(6, "tools/call", {
        name: "dd_eval_ui_open_browser",
        arguments: { cellKeys: [fx.keyA], tab: "analytics" },
      })) as { result: { structuredContent: { url: string; baseUrl: string } } };
      expect(openCall.result.structuredContent.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(openCall.result.structuredContent.url).toContain("tab=analytics");
      const liveCheck = await fetch(openCall.result.structuredContent.baseUrl);
      expect(liveCheck.status).toBe(200);

      const analyticsCall = (await send(7, "tools/call", {
        name: "dd_eval_analytics",
        arguments: { tier: "L3" },
      })) as { result: { structuredContent: { leaderboard: unknown[]; dbStats: { totalCells: number } } } };
      expect(analyticsCall.result.structuredContent.leaderboard).toHaveLength(2);
      expect(analyticsCall.result.structuredContent.dbStats.totalCells).toBe(3);

      // Filter by harness, flow@version, model, search + verify matchedCells
      const listByHarness = (await send(8, "tools/call", {
        name: "dd_eval_list_results",
        arguments: { harness: "codex" },
      })) as { result: { structuredContent: { catalog: { matchedCells: number; totalCells: number; cells: Array<{ cellId: string }>; facets: { harnesses: string[] } } } } };
      expect(listByHarness.result.structuredContent.catalog.cells.map((c) => c.cellId)).toEqual(["cell_b"]);
      expect(listByHarness.result.structuredContent.catalog.matchedCells).toBe(1);
      expect(listByHarness.result.structuredContent.catalog.totalCells).toBe(3);
      expect(listByHarness.result.structuredContent.catalog.facets.harnesses).toEqual(["agy", "codex", "opencode"]);

      const pollBySearch = (await send(9, "tools/call", {
        name: "dd_eval_ui_poll",
        arguments: { flow: "sdlc-free", model: "model-a", search: "sdlc-free@1.0" },
      })) as { result: { structuredContent: { catalog: { matchedCells: number; cells: Array<{ cellId: string }> } } } };
      expect(pollBySearch.result.structuredContent.catalog.cells.map((c) => c.cellId)).toEqual(["cell_a"]);
      expect(pollBySearch.result.structuredContent.catalog.matchedCells).toBe(1);

      // Single-eval detail inspector + error path
      const detailCall = (await send(10, "tools/call", {
        name: "dd_eval_ui_cell_detail",
        arguments: { cellKey: fx.keyA },
      })) as {
        result: {
          structuredContent: {
            detail: {
              summary: { cellId: string; harness: string };
              stages: Array<{ stageId: string; works: unknown[] }>;
              risks: Array<{ id: string; status: string }>;
              totalRisks: number;
              stageSummaries: unknown[];
              checks: Array<{ name: string; ok: boolean }>;
              artifacts: Array<{ relPath: string }>;
            };
          };
        };
      };
      expect(detailCall.result.structuredContent.detail.summary.cellId).toBe("cell_a");
      expect(detailCall.result.structuredContent.detail.summary.harness).toBe("agy");
      expect(detailCall.result.structuredContent.detail.stages.some((s) => s.stageId === "plan" && s.works.length > 0)).toBe(true);
      expect(detailCall.result.structuredContent.detail.risks[0]!.id).toBe("AUTH-01");
      expect(detailCall.result.structuredContent.detail.risks[0]!.status).toBe("triggered");
      expect(detailCall.result.structuredContent.detail.totalRisks).toBeGreaterThanOrEqual(2);
      expect(detailCall.result.structuredContent.detail.stageSummaries.length).toBeGreaterThanOrEqual(1);
      expect(detailCall.result.structuredContent.detail.checks).toHaveLength(1);
      expect(detailCall.result.structuredContent.detail.artifacts.some((a) => a.relPath === "diff.patch")).toBe(true);

      const badDetail = (await send(13, "tools/call", {
        name: "dd_eval_ui_cell_detail",
        arguments: { cellKey: "nonexistent::cell::direct" },
      })) as { result: { isError?: boolean } };
      expect(badDetail.result.isError).toBe(true);

      // Safe artifact preview + traversal + extension rejection
      const artCall = (await send(11, "tools/call", {
        name: "dd_eval_ui_read_artifact",
        arguments: { cellKey: fx.keyA, relPath: "diff.patch" },
      })) as { result: { isError?: boolean; structuredContent: { content: string } } };
      expect(artCall.result.isError).toBeFalsy();
      expect(artCall.result.structuredContent.content).toContain("diff --git");

      const badArtCall = (await send(12, "tools/call", {
        name: "dd_eval_ui_read_artifact",
        arguments: { cellKey: fx.keyA, relPath: "../../etc/passwd" },
      })) as { result: { isError?: boolean } };
      expect(badArtCall.result.isError).toBe(true);

      const badExtCall = (await send(14, "tools/call", {
        name: "dd_eval_ui_read_artifact",
        arguments: { cellKey: fx.keyA, relPath: "flow-home/coordinator.sqlite" },
      })) as { result: { isError?: boolean } };
      expect(badExtCall.result.isError).toBe(true);
    } finally {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(() => {
          child.kill("SIGTERM");
          resolve();
        }, 2000);
      });
    }
  }, 20_000);

  it("loadEvalProfiles overlays modelRevision, rejects invalid values, and clears stale overrides", () => {
    const homeDir = makeTmpDir("dd-eval-prof-home-");
    const projectDir = makeTmpDir("dd-eval-prof-proj-");
    const extraDir = makeTmpDir("dd-eval-prof-extra-");

    fs.writeFileSync(
      path.join(homeDir, "profiles.json"),
      JSON.stringify({
        ds: { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", effort: "high", modelRevision: " 1017 " },
        stale: { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", modelRevision: "1017" },
      }),
      "utf8",
    );
    fs.mkdirSync(path.join(projectDir, ".dd-flow"), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, ".dd-flow", "profiles.json"),
      JSON.stringify({
        ds: { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", effort: "high", modelRevision: "1214" },
        stale: { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" },
      }),
      "utf8",
    );

    const loaded = loadEvalProfiles(homeDir, projectDir);
    expect(loaded.ds?.modelRevision).toBe("1214");
    expect(loaded.ds?.effort).toBe("high");
    expect(loaded.stale?.modelRevision).toBeUndefined();

    // Invalid empty / non-string modelRevision throws clearly
    const badEmpty = path.join(extraDir, "bad-empty.json");
    fs.writeFileSync(badEmpty, JSON.stringify({ x: { harness: "opencode", modelRevision: "   " } }), "utf8");
    expect(() => loadEvalProfiles(homeDir, projectDir, [badEmpty])).toThrow(/modelRevision.*x/);

    const badNum = path.join(extraDir, "bad-num.json");
    fs.writeFileSync(badNum, JSON.stringify({ x: { harness: "opencode", modelRevision: 1214 } }), "utf8");
    expect(() => loadEvalProfiles(homeDir, projectDir, [badNum])).toThrow(/modelRevision.*x/);

    const badNull = path.join(extraDir, "bad-null.json");
    fs.writeFileSync(badNull, JSON.stringify({ x: { harness: "opencode", modelRevision: null } }), "utf8");
    expect(() => loadEvalProfiles(homeDir, projectDir, [badNull])).toThrow(/modelRevision.*x/);

    // 3rd-tier extra file overrides project file
    const overrideFile = path.join(extraDir, "override.json");
    fs.writeFileSync(overrideFile, JSON.stringify({ ds: { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", modelRevision: "1220" } }), "utf8");
    expect(loadEvalProfiles(homeDir, projectDir, [overrideFile]).ds?.modelRevision).toBe("1220");

    // Real bundled profiles file parses cleanly with DeepSeek modelRevision
    const bundled = loadEvalProfiles(makeTmpDir("dd-eval-empty-home-"), undefined, [path.join(repoRoot, "profiles", "hybrid-benchmarks.json")]);
    expect(bundled["opencode-deepseek-v41-flash-high"]?.modelRevision).toBe("1214");
    expect(bundled["opencode-deepseek-v41-flash"]?.modelRevision).toBe("1214");
  });

  it("readCellStageBreakdown joins sessions via works.session_id and work.agent_turn events", () => {
    const dbPath = path.join(makeTmpDir("dd-eval-ses-db-"), "coordinator.sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE runs (
          run_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          current_stage_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          run_id TEXT,
          harness TEXT,
          model TEXT,
          effort TEXT
        );
        CREATE TABLE works (
          run_id TEXT NOT NULL,
          work_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          slug TEXT NOT NULL,
          stage_id TEXT NOT NULL,
          stage_seq INTEGER NOT NULL,
          parent_work_id TEXT,
          status TEXT NOT NULL,
          outcome TEXT,
          repair_round INTEGER NOT NULL DEFAULT 0,
          harness TEXT,
          model TEXT,
          session_id TEXT,
          error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE events (
          run_id TEXT NOT NULL,
          work_id TEXT,
          type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      db.prepare("INSERT INTO runs VALUES (?, ?, ?, ?, ?)").run(
        "run_ses",
        "completed",
        "code",
        "2026-12-25T10:00:00.000Z",
        "2026-12-25T10:05:00.000Z",
      );
      db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)").run(
        "ses_prime",
        "run_ses",
        "agy",
        "gemini-4-hydrogen-low",
        "low",
      );
      db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)").run(
        "ses_main",
        "run_ses",
        "agy",
        "gemini-helium-xhigh",
        "xhigh",
      );
      db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)").run(
        "ses_opencode",
        "run_ses",
        "opencode",
        "opencode/deepseek-v4.1-flash-free",
        "high",
      );
      // w1 has works.session_id = ses_main and works.harness/model NULL, plus prime turn on ses_prime and an orphaned last turn
      db.prepare("INSERT INTO works VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        "run_ses", "w1", 1, "code-a", "code", 1, null, "done", "ok", 0,
        null, null, "ses_main", null, "2026-12-25T10:00:00.000Z", "2026-12-25T10:01:00.000Z",
      );
      // w2 has works.session_id = NULL, works.harness = 'codex' (to verify turnSession harness wins over workRow.harness) + orphaned last turn
      db.prepare("INSERT INTO works VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        "run_ses", "w2", 2, "plan-a", "plan", 0, null, "done", "ok", 0,
        "codex", null, null, null, "2026-12-25T10:00:00.000Z", "2026-12-25T10:00:30.000Z",
      );
      db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?)").run(
        "run_ses", "w1", "work.agent_turn",
        JSON.stringify({ sessionId: "ses_prime", usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, costUsd: null, completeness: "complete" } }),
        "2026-12-25T10:00:10.000Z",
      );
      db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?)").run(
        "run_ses", "w1", "work.agent_turn",
        JSON.stringify({ sessionId: "ses_main", usage: { inputTokens: 200, outputTokens: 50, totalTokens: 250, costUsd: null, completeness: "complete" } }),
        "2026-12-25T10:00:40.000Z",
      );
      db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?)").run(
        "run_ses", "w2", "work.agent_turn",
        JSON.stringify({ sessionId: "ses_opencode", usage: { inputTokens: 500, cacheReadTokens: 200, outputTokens: 100, totalTokens: 800, costUsd: 0, completeness: "complete" } }),
        "2026-12-25T10:00:15.000Z",
      );
      // Orphaned trailing turn ID should NOT block fallback to ses_opencode
      db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?)").run(
        "run_ses", "w2", "work.agent_turn",
        JSON.stringify({ sessionId: "ses_missing", usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, completeness: "complete" } }),
        "2026-12-25T10:00:25.000Z",
      );
    } finally {
      db.close();
    }

    const res = readCellStageBreakdown(dbPath);
    const plan = res.stages.find((s) => s.stageId === "plan")!;
    expect(plan.harnesses).toEqual(["codex", "opencode"]);
    expect(plan.models).toEqual(["opencode/deepseek-v4.1-flash-free"]);
    expect(plan.works[0]?.model).toBe("opencode/deepseek-v4.1-flash-free");
    expect(plan.works[0]?.effort).toBe("high");
    // opencode turn must be normalized via ses_opencode (input 500 + cacheRead 200 = 700, uncached 500), NOT skipped by works.harness='codex'
    expect(plan.works[0]?.tokensInput).toBe(700);
    expect(plan.works[0]?.tokensUncached).toBe(500);

    const code = res.stages.find((s) => s.stageId === "code")!;
    expect(code.harnesses).toEqual(["agy"]);
    expect(code.models).toEqual(["gemini-4-hydrogen-low", "gemini-helium-xhigh"]);
    expect(code.works[0]?.model).toBe("gemini-helium-xhigh");
    expect(code.works[0]?.effort).toBe("xhigh");
  });

  it("indexes effort/modelRevision (with eval-state fallback) and exposes them in MCP search & cell detail", async () => {
    const root = makeTmpDir("dd-eval-rev-mcp-");
    const resultsDir = path.join(root, "results");
    const casesDir = path.join(root, "cases");
    const cacheDir = path.join(root, "cache");
    const dbPath = path.join(cacheDir, "analytics.sqlite");
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.mkdirSync(casesDir, { recursive: true });

    const evalDir = path.join(resultsDir, "eval_rev_run");
    const dbFile = path.join(evalDir, "cells", "cell_ds", "flow-home", "coordinator.sqlite");
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const cdb = new DatabaseSync(dbFile);
    try {
      cdb.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, status TEXT, current_stage_id TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, run_id TEXT, harness TEXT, model TEXT);
        CREATE TABLE works (run_id TEXT, work_id TEXT, seq INTEGER, slug TEXT, stage_id TEXT, stage_seq INTEGER, parent_work_id TEXT, status TEXT, outcome TEXT, repair_round INTEGER, harness TEXT, model TEXT, session_id TEXT, error TEXT, created_at TEXT, updated_at TEXT);
      `);
      cdb.prepare("INSERT INTO runs VALUES ('r1', 'completed', 'plan', '2026-12-25T10:00:00Z', '2026-12-25T10:01:00Z')").run();
      cdb.prepare("INSERT INTO sessions VALUES ('ses1', 'r1', 'opencode', 'opencode/deepseek-v4.1-flash-free')").run();
      cdb.prepare("INSERT INTO works VALUES ('r1', 'w1', 1, 'plan-main', 'plan', 1, NULL, 'done', 'ok', 0, NULL, NULL, 'ses1', NULL, '2026-12-25T10:00:00Z', '2026-12-25T10:01:00Z')").run();
    } finally {
      cdb.close();
    }

    fs.writeFileSync(
      path.join(evalDir, "eval-state.json"),
      JSON.stringify({
        evalId: "eval_rev",
        caseId: "demo-case",
        createdAt: "2026-12-25T10:00:00.000Z",
        artifacts: [
          {
            cell: {
              id: "cell_ds",
              label: "profile:opencode-deepseek-v41-flash-high@sdlc-free",
              harness: "opencode",
              model: "opencode/deepseek-v4.1-flash-free",
              effort: "high",
              modelRevision: "1214",
              profileName: "opencode-deepseek-v41-flash-high",
              flow: "sdlc-free",
            },
            checks: [],
            flowMetrics: { runId: "r1", runStatus: "completed", stagesVisited: ["plan"], totalWorks: 1, repairRounds: 0, hitlTurns: 0, durationMs: 60000, usage: null },
          },
          {
            cell: {
              id: "cell_ds_unjudged",
              label: "profile:opencode-deepseek-v41-flash-high@sdlc-balanced",
              harness: "opencode",
              model: "opencode/deepseek-v4.1-flash-free",
              effort: " high ",
              modelRevision: " 1214 ",
              profileName: "opencode-deepseek-v41-flash-high",
              flow: "sdlc-balanced",
            },
            checks: [],
            flowMetrics: { runId: "r2", runStatus: "failed", stagesVisited: ["plan"], totalWorks: 1, repairRounds: 0, hitlTurns: 0, durationMs: 10000, usage: null },
          },
        ],
      }),
      "utf8",
    );

    // benchmarks.jsonl intentionally omits both effort and modelRevision to verify eval-state.json fallback
    fs.writeFileSync(
      path.join(resultsDir, "benchmarks.jsonl"),
      JSON.stringify({
        evalId: "eval_rev",
        createdAt: "2026-12-25T10:02:00.000Z",
        caseId: "demo-case",
        tier: "L3",
        complexity: 3,
        cellId: "cell_ds",
        label: "profile:opencode-deepseek-v41-flash-high@sdlc-free",
        harness: "opencode",
        model: "opencode/deepseek-v4.1-flash-free",
        profileName: "opencode-deepseek-v41-flash-high",
        flow: "sdlc-free",
        flowVersion: "1.0",
        judge: "claude",
        judgingScheme: "direct",
        combinedScore: 84.6,
        outcomeScore: 83.7,
        flowScore: 86.0,
        allChecksPassed: true,
        allEssentialPassed: true,
        totalWorks: 1,
        repairRounds: 0,
        hitlTurns: 0,
        durationSec: 60,
        tokensTotal: null,
        tokensInput: null,
        tokensCached: null,
        tokensUncached: null,
        tokensOutput: null,
        archivePath: null,
      }) + "\n",
      "utf8",
    );

    const synced = syncAnalyticsProjection({ resultsDir, dbPath });
    expect(synced.schemaVersion).toBe(4);
    const cat = readProjectionCatalog(dbPath);
    expect(cat.response.cells).toHaveLength(2);
    const cell = cat.response.cells.find((c) => c.cellId === "cell_ds")!;
    expect(cell.model).toBe("opencode/deepseek-v4.1-flash-free");
    expect(cell.effort).toBe("high");
    expect(cell.modelRevision).toBe("1214");
    const unjudged = cat.response.cells.find((c) => c.cellId === "cell_ds_unjudged")!;
    expect(unjudged.effort).toBe("high");
    expect(unjudged.modelRevision).toBe("1214");

    const cliPath = path.join(repoRoot, "dist", "cli.js");
    const child = spawn(process.execPath, [cliPath, "mcp-server"], {
      env: {
        ...process.env,
        DD_EVAL_RESULTS_DIR: resultsDir,
        DD_EVAL_CASES_DIR: casesDir,
        DD_EVAL_CACHE_DIR: cacheDir,
        DD_EVAL_ANALYTICS_DB: dbPath,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const pending = new Map<number, (msg: unknown) => void>();
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          const parsed = JSON.parse(line) as { id?: number };
          if (typeof parsed.id === "number" && pending.has(parsed.id)) {
            const cb = pending.get(parsed.id)!;
            pending.delete(parsed.id);
            cb(parsed);
          }
        }
        idx = buf.indexOf("\n");
      }
    });
    const send = (id: number, method: string, params?: Record<string, unknown>) =>
      new Promise<unknown>((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });

    try {
      await send(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0" },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

      const listRes = (await send(2, "tools/call", {
        name: "dd_eval_list_results",
        arguments: { model: "1214", search: "high" },
      })) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: { catalog: { matchedCells: number; cells: Array<{ model: string; effort: string; modelRevision: string }> } };
        };
      };
      expect(listRes.result.structuredContent.catalog.matchedCells).toBe(2);
      expect(listRes.result.structuredContent.catalog.cells[0]?.model).toBe("opencode/deepseek-v4.1-flash-free");
      expect(listRes.result.structuredContent.catalog.cells[0]?.effort).toBe("high");
      expect(listRes.result.structuredContent.catalog.cells[0]?.modelRevision).toBe("1214");
      expect(listRes.result.content[0]?.text).toContain("rev 1214");
      expect(listRes.result.content[0]?.text).toContain("effort: high");

      const detailRes = (await send(3, "tools/call", {
        name: "dd_eval_ui_cell_detail",
        arguments: { cellKey: cell.key },
      })) as {
        result: {
          structuredContent: {
            detail: {
              summary: { model: string; effort: string; modelRevision: string };
              stages: Array<{ stageId: string; models: string[]; harnesses: string[]; works: Array<{ model: string; effort: string | null }> }>;
            };
          };
        };
      };
      const det = detailRes.result.structuredContent.detail;
      expect(det.summary.model).toBe("opencode/deepseek-v4.1-flash-free");
      expect(det.summary.effort).toBe("high");
      expect(det.summary.modelRevision).toBe("1214");
      expect(det.stages[0]?.models).toEqual(["opencode/deepseek-v4.1-flash-free"]);
      expect(det.stages[0]?.harnesses).toEqual(["opencode"]);
      expect(det.stages[0]?.works[0]?.model).toBe("opencode/deepseek-v4.1-flash-free");
    } finally {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(() => {
          child.kill("SIGTERM");
          resolve();
        }, 2000);
      });
    }
  }, 20_000);

  it("propagates resolvedModel across scoring, benchmark entries, sqlite-stages, and revision-aware model_group", () => {
    // 1. computeModelGroup separates distinct revisions, avoids double-appending, and uses resolvedModel when no profile
    expect(
      computeModelGroup({
        profileName: "opencode-deepseek-v41-flash-high",
        model: "opencode/deepseek-v4.1-flash-free",
        resolvedModel: null,
        modelRevision: "1214",
        harness: "opencode",
      }),
    ).toBe("opencode-deepseek-v41-flash-high (rev 1214)");
    expect(
      computeModelGroup({
        profileName: "opencode-deepseek-v41-flash-high",
        model: "opencode/deepseek-v4.1-flash-free",
        resolvedModel: null,
        modelRevision: "1017",
        harness: "opencode",
      }),
    ).toBe("opencode-deepseek-v41-flash-high (rev 1017)");
    expect(
      computeModelGroup({
        profileName: null,
        model: "opus",
        resolvedModel: "claude-opus-5-5",
        modelRevision: null,
        harness: "claude",
      }),
    ).toBe("claude-opus-5-5");
    expect(
      computeModelGroup({
        profileName: null,
        model: "openrouter/deepseek/deepseek-v4.1-flash-1214",
        resolvedModel: null,
        modelRevision: "1214",
        harness: "opencode",
      }),
    ).toBe("openrouter/deepseek/deepseek-v4.1-flash-1214");
    // Short revision token must NOT be swallowed by substring matches (e.g. "10" inside "v10" or "1017")
    expect(
      computeModelGroup({
        profileName: "opencode-model-1017",
        model: "opencode/model",
        resolvedModel: null,
        modelRevision: "10",
        harness: "opencode",
      }),
    ).toBe("opencode-model-1017 (rev 10)");

    // 2. extractFlowMetrics deduplicates resolvedModels; buildBenchmarkEntries records resolvedModel
    const fakeCoordinator = {
      getRun: () => ({ status: "completed" }),
      listWorks: () => [{ parentWorkId: null, stageId: "plan", repairRound: 0 }],
      listEvents: () => [
        { type: "work.agent_turn", payload: { harness: "claude", resolvedModel: "claude-opus-5-5", usage: null } },
        { type: "work.agent_turn", payload: { harness: "claude", resolvedModel: "claude-opus-5-5", usage: null } },
        { type: "work.agent_turn", payload: { harness: "claude", resolvedModel: "claude-sonnet-4-6", usage: null } },
      ],
    } as unknown as LocalCoordinator;
    const fm = extractFlowMetrics(fakeCoordinator, "r1", 1000);
    expect(fm.resolvedModels).toEqual(["claude-opus-5-5", "claude-sonnet-4-6"]);

    const entries = buildBenchmarkEntries(
      {
        evalId: "ev_rm",
        caseId: "demo-case",
        caseDir: "/tmp/demo",
        createdAt: "2026-12-25T10:00:00.000Z",
        judgeHarness: "codex",
        judgeModel: "gpt-6.2-sol",
        cells: [
          {
            cell: {
              id: "claude_opus",
              label: "claude:opus",
              harness: "claude",
              model: "opus",
              resolvedModel: "claude-opus-5-5",
              flow: "sdlc-free",
            },
            caseId: "demo-case",
            runId: "r1",
            runHomeDir: "/tmp",
            repoCheckoutDir: "/tmp",
            baseCommit: "a",
            headCommit: "b",
            flowMetrics: { ...fm, resolvedModels: ["claude-opus-5-5"] },
            checks: [],
            judgments: {},
            overallOutcomeScore: 90,
            overallFlowScore: 85,
            combinedScore: 88,
            allChecksPassed: true,
            allEssentialPassed: true,
          },
        ],
        ranking: [],
        grandJudgeSummary: null,
      },
      { flow: "sdlc-free", tier: "L3", complexity: 3 },
    );
    expect(entries[0]?.resolvedModel).toBe("claude-opus-5-5");

    // 3. sqlite-stages prefers turn.resolvedModel over alias without duplicating alias in stage.models (while keeping prime + main)
    const dbPath = path.join(makeTmpDir("dd-eval-rm-stage-"), "coordinator.sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, status TEXT, current_stage_id TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, run_id TEXT, harness TEXT, model TEXT);
        CREATE TABLE works (run_id TEXT, work_id TEXT, seq INTEGER, slug TEXT, stage_id TEXT, stage_seq INTEGER, parent_work_id TEXT, status TEXT, outcome TEXT, repair_round INTEGER, harness TEXT, model TEXT, session_id TEXT, error TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE events (run_id TEXT, work_id TEXT, type TEXT, payload_json TEXT, created_at TEXT);
      `);
      db.prepare("INSERT INTO runs VALUES ('r1', 'completed', 'code', '2026-12-25T10:00:00Z', '2026-12-25T10:02:00Z')").run();
      db.prepare("INSERT INTO sessions VALUES ('s_main', 'r1', 'claude', 'opus')").run();
      db.prepare("INSERT INTO sessions VALUES ('s_prime', 'r1', 'claude', 'haiku')").run();
      db.prepare("INSERT INTO works VALUES ('r1', 'w1', 1, 'code-a', 'code', 1, NULL, 'done', 'ok', 0, 'claude', 'opus', 's_main', NULL, '2026-12-25T10:00:00Z', '2026-12-25T10:02:00Z')").run();
      db.prepare("INSERT INTO events VALUES ('r1', 'w1', 'work.agent_turn', ?, '2026-12-25T10:00:10Z')").run(
        JSON.stringify({ sessionId: "s_prime", resolvedModel: "claude-haiku-4-5" }),
      );
      db.prepare("INSERT INTO events VALUES ('r1', 'w1', 'work.agent_turn', ?, '2026-12-25T10:01:00Z')").run(
        JSON.stringify({ sessionId: "s_main", resolvedModel: "claude-opus-5-5" }),
      );
    } finally {
      db.close();
    }
    const stagesRes = readCellStageBreakdown(dbPath);
    expect(stagesRes.stages[0]?.models).toEqual(["claude-haiku-4-5", "claude-opus-5-5"]);
    expect(stagesRes.stages[0]?.works[0]?.model).toBe("claude-opus-5-5");
    expect(stagesRes.resolvedModels).toEqual(["claude-haiku-4-5", "claude-opus-5-5"]);

    // 3b. Prime turn resolvedModel must NOT misattribute main work.model when main turn omitted resolvedModel;
    //     unresolved retry on same sessionId must reuse that session's resolvedModel instead of leaking alias
    const dbPath2 = path.join(makeTmpDir("dd-eval-rm-stage2-"), "coordinator.sqlite");
    const db2 = new DatabaseSync(dbPath2);
    try {
      db2.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, status TEXT, current_stage_id TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, run_id TEXT, harness TEXT, model TEXT);
        CREATE TABLE works (run_id TEXT, work_id TEXT, seq INTEGER, slug TEXT, stage_id TEXT, stage_seq INTEGER, parent_work_id TEXT, status TEXT, outcome TEXT, repair_round INTEGER, harness TEXT, model TEXT, session_id TEXT, error TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE events (run_id TEXT, work_id TEXT, type TEXT, payload_json TEXT, created_at TEXT);
      `);
      db2.prepare("INSERT INTO runs VALUES ('r2', 'completed', 'code', '2026-12-25T10:00:00Z', '2026-12-25T10:02:00Z')").run();
      db2.prepare("INSERT INTO sessions VALUES ('s_prime', 'r2', 'claude', 'haiku')").run();
      db2.prepare("INSERT INTO sessions VALUES ('s_main', 'r2', 'claude', 'opus')").run();
      db2.prepare("INSERT INTO works VALUES ('r2', 'w1', 1, 'code-a', 'code', 1, NULL, 'done', 'ok', 0, 'claude', 'opus', 's_main', NULL, '2026-12-25T10:00:00Z', '2026-12-25T10:02:00Z')").run();
      db2.prepare("INSERT INTO works VALUES ('r2', 'w2', 2, 'plan-a', 'plan', 0, NULL, 'done', 'ok', 0, 'claude', 'opus', 's_main', NULL, '2026-12-25T09:58:00Z', '2026-12-25T09:59:00Z')").run();
      // w1: prime has resolvedModel, main does NOT -> w1.model must remain 'opus', NOT 'claude-haiku-4-5'
      db2.prepare("INSERT INTO events VALUES ('r2', 'w1', 'work.agent_turn', ?, '2026-12-25T10:00:10Z')").run(
        JSON.stringify({ sessionId: "s_prime", resolvedModel: "claude-haiku-4-5" }),
      );
      db2.prepare("INSERT INTO events VALUES ('r2', 'w1', 'work.agent_turn', ?, '2026-12-25T10:00:40Z')").run(
        JSON.stringify({ sessionId: "s_main" }),
      );
      // w2: turn 1 on s_main resolves to claude-opus-5-5, retry turn 2 omits resolvedModel -> no alias leak
      db2.prepare("INSERT INTO events VALUES ('r2', 'w2', 'work.agent_turn', ?, '2026-12-25T09:58:10Z')").run(
        JSON.stringify({ sessionId: "s_main", resolvedModel: "claude-opus-5-5" }),
      );
      db2.prepare("INSERT INTO events VALUES ('r2', 'w2', 'work.agent_turn', ?, '2026-12-25T09:58:40Z')").run(
        JSON.stringify({ sessionId: "s_main" }),
      );
    } finally {
      db2.close();
    }
    const res2 = readCellStageBreakdown(dbPath2);
    const codeStage = res2.stages.find((s) => s.stageId === "code")!;
    expect(codeStage.works[0]?.model).toBe("opus");
    const planStage = res2.stages.find((s) => s.stageId === "plan")!;
    expect(planStage.models).toEqual(["claude-opus-5-5"]);
    expect(planStage.works[0]?.model).toBe("claude-opus-5-5");

    // 4. analytics.sqlite v4 separates revision 1017 vs 1214 in Leaderboard and facets.models,
    //    and does NOT promote unresolved session alias into resolvedModel
    const root = makeTmpDir("dd-eval-rev-group-");
    const resultsDir = path.join(root, "results");
    fs.mkdirSync(resultsDir, { recursive: true });
    const legacyDir = path.join(resultsDir, "legacy_alias");
    const legacyDbPath = path.join(legacyDir, "cells", "c_legacy", "flow-home", "coordinator.sqlite");
    fs.mkdirSync(path.dirname(legacyDbPath), { recursive: true });
    const ldb = new DatabaseSync(legacyDbPath);
    try {
      ldb.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, status TEXT, current_stage_id TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, run_id TEXT, harness TEXT, model TEXT);
        CREATE TABLE works (run_id TEXT, work_id TEXT, seq INTEGER, slug TEXT, stage_id TEXT, stage_seq INTEGER, parent_work_id TEXT, status TEXT, outcome TEXT, repair_round INTEGER, harness TEXT, model TEXT, session_id TEXT, error TEXT, created_at TEXT, updated_at TEXT);
      `);
      ldb.prepare("INSERT INTO runs VALUES ('rL', 'completed', 'plan', '2026-12-23T10:00:00Z', '2026-12-23T10:01:00Z')").run();
      ldb.prepare("INSERT INTO sessions VALUES ('sL', 'rL', 'claude', 'haiku')").run();
      ldb.prepare("INSERT INTO works VALUES ('rL', 'w1', 1, 'plan-a', 'plan', 1, NULL, 'done', 'ok', 0, 'claude', 'haiku', 'sL', NULL, '2026-12-23T10:00:00Z', '2026-12-23T10:01:00Z')").run();
    } finally {
      ldb.close();
    }
    fs.writeFileSync(
      path.join(legacyDir, "eval-state.json"),
      JSON.stringify({
        evalId: "ev_legacy",
        caseId: "demo-case",
        createdAt: "2026-12-23T10:00:00.000Z",
        artifacts: [
          {
            cell: { id: "c_legacy", label: "claude:opus", harness: "claude", model: "opus", flow: "sdlc-free" },
            checks: [],
            flowMetrics: { runId: "rL", runStatus: "completed", stagesVisited: ["plan"], totalWorks: 1, repairRounds: 0, hitlTurns: 0, durationMs: 10000, usage: null },
          },
        ],
      }),
      "utf8",
    );
    const baseRow = {
      caseId: "demo-case",
      tier: "L3",
      complexity: 3,
      harness: "opencode",
      model: "opencode/deepseek-v4.1-flash-free",
      profileName: "opencode-deepseek-v41-flash-high",
      flow: "sdlc-free",
      flowVersion: "1.0",
      judge: "claude",
      judgingScheme: "direct",
      outcomeScore: 80,
      flowScore: 80,
      allChecksPassed: true,
      allEssentialPassed: true,
      totalWorks: 1,
      repairRounds: 0,
      hitlTurns: 0,
      durationSec: 60,
      tokensTotal: null,
      tokensInput: null,
      tokensCached: null,
      tokensUncached: null,
      tokensOutput: null,
      archivePath: null,
    };
    fs.writeFileSync(
      path.join(resultsDir, "benchmarks.jsonl"),
      [
        JSON.stringify({ ...baseRow, evalId: "ev_1017", cellId: "c1", label: "p", createdAt: "2026-12-24T10:00:00Z", modelRevision: "1017", combinedScore: 75 }),
        JSON.stringify({ ...baseRow, evalId: "ev_1214", cellId: "c1", label: "p", createdAt: "2026-12-25T10:00:00Z", modelRevision: "1214", combinedScore: 85 }),
        JSON.stringify({ ...baseRow, evalId: "ev_rm_only", cellId: "c2", label: "claude:opus", harness: "claude", profileName: null, model: "opus", resolvedModel: "claude-opus-5-5", createdAt: "2026-12-25T11:00:00Z", combinedScore: 91 }),
      ].join("\n") + "\n",
      "utf8",
    );
    const gdb = path.join(root, "analytics.sqlite");
    const syncRes = syncAnalyticsProjection({ resultsDir, dbPath: gdb });
    expect(syncRes.schemaVersion).toBe(4);
    const cat = readProjectionCatalog(gdb);
    expect(cat.response.cells.find((c) => c.cellId === "c_legacy")?.resolvedModel).toBeNull();
    expect(cat.response.facets.models).toEqual([
      "claude-opus-5-5",
      "opencode-deepseek-v41-flash-high (rev 1017)",
      "opencode-deepseek-v41-flash-high (rev 1214)",
      "opus",
    ]);
    const ov = queryAnalyticsOverview(gdb, { tier: "L3" });
    expect(ov.leaderboard).toHaveLength(3);
  });
});

describe("dd-eval Live Eval Viewer", () => {
  function setupLiveFixture() {
    const root = makeTmpDir("dd-eval-live-");
    const resultsDir = path.join(root, "results");
    const casesDir = path.join(root, "cases");
    const cacheDir = path.join(root, "cache");
    const slotsFile = path.join(root, "host-slots.json");
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.mkdirSync(casesDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    // 1. Live run dir with job.json (running, self PID), eval-state.json, coordinator.sqlite, events, artifact, eval.log
    const runDir = path.join(resultsDir, "live-run");
    const cellA = path.join(runDir, "cells", "cell_a");
    const cellADb = path.join(cellA, "flow-home", "coordinator.sqlite");
    fs.mkdirSync(path.dirname(cellADb), { recursive: true });
    const db = new DatabaseSync(cellADb);
    try {
      db.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, status TEXT, current_stage_id TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, run_id TEXT, harness TEXT, model TEXT);
        CREATE TABLE works (run_id TEXT, work_id TEXT, seq INTEGER, slug TEXT, stage_id TEXT, stage_seq INTEGER, parent_work_id TEXT, status TEXT, outcome TEXT, repair_round INTEGER, harness TEXT, model TEXT, effort TEXT, session_id TEXT, error TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE events (run_id TEXT, work_id TEXT, type TEXT, payload_json TEXT, created_at TEXT);
      `);
      db.prepare("INSERT INTO runs VALUES ('r_live', 'running', 'code', '2026-12-26T01:00:00Z', '2026-12-26T01:02:00Z')").run();
      db.prepare("INSERT INTO sessions VALUES ('s1', 'r_live', 'opencode', 'opencode-go/hy4-flash')").run();
      db.prepare("INSERT INTO works VALUES ('r_live', 'w1', 1, 'specify-core', 'specify', 1, NULL, 'done', 'ok', 0, 'opencode', 'opencode-go/hy4-flash', 'high', 's1', NULL, '2026-12-26T01:00:00Z', '2026-12-26T01:01:00Z')").run();
      db.prepare("INSERT INTO works VALUES ('r_live', 'w2', 2, 'code-api', 'code', 1, NULL, 'running', NULL, 0, 'opencode', 'opencode-go/hy4-flash', 'high', 's1', NULL, '2026-12-26T01:01:00Z', '2026-12-26T01:01:30Z')").run();
      db.prepare("INSERT INTO works VALUES ('r_live', 'w3', 3, 'code-wait', 'code', 2, 'w2', 'waiting_children', NULL, 0, 'opencode', 'opencode-go/hy4-flash', 'high', 's1', NULL, '2026-12-26T01:01:20Z', '2026-12-26T01:01:40Z')").run();
    } finally {
      db.close();
    }
    fs.mkdirSync(path.join(cellA, "flow-home", "runs", "r_live", "shared"), { recursive: true });
    fs.writeFileSync(path.join(cellA, "flow-home", "runs", "r_live", "shared", "spec.md"), "# Live Spec\n\nWork in progress.\n", "utf8");
    const runLog = path.join(runDir, "eval.log");
    fs.writeFileSync(runLog, "line 1\nline 2 running code-api\n", "utf8");
    fs.writeFileSync(
      path.join(runDir, "events.jsonl"),
      `${JSON.stringify({ timestamp: "2026-12-26T01:01:05Z", evalId: "ev_live_run", type: "work.started", cellId: "cell_a", message: "Started code-api" })}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(runDir, "eval-state.json"),
      JSON.stringify({
        evalId: "ev_live_run",
        caseId: "workspace-webhooks-outbox-v3",
        caseTier: "L5",
        status: "running",
        createdAt: "2026-12-26T01:00:00.000Z",
        expectedCells: [
          { id: "cell_a", label: "hy41:bal", harness: "opencode", model: "opencode-go/hy4-flash", effort: "high", profileName: "opencode-go-hy41-flash-high", flow: "sdlc-balanced" },
          { id: "cell_b", label: "hy41:free", harness: "opencode", model: "opencode-go/hy4-flash", effort: "high", profileName: "opencode-go-hy41-flash-high", flow: "sdlc-free" },
        ],
        artifacts: [
          {
            cell: { id: "cell_a", label: "hy41:bal", harness: "opencode", model: "opencode-go/hy4-flash", effort: "high", flow: "sdlc-balanced" },
            checks: [{ name: "unit", command: "pnpm test", ok: true, exitCode: 0, durationMs: 1200, outputTail: "ok" }],
          },
        ],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(runDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "run",
        outDir: runDir,
        logPath: runLog,
        startedAt: "2026-12-26T01:00:00.000Z",
        status: "running",
        args: ["run", "--case", "workspace-webhooks-outbox-v3"],
      }),
      "utf8",
    );

    // 2. Live audit dir
    const auditDir = path.join(resultsDir, "live-audit");
    fs.mkdirSync(path.join(auditDir, "cells", "cell_a"), { recursive: true });
    fs.writeFileSync(path.join(auditDir, "cells", "cell_a", "risk-audit.json"), JSON.stringify({ cellId: "cell_a" }), "utf8");
    fs.writeFileSync(
      path.join(auditDir, "risk-audit-summary.json"),
      JSON.stringify({
        evalId: "ev_live_audit",
        caseId: "workspace-invitations-v3",
        cells: [
          { cellId: "cell_a", label: "cell_a", errors: 0 },
          { cellId: "cell_b", label: "cell_b", errors: 0 },
        ],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(auditDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "audit",
        outDir: auditDir,
        logPath: path.join(auditDir, "eval.log"),
        startedAt: "2026-12-26T01:05:00.000Z",
        status: "running",
        args: ["audit"],
      }),
      "utf8",
    );

    // 3. Live batch rejudge dir with --judges arg and one completed judge report.json
    const rejudgeDir = path.join(resultsDir, "live-rejudge");
    fs.mkdirSync(path.join(rejudgeDir, "claude"), { recursive: true });
    fs.writeFileSync(path.join(rejudgeDir, "claude", "report.json"), JSON.stringify({ ok: true }), "utf8");
    fs.writeFileSync(
      path.join(rejudgeDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "rejudge",
        outDir: rejudgeDir,
        logPath: path.join(rejudgeDir, "eval.log"),
        startedAt: "2026-12-26T01:06:00.000Z",
        status: "running",
        args: ["rejudge", "archive.tar.zst", "--judges", "claude,codex:gpt-6.2-sol@xhigh"],
      }),
      "utf8",
    );

    // 4. Stale/dead PID job (must be ignored by getLiveSnapshot)
    const deadDir = path.join(resultsDir, "dead-job");
    fs.mkdirSync(deadDir, { recursive: true });
    fs.writeFileSync(
      path.join(deadDir, "job.json"),
      JSON.stringify({
        pid: 999999,
        command: "run",
        outDir: deadDir,
        logPath: path.join(deadDir, "eval.log"),
        startedAt: "2026-12-26T00:00:00.000Z",
        status: "running",
        args: ["run"],
      }),
      "utf8",
    );

    // 5. Symlink dir inside resultsDir pointing outside (must be ignored & rejected)
    const outsideDir = makeTmpDir("dd-eval-outside-");
    fs.writeFileSync(
      path.join(outsideDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "run",
        outDir: outsideDir,
        logPath: path.join(outsideDir, "eval.log"),
        startedAt: "2026-12-26T01:10:00.000Z",
        status: "running",
        args: ["run"],
      }),
      "utf8",
    );
    fs.symlinkSync(outsideDir, path.join(resultsDir, "symlink-job"));

    // 6. Eval dir whose job.log points outside evalDir (must reject __eval__/eval.log read)
    const escapedLogDir = path.join(resultsDir, "escaped-log");
    fs.mkdirSync(escapedLogDir, { recursive: true });
    const secretFile = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(secretFile, "TOP_SECRET", "utf8");
    fs.writeFileSync(
      path.join(escapedLogDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "run",
        outDir: escapedLogDir,
        logPath: secretFile,
        startedAt: "2026-12-26T01:02:00.000Z",
        status: "running",
        args: ["run"],
      }),
      "utf8",
    );

    // 7. Host-slot holder directory (no job.json, only eval-state.json)
    const slotDir = path.join(resultsDir, "slot-holder");
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(
      path.join(slotDir, "eval-state.json"),
      JSON.stringify({ evalId: "ev_slot_holder", caseId: "demo-case", status: "running", expectedCells: [] }),
      "utf8",
    );
    fs.writeFileSync(
      slotsFile,
      JSON.stringify({
        version: 1,
        updatedAt: "2026-12-26T01:03:00.000Z",
        slots: [
          {
            slotId: "slot_0",
            pid: process.pid,
            evalId: "ev_slot_holder",
            evalDir: slotDir,
            kind: "cell",
            cellId: "cell_slot",
            acquiredAt: "2026-12-26T01:03:00.000Z",
            heartbeatAt: "2026-12-26T01:03:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    return { root, resultsDir, casesDir, cacheDir, slotsFile, runDir, auditDir, rejudgeDir, escapedLogDir, slotDir, outsideDir, cellADb };
  }

  it("discovers slot holders and live job.json runs/audits/rejudges while ignoring dead PIDs and symlinks", () => {
    const fx = setupLiveFixture();
    const explorer = createEvalExplorerService({
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: fx.slotsFile,
    });

    const snap = explorer.getLiveSnapshot();
    const dirs = snap.activeEvals.map((e) => path.basename(e.evalDir)).sort();
    expect(dirs).toEqual(["escaped-log", "live-audit", "live-rejudge", "live-run", "slot-holder"]);

    const auditItem = snap.activeEvals.find((e) => e.evalDir === fx.auditDir)!;
    expect(auditItem.command).toBe("audit");
    expect(auditItem.status.completedCells).toBe(1);
    expect(auditItem.status.expectedCells).toBe(2);
    expect(auditItem.status.cells.find((c) => c.cellId === "cell_a")?.runStatus).toBe("completed");
    expect(auditItem.status.cells.find((c) => c.cellId === "cell_b")?.runStatus).toBe("running");

    const rejudgeItem = snap.activeEvals.find((e) => e.evalDir === fx.rejudgeDir)!;
    expect(rejudgeItem.command).toBe("rejudge");
    expect(rejudgeItem.status.judging.map((j) => `${j.judgeSlug}:${j.reportReady}`)).toEqual(
      expect.arrayContaining(["claude:true", "codex_gpt-6.2-sol_xhigh:false"]),
    );

    const runItem = snap.activeEvals.find((e) => e.evalDir === fx.runDir)!;
    expect(runItem.status.cells.find((c) => c.cellId === "cell_a")?.activeWorkSlugs).toEqual([
      "#2 code-api",
      "#3 code-wait",
    ]);
  });

  it("computes live stage elapsed durations, activeWorks, events, checks, and artifacts safely", () => {
    const fx = setupLiveFixture();
    const liveNowMs = Date.parse("2026-12-26T01:03:00Z");

    // Direct sqlite-stages check: done work frozen at 60s, running work expanded to 120s, waiting_children to 100s
    const liveStages = readCellStageBreakdown(fx.cellADb, { liveNowMs });
    const specWork = liveStages.stages.find((s) => s.stageId === "specify")!.works[0]!;
    const codeWorks = liveStages.stages.find((s) => s.stageId === "code")!.works;
    expect(specWork.durationMs).toBe(60_000);
    expect(codeWorks.find((w) => w.slug === "code-api")!.durationMs).toBe(120_000);
    expect(codeWorks.find((w) => w.slug === "code-wait")!.durationMs).toBe(100_000);

    const explorer = createEvalExplorerService({
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: fx.slotsFile,
    });

    const detail = explorer.getLiveEvalDetail(fx.runDir, "cell_a");
    expect(detail.evalId).toBe("ev_live_run");
    expect(detail.tier).toBe("L5");
    expect(detail.cell?.profileName).toBe("opencode-go-hy41-flash-high");
    expect(detail.activeWorks.map((w) => w.slug)).toEqual(["code-api", "code-wait"]);
    expect(detail.checks).toHaveLength(1);
    expect(detail.recentEvents.some((e) => e.message === "Started code-api")).toBe(true);
    expect(detail.artifacts.some((a) => a.relPath === "__eval__/eval.log")).toBe(true);
    expect(detail.artifacts.some((a) => a.relPath === "flow-home/runs/r_live/shared/spec.md")).toBe(true);
    expect(detail.logTail).toEqual(["line 1", "line 2 running code-api"]);

    const logArt = explorer.readLiveArtifact(fx.runDir, "__eval__/eval.log");
    expect(logArt.content).toContain("line 2 running code-api");
    const specArt = explorer.readLiveArtifact(fx.runDir, "flow-home/runs/r_live/shared/spec.md", "cell_a");
    expect(specArt.content).toContain("# Live Spec");

    // Security containment checks
    expect(() => explorer.getLiveEvalDetail(fx.outsideDir)).toThrow(/escapes/i);
    expect(() => explorer.getLiveEvalDetail(path.join(fx.resultsDir, "symlink-job"))).toThrow(/symlink/i);
    expect(() => explorer.getLiveEvalDetail(fx.runDir, "../cell_b")).toThrow(/Invalid cellId/i);
    expect(() => explorer.readLiveArtifact(fx.runDir, "../../outside.txt", "cell_a")).toThrow();
    expect(() => explorer.readLiveArtifact(fx.runDir, "flow-home/runs/r_live/shared/spec.md", "a/b")).toThrow(/Invalid cellId/i);
    expect(() => explorer.readLiveArtifact(fx.escapedLogDir, "__eval__/eval.log")).toThrow(/escapes/i);
    const escapedDetail = explorer.getLiveEvalDetail(fx.escapedLogDir);
    expect(escapedDetail.logTail).toEqual([]);
    expect(escapedDetail.artifacts.some((a) => a.relPath === "__eval__/eval.log")).toBe(false);
  });

  it("serves /api/live-detail, /api/live-artifact, and MCP live tools with containment", async () => {
    const fx = setupLiveFixture();
    const server = await startEvalUiServer({
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: fx.slotsFile,
    });
    try {
      const badParams = await fetch(`${server.url}/api/live-detail`);
      expect(badParams.status).toBe(400);

      const escaped = await fetch(`${server.url}/api/live-detail?eval=${encodeURIComponent(fx.outsideDir)}`);
      expect(escaped.status).toBe(403);

      const okDetail = await fetch(`${server.url}/api/live-detail?eval=live-run&cell=cell_a`);
      expect(okDetail.status).toBe(200);
      const detailJson = (await okDetail.json()) as { evalId: string; activeWorks: Array<{ slug: string }> };
      expect(detailJson.evalId).toBe("ev_live_run");
      expect(detailJson.activeWorks.map((w) => w.slug)).toEqual(["code-api", "code-wait"]);

      const badArt = await fetch(`${server.url}/api/live-artifact?eval=live-run&cell=cell_a&path=${encodeURIComponent("../../etc/passwd")}`);
      expect([400, 403, 404]).toContain(badArt.status);

      const okArt = await fetch(`${server.url}/api/live-artifact?eval=live-run&cell=cell_a&path=${encodeURIComponent("flow-home/runs/r_live/shared/spec.md")}`);
      expect(okArt.status).toBe(200);
      expect(((await okArt.json()) as { content: string }).content).toContain("# Live Spec");
    } finally {
      await server.close();
    }

    // Stdio MCP live tool smoke test
    const child = spawn(
      process.execPath,
      [path.join(repoRoot, "dist", "cli.js"), "mcp-server", "--results-dir", fx.resultsDir, "--cases-dir", fx.casesDir, "--cache-dir", fx.cacheDir],
      { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, DD_EVAL_SLOTS_FILE: fx.slotsFile } },
    );
    let buf = "";
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      while (true) {
        const nl = buf.indexOf("\n");
        if (nl < 0) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as { id?: number } & Record<string, unknown>;
        if (typeof msg.id === "number" && pending.has(msg.id)) {
          const resolve = pending.get(msg.id)!;
          pending.delete(msg.id);
          resolve(msg);
        }
      }
    });
    const send = (id: number, method: string, params?: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`);
      });

    try {
      await send(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-live", version: "1.0.0" },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

      const detailCall = (await send(2, "tools/call", {
        name: "dd_eval_ui_live_detail",
        arguments: { evalDir: "live-run", cellId: "cell_a" },
      })) as {
        result: { isError?: boolean; structuredContent: { liveDetail: { evalId: string; activeWorks: Array<{ slug: string }> } } };
      };
      expect(detailCall.result.isError).toBeFalsy();
      expect(detailCall.result.structuredContent.liveDetail.evalId).toBe("ev_live_run");
      expect(detailCall.result.structuredContent.liveDetail.activeWorks.map((w) => w.slug)).toEqual(["code-api", "code-wait"]);

      const artOk = (await send(3, "tools/call", {
        name: "dd_eval_ui_read_live_artifact",
        arguments: { evalDir: "live-run", cellId: "cell_a", relPath: "flow-home/runs/r_live/shared/spec.md" },
      })) as { result: { isError?: boolean; structuredContent: { content: string } } };
      expect(artOk.result.isError).toBeFalsy();
      expect(artOk.result.structuredContent.content).toContain("# Live Spec");

      const artBad = (await send(4, "tools/call", {
        name: "dd_eval_ui_read_live_artifact",
        arguments: { evalDir: "live-run", cellId: "cell_a", relPath: "../../etc/passwd" },
      })) as { result: { isError?: boolean } };
      expect(artBad.result.isError).toBe(true);

      const openLive = (await send(5, "tools/call", {
        name: "dd_eval_ui_open_browser",
        arguments: { tab: "live", liveEval: "live-run", liveCell: "cell_a" },
      })) as { result: { structuredContent: { url: string } } };
      expect(openLive.result.structuredContent.url).toContain("tab=live");
      expect(openLive.result.structuredContent.url).toContain("liveEval=live-run");
      expect(openLive.result.structuredContent.url).toContain("liveCell=cell_a");
    } finally {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(() => {
          child.kill("SIGTERM");
          resolve();
        }, 2000);
      });
    }
  });

  it("covers review regressions: symlink escapes, log tail, audit errors, rejudge layouts, and evalId parity", () => {
    const fx = setupLiveFixture();
    const explorer = createEvalExplorerService({
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: fx.slotsFile,
    });

    // 1. Relative slash path resolved against resultsDir parent regardless of cwd
    const relDetail = explorer.getLiveEvalDetail("results/live-run", "cell_a");
    expect(relDetail.evalId).toBe("ev_live_run");

    // 2. Host-slot evalId parity under custom slotsFile (no eval-state.json)
    const slotRejudgeDir = path.join(fx.resultsDir, "slot-rejudge");
    fs.mkdirSync(slotRejudgeDir, { recursive: true });
    fs.writeFileSync(
      path.join(slotRejudgeDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "rejudge",
        outDir: slotRejudgeDir,
        logPath: path.join(slotRejudgeDir, "eval.log"),
        startedAt: "2026-12-26T01:07:00.000Z",
        status: "running",
        args: ["rejudge", "archive.tar.zst", "--judge", "codex:gpt-6.2-sol", "--effort", "xhigh"],
      }),
      "utf8",
    );
    fs.mkdirSync(path.join(slotRejudgeDir, "target_a"), { recursive: true });
    fs.writeFileSync(path.join(slotRejudgeDir, "target_a", "report.json"), "{}", "utf8");
    const customSlots = path.join(fx.root, "custom-slots.json");
    fs.writeFileSync(
      customSlots,
      JSON.stringify({
        version: 1,
        updatedAt: "2026-12-26T01:07:00.000Z",
        slots: [
          {
            slotId: "s_rj",
            pid: process.pid,
            evalId: "rejudge_batch_custom",
            evalDir: slotRejudgeDir,
            kind: "judge",
            provider: "codex",
            acquiredAt: "2026-12-26T01:07:00.000Z",
            heartbeatAt: "2026-12-26T01:07:00.000Z",
          },
        ],
      }),
      "utf8",
    );
    const customExplorer = createEvalExplorerService({
      resultsDir: fx.resultsDir,
      casesDir: fx.casesDir,
      cacheDir: fx.cacheDir,
      slotsFile: customSlots,
    });
    const rjDetail = customExplorer.getLiveEvalDetail(slotRejudgeDir);
    expect(rjDetail.evalId).toBe("rejudge_batch_custom");
    expect(rjDetail.pids).toContain(process.pid);
    expect(rjDetail.judging).toEqual([
      { judgeSlug: "codex_gpt-6.2-sol_xhigh", cachedCells: 1, expectedCells: 0, reportReady: true },
    ]);

    // 3. Multi-target nested <judgeSlug>/<targetSlug>/report.json
    const nestedDir = path.join(fx.resultsDir, "nested-rejudge");
    fs.mkdirSync(path.join(nestedDir, "claude", "t1"), { recursive: true });
    fs.writeFileSync(path.join(nestedDir, "claude", "t1", "report.json"), "{}", "utf8");
    fs.writeFileSync(
      path.join(nestedDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "rejudge",
        outDir: nestedDir,
        logPath: path.join(nestedDir, "eval.log"),
        startedAt: "2026-12-26T01:08:00.000Z",
        status: "running",
        args: ["rejudge", "a.tar.zst", "--judges", "claude,agy:gemini-4-neon-xhigh"],
      }),
      "utf8",
    );
    const nestedSt = inspectEvalStatus(nestedDir, { slotsFile: customSlots });
    expect(nestedSt.judging.find((j) => j.judgeSlug === "claude")?.reportReady).toBe(true);
    expect(nestedSt.judging.find((j) => j.judgeSlug === "agy_gemini-4-neon-xhigh")?.reportReady).toBe(false);

    // 4. Tail read on eval.log > 64 KiB
    const bigLogDir = path.join(fx.resultsDir, "big-log");
    fs.mkdirSync(bigLogDir, { recursive: true });
    const bigLogPath = path.join(bigLogDir, "eval.log");
    fs.writeFileSync(bigLogPath, `HEAD_MARKER\n${"x".repeat(80 * 1024)}\nTAIL_MARKER\n`, "utf8");
    fs.writeFileSync(
      path.join(bigLogDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "run",
        outDir: bigLogDir,
        logPath: bigLogPath,
        startedAt: "2026-12-26T01:08:00.000Z",
        status: "running",
        args: ["run"],
      }),
      "utf8",
    );
    const bigArt = explorer.readLiveArtifact(bigLogDir, "__eval__/eval.log", undefined, 64 * 1024);
    expect(bigArt.truncated).toBe(true);
    expect(bigArt.content).toContain("TAIL_MARKER");
    expect(bigArt.content).not.toContain("HEAD_MARKER");

    // 5. Reject job.logPath pointing to job.json & dangling symlink eval.log
    const jsonLogDir = path.join(fx.resultsDir, "json-log");
    fs.mkdirSync(jsonLogDir, { recursive: true });
    const jsonLogPath = path.join(jsonLogDir, "job.json");
    fs.writeFileSync(
      jsonLogPath,
      JSON.stringify({
        pid: process.pid,
        token: "secret-tok",
        command: "run",
        outDir: jsonLogDir,
        logPath: jsonLogPath,
        startedAt: "2026-12-26T01:08:00.000Z",
        status: "running",
        args: ["run"],
      }),
      "utf8",
    );
    expect(() => explorer.readLiveArtifact(jsonLogDir, "__eval__/eval.log")).toThrow(/escapes/i);
    const jsonDetail = explorer.getLiveEvalDetail(jsonLogDir);
    expect(jsonDetail.logTail).toEqual([]);

    const dangDir = path.join(fx.resultsDir, "dangling-log");
    fs.mkdirSync(dangDir, { recursive: true });
    fs.symlinkSync(path.join(fx.outsideDir, "does-not-exist.log"), path.join(dangDir, "eval.log"));
    fs.writeFileSync(
      path.join(dangDir, "job.json"),
      JSON.stringify({
        pid: process.pid,
        command: "run",
        outDir: dangDir,
        logPath: path.join(dangDir, "eval.log"),
        startedAt: "2026-12-26T01:08:00.000Z",
        status: "running",
        args: ["run"],
      }),
      "utf8",
    );
    expect(() => explorer.readLiveArtifact(dangDir, "__eval__/eval.log")).toThrow(/escapes/i);

    // 6. Symlinked flow-home & events.jsonl must be ignored
    const symCellDir = path.join(fx.resultsDir, "sym-cell");
    fs.mkdirSync(path.join(symCellDir, "cells", "c1"), { recursive: true });
    const extHome = path.join(fx.outsideDir, "ext-flow-home");
    fs.mkdirSync(extHome, { recursive: true });
    fs.writeFileSync(path.join(extHome, "coordinator.sqlite"), "not-a-db", "utf8");
    fs.symlinkSync(extHome, path.join(symCellDir, "cells", "c1", "flow-home"));
    const extEvents = path.join(fx.outsideDir, "secret-events.jsonl");
    fs.writeFileSync(extEvents, `${JSON.stringify({ timestamp: "2026-12-26T01:00:00Z", evalId: "x", type: "run.started", message: "LEAK" })}\n`, "utf8");
    fs.symlinkSync(extEvents, path.join(symCellDir, "events.jsonl"));
    fs.writeFileSync(
      path.join(symCellDir, "eval-state.json"),
      JSON.stringify({ evalId: "ev_sym", caseId: "demo", status: "running", expectedCells: [{ id: "c1", label: "c1" }, { id: "../escape", label: "bad" }] }),
      "utf8",
    );
    const symDetail = explorer.getLiveEvalDetail(symCellDir, "c1");
    expect(symDetail.allCells.map((c) => c.cellId)).toEqual(["c1"]);
    expect(symDetail.stages).toEqual([]);
    expect(symDetail.recentEvents).toEqual([]);

    // 7. Audit errors > 0 surface as failed, and normal eval dir containing risk-audit-summary.json stays in SQLite mode
    const errAuditDir = path.join(fx.resultsDir, "err-audit");
    fs.mkdirSync(path.join(errAuditDir, "cells", "c1"), { recursive: true });
    fs.writeFileSync(path.join(errAuditDir, "cells", "c1", "risk-audit.json"), "{}", "utf8");
    fs.writeFileSync(
      path.join(errAuditDir, "risk-audit-summary.json"),
      JSON.stringify({ evalId: "ev_ea", caseId: "demo", cells: [{ cellId: "c1", label: "c1", errors: 2 }, { cellId: "../bad", label: "bad", errors: 1 }] }),
      "utf8",
    );
    const errAuditSt = inspectEvalStatus(errAuditDir, { slotsFile: customSlots });
    expect(errAuditSt.evalStatus).toBe("failed");
    expect(errAuditSt.cells.map((c) => c.cellId)).toEqual(["c1"]);
    expect(errAuditSt.cells[0]?.runStatus).toBe("failed");
    expect(errAuditSt.cells[0]?.worksFailed).toBe(2);

    fs.writeFileSync(path.join(fx.runDir, "risk-audit-summary.json"), JSON.stringify({ evalId: "ev_live_run", cells: [] }), "utf8");
    const runWithAudit = explorer.getLiveEvalDetail(fx.runDir, "cell_a");
    expect(runWithAudit.stages.length).toBeGreaterThan(0);

    // 8. Interrupted job with SQLite runs.status='running' stops advancing durationMs
    const deadRunDir = path.join(fx.resultsDir, "interrupted-run");
    const deadDb = path.join(deadRunDir, "cells", "c1", "flow-home", "coordinator.sqlite");
    fs.mkdirSync(path.dirname(deadDb), { recursive: true });
    fs.copyFileSync(fx.cellADb, deadDb);
    fs.writeFileSync(
      path.join(deadRunDir, "job.json"),
      JSON.stringify({
        pid: 999999,
        command: "run",
        outDir: deadRunDir,
        logPath: path.join(deadRunDir, "eval.log"),
        startedAt: "2026-12-26T01:00:00.000Z",
        status: "interrupted",
        args: ["run"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(deadRunDir, "eval-state.json"),
      JSON.stringify({ evalId: "ev_int", caseId: "demo", status: "interrupted", expectedCells: [{ id: "c1", label: "c1" }] }),
      "utf8",
    );
    const intDetail = explorer.getLiveEvalDetail(deadRunDir, "c1");
    expect(intDetail.evalStatus).toBe("interrupted");
    expect(intDetail.activeWorks.find((w) => w.slug === "code-api")?.durationMs).toBe(30_000);
  });
});


describe("MCP app first snapshot", () => {
  it("recovers a missed first result without letting late replies reset navigation", async () => {
    const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    const pending: Array<(value: unknown) => void> = [];
    class MockApp {
      ontoolinput?: (value: unknown) => void;
      ontoolresult?: (value: unknown) => void;
      connect() { return Promise.resolve(); }
      getHostContext() { return {}; }
      callServerTool(call: { name: string; arguments: Record<string, unknown> }) {
        calls.push(call);
        return new Promise((resolve) => pending.push(resolve));
      }
    }
    class Element {
      textContent = "";
      appendChild() {}
      replaceChildren() {}
      setAttribute() {}
      addEventListener() {}
      getAttribute() { return null; }
      querySelector() { return null; }
    }
    const root = new Element();
    const timers = new Map<number, () => void>();
    let nextTimer = 0;
    const fakeWindow = {
      setTimeout: (fn: () => void) => { const id = ++nextTimer; timers.set(id, fn); return id; },
      clearTimeout: (id: number) => timers.delete(id),
      setInterval: () => ++nextTimer,
      clearInterval: () => {}, addEventListener: () => {},
    };
    const fakeDocument = {
      hidden: false, activeElement: null,
      createElement: () => new Element(), createTextNode: () => new Element(),
      getElementById: () => root, addEventListener: () => {},
    };
    const source = fs.readFileSync(path.join(repoRoot, "src/mcp/ui/app.ts"), "utf8")
      .replace(/import \{[\s\S]*?\} from "@modelcontextprotocol\/ext-apps";/, "")
      + "\nglobalThis.testApp = app; globalThis.testState = state;";
    const code = transformSync(source, { loader: "ts", format: "iife" }).code;
    const context = vm.createContext({
      App: MockApp, applyDocumentTheme: () => {}, applyHostStyleVariables: () => {},
      window: fakeWindow, document: fakeDocument, HTMLInputElement: Element, HTMLButtonElement: Element,
    });
    vm.runInContext(code, context);
    await Promise.resolve();
    const app = context.testApp as MockApp;
    const state = context.testState as { tab: string; navSeq: number; selectedKeys: string[]; filterCase: string };
    app.ontoolinput!({ arguments: { caseId: "case-a", cellKeys: ["a", "b"] } });
    for (const fn of timers.values()) fn();
    expect(calls.map((c) => c.name)).toEqual(["dd_eval_ui_poll", "dd_eval_ui_compare"]);
    expect(calls[0]!.arguments).toEqual({ caseId: "case-a" });
    expect(calls[1]!.arguments.cellKeys).toEqual(["a", "b"]);
    state.navSeq += 1;
    state.tab = "results";
    state.selectedKeys = ["chosen"];
    app.ontoolresult!({ structuredContent: { selectedKeys: ["old"], comparison: { cellKeys: ["old"] } } });
    pending[0]!({ structuredContent: { live: { activeEvals: [] } } });
    pending[1]!({ structuredContent: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(state.tab).toBe("results");
    expect(state.selectedKeys).toEqual(["chosen"]);
    expect(state.filterCase).toBe("case-a");
  });
});
