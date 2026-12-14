import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockHarnessAdapter } from "@deksden-com/dd-harness";
import { afterEach, describe, expect, it } from "vitest";
import { archiveEvalDir, extractEvalArchive } from "../src/archive.js";
import { loadEvalCase, parseMatrixSpec } from "../src/case-loader.js";
import { parseFlags, validateCommandFlags } from "../src/cli.js";
import {
  HostConcurrencyError,
  HostSlotCoordinator,
  inspectHostSlots,
  parseProviderConcurrencySpec,
} from "../src/host-slots.js";
import { inspectEvalStatus, renderStatusReport, writeJobRecord } from "../src/job.js";
import { parseJudgeSpec, rejudgeBatch, rejudgeMatrixEval, resumeMatrixEval, runMatrixEval } from "../src/matrix-runner.js";

const WORKTREE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIBRARY_DIR = fileURLToPath(new URL("../../dd-memorybank", import.meta.url));
const CLI_DIST = path.join(WORKTREE_ROOT, "dist", "cli.js");

const cleanupDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function initTinyRepo(files: Record<string, string>): { dir: string; head: string } {
  const dir = makeTmp("dd-eval-pipe-repo-");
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

function createEvalCaseFixture(): { caseDir: string; repoDir: string; baseCommit: string } {
  const { dir: repoDir, head: baseCommit } = initTinyRepo({
    "package.json": JSON.stringify({ name: "pipe-demo", scripts: { test: "node -e 'process.exit(0)'" } }),
    "README.md": "# Pipe Demo\n",
  });
  const caseDir = makeTmp("dd-eval-pipe-case-");
  fs.writeFileSync(
    path.join(caseDir, "case.yaml"),
    `id: pipe-case
repo: ${repoDir}
base_ref: ${baseCommit}
flow: sdlc-free
stop_after_stage: specify
checks:
  - name: ok-check
    command: "node -e 'process.exit(0)'"
`,
  );
  fs.writeFileSync(path.join(caseDir, "task.md"), "Write concise spec.");
  fs.writeFileSync(
    path.join(caseDir, "assessment.yaml"),
    `case_id: pipe-case
scopes:
  specify:
    outcome:
      - id: clarity
        weight: 1.0
        essential: true
    flow:
      - id: integrity
        weight: 1.0
        essential: true
    golden:
      required_outcomes:
        - id: G-SPEC
          statement: "Writes valid spec."
`,
  );
  return { caseDir, repoDir, baseCommit };
}

function makeSubjectAdapter(name: string, delayMs: number, onFinish?: (t: number) => void) {
  return new MockHarnessAdapter(
    async (req) => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      const workDir = req.env?.DD_FLOW_WORK_DIR;
      if (workDir) {
        fs.mkdirSync(path.join(workDir, "files"), { recursive: true });
        fs.writeFileSync(
          path.join(workDir, "spec.md"),
          `# Spec (${name})\n\n## Goal\nSpec by ${name}.\n\n## Acceptance Criteria\n- Valid.\n`,
        );
        fs.writeFileSync(path.join(workDir, "output.json"), JSON.stringify({ status: "ok" }));
      }
      onFinish?.(Date.now());
      return { output: "ok" };
    },
    { name },
  );
}

function makeJudgeAdapter(
  name: string,
  opts?: {
    delayMs?: number;
    onCall?: (req: { prompt: string; startMs: number }) => void;
    failSecondCell?: boolean;
  },
) {
  let callIdx = 0;
  return new MockHarnessAdapter(
    async (req) => {
      const startMs = Date.now();
      opts?.onCall?.({ prompt: req.prompt, startMs });
      if (req.prompt.includes("Grand Judge")) {
        return { output: "Grand comparison complete." };
      }
      callIdx += 1;
      if (opts?.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts?.failSecondCell && callIdx === 2) {
        return { exitCode: 1, output: "", error: "simulated quota drop" };
      }
      return {
        output: JSON.stringify({
          summary: `Judged by ${name}`,
          outcome_scores: [{ id: "clarity", score: 8.5, evidence: ["spec.md"], rationale: "ok", attribution: "none" }],
          flow_scores: [{ id: "integrity", score: 9.0, evidence: ["output.json"], rationale: "ok", attribution: "none" }],
          golden_coverage: [{ id: "G-SPEC", status: "met", evidence: "spec.md" }],
          critical_defects: [],
        }),
      };
    },
    { name },
  );
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("dd-eval opt-in judging (A2), pipelined judging + cache (B1), live --cells rejudge, and host concurrency", () => {
  it("runs without judging by default (A2), writes execution-summary + events.jsonl, archives cleanly, and validates CLI conflicts", async () => {
    const { caseDir } = createEvalCaseFixture();
    const evalCase = loadEvalCase(caseDir);
    const outDir = makeTmp("dd-eval-nojudge-");
    const slotsFile = path.join(makeTmp("dd-eval-slots-"), "host-slots.json");

    let judgeInvoked = 0;
    const unusedJudge = makeJudgeAdapter("claude", {
      onCall: () => {
        judgeInvoked += 1;
      },
    });

    const report = await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("fast:m1,slow:m2"),
      outDir,
      libraryDir: LIBRARY_DIR,
      hostSlotsFile: slotsFile,
      adapters: {
        fast: makeSubjectAdapter("fast", 5),
        slow: makeSubjectAdapter("slow", 5),
        claude: unusedJudge,
      },
    });

    expect(judgeInvoked).toBe(0);
    expect(report.judgeMode).toBe("none");
    expect(report.judgeHarness).toBe("none");
    expect(report.executionSummary?.cells.length).toBe(2);
    expect(report.executionSummary?.cells.every((c) => c.allChecksPassed)).toBe(true);
    expect(fs.existsSync(path.join(outDir, "report.json"))).toBe(false);
    expect(fs.existsSync(path.join(outDir, "execution-summary.json"))).toBe(true);
    expect(fs.existsSync(path.join(outDir, "execution-summary.md"))).toBe(true);

    const events = fs
      .readFileSync(path.join(outDir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; cellId?: string });
    expect(events.filter((e) => e.type === "cell.completed").map((e) => e.cellId).sort()).toEqual(["fast_m1", "slow_m2"]);
    expect(events.some((e) => e.type === "run.cells_completed")).toBe(true);

    const st = inspectEvalStatus(outDir);
    expect(st.reportReady).toBe(false);
    expect(st.executionSummaryReady).toBe(true);
    expect(renderStatusReport(st)).toContain("execution-summary only");

    const archPath = path.join(makeTmp("dd-eval-nj-arch-"), "nj.tar.zst");
    archiveEvalDir(outDir, { outPath: archPath, pruneRepos: true });
    const unpacked = extractEvalArchive(archPath);
    try {
      expect(fs.existsSync(path.join(unpacked.evalDir, "execution-summary.json"))).toBe(true);
      expect(fs.existsSync(path.join(unpacked.evalDir, "events.jsonl"))).toBe(true);
    } finally {
      unpacked.cleanup();
    }

    // CLI flag validation checks
    expect(() => validateCommandFlags("run", parseFlags(["run", "c", "--matrix", "a", "--no-judge", "--judge-mode", "none"]).flags)).not.toThrow();
    expect(() => validateCommandFlags("rejudge", parseFlags(["rejudge", "dir", "--cells", "a,b", "--force", "--provider-concurrency", "claude:2,codex:1"]).flags)).not.toThrow();

    const failBm = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [CLI_DIST, "run", caseDir, "--matrix", "fast", "--no-judge", "--benchmarks-file", path.join(outDir, "bm.jsonl")],
        { cwd: WORKTREE_ROOT, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.on("close", (code) => resolve({ code, stderr }));
    });
    expect(failBm.code).toBe(1);
    expect(failBm.stderr).toMatch(/--benchmarks-file requires judging/i);
  }, 40_000);

  it("pipelines cell judging while slower cells still execute (pipelined vs after-all)", async () => {
    const { caseDir } = createEvalCaseFixture();
    const evalCase = loadEvalCase(caseDir);

    // 1. Pipelined: fast finishes first and slow waits on deterministic barrier until claude starts judging fast!
    const slotsPipe = path.join(makeTmp("dd-eval-pipe-slots-"), "host-slots.json");
    let releaseSlow!: () => void;
    let fastJudgedBeforeSlowFinished = false;
    let slowCompleted = false;
    const slowBarrier = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const safetyTimer = setTimeout(() => releaseSlow(), 15_000);
    const pipeOut = makeTmp("dd-eval-pipelined-");
    const slowAdapter = new MockHarnessAdapter(
      async (req) => {
        await slowBarrier;
        const workDir = req.env?.DD_FLOW_WORK_DIR;
        if (workDir) {
          fs.mkdirSync(path.join(workDir, "files"), { recursive: true });
          fs.writeFileSync(path.join(workDir, "spec.md"), "# Spec (slow)\n\n## Goal\nSpec by slow.\n\n## Acceptance Criteria\n- Valid.\n");
          fs.writeFileSync(path.join(workDir, "output.json"), JSON.stringify({ status: "ok" }));
        }
        slowCompleted = true;
        return { output: "ok" };
      },
      { name: "slow" },
    );

    try {
      const pipeRep = await runMatrixEval({
        evalCase,
        cells: parseMatrixSpec("fast:m1,slow:m2"),
        outDir: pipeOut,
        libraryDir: LIBRARY_DIR,
        judgeHarness: "claude",
        judgeMode: "pipelined",
        concurrency: 2,
        hostSlotsFile: slotsPipe,
        skipGrandJudge: true,
        adapters: {
          fast: makeSubjectAdapter("fast", 5),
          slow: slowAdapter,
          claude: makeJudgeAdapter("claude", {
            onCall: ({ prompt }) => {
              if (!prompt.includes("Grand Judge") && prompt.includes("Spec (fast)")) {
                fastJudgedBeforeSlowFinished = !slowCompleted;
                releaseSlow();
              }
            },
          }),
        },
      });
      expect(pipeRep.judgeMode).toBe("pipelined");
      expect(pipeRep.cells.length).toBe(2);
      expect(fastJudgedBeforeSlowFinished).toBe(true);
    } finally {
      clearTimeout(safetyTimer);
      releaseSlow();
    }

    const pipeEvents = fs
      .readFileSync(path.join(pipeOut, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; cellId?: string });
    const fastDoneIdx = pipeEvents.findIndex((e) => e.type === "cell.completed" && e.cellId === "fast_m1");
    const fastJudgeIdx = pipeEvents.findIndex((e) => e.type === "judge.cell_started" && e.cellId === "fast_m1");
    const slowDoneIdx = pipeEvents.findIndex((e) => e.type === "cell.completed" && e.cellId === "slow_m2");
    expect(fastDoneIdx).toBeGreaterThanOrEqual(0);
    expect(fastJudgeIdx).toBeGreaterThan(fastDoneIdx);
    expect(slowDoneIdx).toBeGreaterThan(fastJudgeIdx);

    // 2. after-all: judge MUST start strictly AFTER slow cell finishes!
    const slotsAfter = path.join(makeTmp("dd-eval-after-slots-"), "host-slots.json");
    let slowAfterCompleted = false;
    const judgeSeenBeforeSlowAfter: boolean[] = [];
    const afterOut = makeTmp("dd-eval-afterall-");
    await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("fast:m1,slow:m2"),
      outDir: afterOut,
      libraryDir: LIBRARY_DIR,
      judgeHarness: "claude",
      judgeMode: "after-all",
      concurrency: 2,
      hostSlotsFile: slotsAfter,
      skipGrandJudge: true,
      adapters: {
        fast: makeSubjectAdapter("fast", 5),
        slow: makeSubjectAdapter("slow", 40, () => {
          slowAfterCompleted = true;
        }),
        claude: makeJudgeAdapter("claude", {
          onCall: ({ prompt }) => {
            if (!prompt.includes("Grand Judge")) judgeSeenBeforeSlowAfter.push(!slowAfterCompleted);
          },
        }),
      },
    });
    expect(judgeSeenBeforeSlowAfter).toEqual([false, false]);
  }, 40_000);

  it("caches per-cell judgments, skips failed judge turns, honors --force, and supports live --cells rejudge alongside active job.json", async () => {
    const { caseDir } = createEvalCaseFixture();
    const evalCase = loadEvalCase(caseDir);
    const outDir = makeTmp("dd-eval-cache-");
    const slotsFile = path.join(makeTmp("dd-eval-cache-slots-"), "host-slots.json");

    // 1. Run judge-free first
    await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("c1:m1,c2:m2"),
      outDir,
      libraryDir: LIBRARY_DIR,
      hostSlotsFile: slotsFile,
      adapters: {
        c1: makeSubjectAdapter("c1", 5),
        c2: makeSubjectAdapter("c2", 5),
      },
    });

    // Simulate active parent job.json in evalDir while running --cells subset rejudge externally!
    writeJobRecord(outDir, {
      version: 1,
      pid: process.ppid,
      command: "run",
      status: "running",
      outDir,
      logPath: path.join(outDir, "eval.log"),
      args: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    let liveCalls = 0;
    const subsetBatch = await rejudgeBatch({
      targets: [outDir],
      judges: [parseJudgeSpec("claude")],
      cells: ["c1:m1"],
      hostSlotsFile: slotsFile,
      skipGrandJudge: true,
      adapters: {
        claude: makeJudgeAdapter("claude", {
          onCall: () => {
            liveCalls += 1;
          },
        }),
      },
    });
    expect(subsetBatch.succeeded).toBe(1);
    expect(liveCalls).toBe(1);
    expect(subsetBatch.items[0]!.outDir).toContain("rejudge-cells");
    expect(fs.existsSync(path.join(outDir, "report.json"))).toBe(false);
    expect(fs.existsSync(path.join(outDir, "judgments", "claude", "c1_m1.json"))).toBe(true);

    // 2. Full rejudge where c2 simulates a transient judge failure -> c1 hits cache (0 calls), c2 fails (NOT cached!)
    let partialCalls = 0;
    const partialJudge = new MockHarnessAdapter(() => {
      partialCalls += 1;
      return { exitCode: 1, output: "", error: "transient judge outage" };
    }, { name: "claude" });
    const partialRep = await rejudgeMatrixEval({
      evalDir: outDir,
      judgeHarness: "claude",
      hostSlotsFile: slotsFile,
      skipGrandJudge: true,
      adapters: { claude: partialJudge },
    });
    expect(partialRep.cells.find((c) => c.cell.id === "c1_m1")!.combinedScore).toBeGreaterThan(80);
    expect(partialRep.cells.find((c) => c.cell.id === "c2_m2")!.judgments.specify!.judgeFailed).toBe(true);
    // c1 reused cache (0 calls), c2 ran + retried once (2 calls)
    expect(partialCalls).toBe(2);
    expect(fs.existsSync(path.join(outDir, "judgments", "claude", "c2_m2.json"))).toBe(false);

    // 3. Resume / rejudge again after transient outage resolves -> c1 STILL hits cache (0 calls), c2 runs once and caches!
    let recoveryCalls = 0;
    await resumeMatrixEval({
      evalDir: outDir,
      judgeHarness: "claude",
      judgeMode: "after-all",
      hostSlotsFile: slotsFile,
      skipGrandJudge: true,
      adapters: {
        c1: makeSubjectAdapter("c1", 1),
        c2: makeSubjectAdapter("c2", 1),
        claude: makeJudgeAdapter("claude", {
          onCall: ({ prompt }) => {
            if (!prompt.includes("Grand Judge")) recoveryCalls += 1;
          },
        }),
      },
    });
    expect(recoveryCalls).toBe(1);
    expect(fs.existsSync(path.join(outDir, "judgments", "claude", "c2_m2.json"))).toBe(true);

    // 4. --force re-runs BOTH cells
    let forceCalls = 0;
    await rejudgeMatrixEval({
      evalDir: outDir,
      judgeHarness: "claude",
      force: true,
      hostSlotsFile: slotsFile,
      skipGrandJudge: true,
      adapters: {
        claude: makeJudgeAdapter("claude", {
          onCall: () => {
            forceCalls += 1;
          },
        }),
      },
    });
    expect(forceCalls).toBe(2);
  }, 40_000);

  it("enforces per-provider concurrency specs and cross-process host slot limits with clear diagnostics", async () => {
    expect(parseProviderConcurrencySpec("2")).toEqual({ defaultLimit: 2, overrides: {} });
    expect(parseProviderConcurrencySpec("claude:2,codex:1,agy:1")).toEqual({
      defaultLimit: 1,
      overrides: { claude: 2, codex: 1, agy: 1 },
    });
    expect(() => parseProviderConcurrencySpec("codex:0")).toThrow(/positive integer/i);
    expect(() => parseProviderConcurrencySpec("codex:1,codex:2")).toThrow(/Duplicate provider/i);
    expect(() => parseProviderConcurrencySpec("invalid")).toThrow(/expected positive integer or "<provider>:<limit>"/i);

    const slotsFile = path.join(makeTmp("dd-eval-host-slots-"), "host-slots.json");
    // Seed a stale dead PID slot and verify automatic reaping
    fs.mkdirSync(path.dirname(slotsFile), { recursive: true });
    fs.writeFileSync(
      slotsFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        slots: [
          {
            slotId: "dead_slot_1",
            pid: 99999999,
            evalId: "eval_dead",
            evalDir: "/tmp/dead",
            kind: "cell",
            acquiredAt: new Date().toISOString(),
            heartbeatAt: new Date().toISOString(),
          },
        ],
      }),
      "utf8",
    );
    expect(inspectHostSlots(slotsFile).activeCellSlots).toBe(0);

    const coordA = new HostSlotCoordinator({
      evalId: "eval_A",
      evalDir: "/tmp/eval_A",
      hostMaxConcurrency: 2,
      providerLimits: parseProviderConcurrencySpec("claude:2,codex:1"),
      slotsFile,
      pollIntervalMs: 30,
    });
    const coordBNoWait = new HostSlotCoordinator({
      evalId: "eval_B",
      evalDir: "/tmp/eval_B",
      hostMaxConcurrency: 2,
      providerLimits: parseProviderConcurrencySpec("claude:2,codex:1"),
      noWaitHost: true,
      slotsFile,
    });

    try {
      expect(() => coordA.assertRequestedCellConcurrency(3)).toThrow(/exceeds --host-max-concurrency \(2\)/);

      const s1 = await coordA.acquireCellSlot({ cellId: "a1", label: "a1" });
      const s2 = await coordA.acquireCellSlot({ cellId: "a2", label: "a2" });
      await expect(coordBNoWait.acquireCellSlot({ cellId: "b1", label: "b1" })).rejects.toThrow(
        /Host cell concurrency limit reached \(2\/2\).*eval_A.*\/tmp\/eval_A/s,
      );

      // Verify --no-wait-host fails for judge provider saturation too
      const j1 = await coordA.acquireJudgeSlot("codex", { cellId: "a1" });
      await expect(coordBNoWait.acquireJudgeSlot("codex", { cellId: "b1" })).rejects.toThrow(
        /Host judge provider "codex" concurrency limit reached \(1\/1\).*eval_A/s,
      );

      // Verify waiting coordinator unblocks once slot is released
      const waitLogs: string[] = [];
      const coordCWait = new HostSlotCoordinator({
        evalId: "eval_C",
        evalDir: "/tmp/eval_C",
        hostMaxConcurrency: 2,
        slotsFile,
        pollIntervalMs: 25,
        onWaitLog: (m) => waitLogs.push(m),
      });
      try {
        setTimeout(() => {
          void s1.release();
        }, 60);
        const s3 = await coordCWait.acquireCellSlot({ cellId: "c1", label: "c1" });
        expect(waitLogs.some((m) => m.includes("eval_A"))).toBe(true);
        await s3.release();
      } finally {
        await coordCWait.dispose();
      }

      await j1.release();
      await s2.release();
    } finally {
      await coordA.dispose();
      await coordBNoWait.dispose();
    }
    expect(inspectHostSlots(slotsFile).activeCellSlots).toBe(0);
    expect(inspectHostSlots(slotsFile).activeJudgeSlots).toBe(0);

    // Also verify --provider-concurrency "claude:2,codex:1" caps codex=1 while letting claude=2 in rejudgeBatch
    const { caseDir } = createEvalCaseFixture();
    const evalCase = loadEvalCase(caseDir);
    const batchOut = makeTmp("dd-eval-pc-batch-");
    await runMatrixEval({
      evalCase,
      cells: parseMatrixSpec("x1:m1,x2:m2"),
      outDir: batchOut,
      libraryDir: LIBRARY_DIR,
      hostSlotsFile: slotsFile,
      adapters: { x1: makeSubjectAdapter("x1", 2), x2: makeSubjectAdapter("x2", 2) },
    });

    const maxByProv: Record<string, number> = { claude: 0, codex: 0 };
    const curByProv: Record<string, number> = { claude: 0, codex: 0 };
    const mkTrackedJudge = (name: "claude" | "codex") =>
      new MockHarnessAdapter(
        async () => {
          curByProv[name] += 1;
          maxByProv[name] = Math.max(maxByProv[name]!, curByProv[name]!);
          await new Promise((r) => setTimeout(r, 40));
          curByProv[name] -= 1;
          return {
            output: JSON.stringify({
              summary: "ok",
              outcome_scores: [{ id: "clarity", score: 8.5, evidence: ["spec.md"], rationale: "ok", attribution: "none" }],
              flow_scores: [{ id: "integrity", score: 9.0, evidence: ["output.json"], rationale: "ok", attribution: "none" }],
              golden_coverage: [{ id: "G-SPEC", status: "met", evidence: "spec.md" }],
              critical_defects: [],
            }),
          };
        },
        { name },
      );

    await rejudgeBatch({
      targets: [batchOut],
      judges: [parseJudgeSpec("claude"), parseJudgeSpec("codex")],
      providerConcurrency: parseProviderConcurrencySpec("claude:2,codex:1"),
      hostSlotsFile: slotsFile,
      skipGrandJudge: true,
      adapters: {
        claude: mkTrackedJudge("claude"),
        codex: mkTrackedJudge("codex"),
      },
    });
    expect(maxByProv.claude).toBe(2);
    expect(maxByProv.codex).toBe(1);
    expect(() => inspectHostSlots(slotsFile)).not.toThrow();
    expect(() => HostConcurrencyError).toBeDefined();
  }, 40_000);

  it("handles hostWaitTimeoutMs, noWaitHost partial slots, cache/report invalidation, legacy resume config, and --cells errors", async () => {
    const slotsFile = path.join(makeTmp("dd-eval-edge-slots-"), "host-slots.json");
    const holder = new HostSlotCoordinator({
      evalId: "eval_holder",
      evalDir: "/tmp/eval_holder",
      hostMaxConcurrency: 2,
      slotsFile,
    });
    const waiterTimeout = new HostSlotCoordinator({
      evalId: "eval_waiter",
      evalDir: "/tmp/eval_waiter",
      hostMaxConcurrency: 2,
      hostWaitTimeoutMs: 120,
      pollIntervalMs: 30,
      slotsFile,
    });

    try {
      const h1 = await holder.acquireCellSlot({ cellId: "h1" });
      const h2 = await holder.acquireCellSlot({ cellId: "h2" });
      await expect(waiterTimeout.acquireCellSlot({ cellId: "w1" })).rejects.toThrow(/Timed out waiting/i);
      await h2.release();

      // With 1/2 host slots free, a 2-cell run with noWaitHost and omitted concurrency caps workers to 1 and succeeds!
      const { caseDir } = createEvalCaseFixture();
      const evalCase = loadEvalCase(caseDir);
      const partialOut = makeTmp("dd-eval-nowait-cap-");
      const rep = await runMatrixEval({
        evalCase,
        cells: parseMatrixSpec("c1:m1,c2:m2"),
        outDir: partialOut,
        libraryDir: LIBRARY_DIR,
        noWaitHost: true,
        hostMaxConcurrency: 2,
        hostSlotsFile: slotsFile,
        adapters: { c1: makeSubjectAdapter("c1", 2), c2: makeSubjectAdapter("c2", 2) },
      });
      expect(rep.cells.length).toBe(2);
      await h1.release();

      // Upgrade judge-free run with claude@low -> resume with claude@xhigh must invalidate report + cache!
      let judgeCalls = 0;
      const effJudge = makeJudgeAdapter("claude", {
        onCall: ({ prompt }) => {
          if (!prompt.includes("Grand Judge")) judgeCalls += 1;
        },
      });
      await resumeMatrixEval({
        evalDir: partialOut,
        judgeHarness: "claude",
        judgeEffort: "low",
        hostSlotsFile: slotsFile,
        skipGrandJudge: true,
        adapters: { c1: makeSubjectAdapter("c1", 1), c2: makeSubjectAdapter("c2", 1), claude: effJudge },
      });
      expect(judgeCalls).toBe(2);

      await resumeMatrixEval({
        evalDir: partialOut,
        judgeHarness: "claude",
        judgeEffort: "xhigh",
        hostSlotsFile: slotsFile,
        skipGrandJudge: true,
        adapters: { c1: makeSubjectAdapter("c1", 1), c2: makeSubjectAdapter("c2", 1), claude: effJudge },
      });
      expect(judgeCalls).toBe(4);

      // Legacy numeric providerConcurrency in eval-state.json does not throw TypeError on resume
      const statePath = path.join(partialOut, "eval-state.json");
      const saved = JSON.parse(fs.readFileSync(statePath, "utf8")) as { runConfig?: Record<string, unknown> };
      saved.runConfig = { ...(saved.runConfig ?? {}), providerConcurrency: 2 };
      fs.writeFileSync(statePath, JSON.stringify(saved, null, 2), "utf8");
      const resumedLegacy = await resumeMatrixEval({
        evalDir: partialOut,
        hostSlotsFile: slotsFile,
        skipGrandJudge: true,
        adapters: { c1: makeSubjectAdapter("c1", 1), c2: makeSubjectAdapter("c2", 1), claude: effJudge },
      });
      expect(resumedLegacy.report.cells.length).toBe(2);
      expect(judgeCalls).toBe(4); // cleanly reused cached report!

      // --cells unknown ID rejects clearly
      await expect(
        rejudgeMatrixEval({
          evalDir: partialOut,
          judgeHarness: "claude",
          cells: ["nonexistent_cell"],
          hostSlotsFile: slotsFile,
          skipGrandJudge: true,
          adapters: { claude: effJudge },
        }),
      ).rejects.toThrow(/not found in eval-state\.json/);

      // --force delete-before-rejudge ensures failed --force doesn't leave old cache intact
      expect(fs.existsSync(path.join(partialOut, "judgments", "claude_xhigh", "c1_m1.json"))).toBe(true);
      await rejudgeMatrixEval({
        evalDir: partialOut,
        judgeHarness: "claude",
        effort: "xhigh",
        cells: ["c1_m1"],
        force: true,
        hostSlotsFile: slotsFile,
        skipGrandJudge: true,
        adapters: { claude: new MockHarnessAdapter(() => ({ exitCode: 1, output: "", error: "boom" }), { name: "claude" }) },
      });
      expect(fs.existsSync(path.join(partialOut, "judgments", "claude_xhigh", "c1_m1.json"))).toBe(false);
    } finally {
      await waiterTimeout.dispose();
      await holder.dispose();
    }
  }, 40_000);
});
