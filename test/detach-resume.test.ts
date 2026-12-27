import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { MockHarnessAdapter } from "@deksden-com/dd-harness";
import { afterEach, describe, expect, it } from "vitest";
import { loadEvalCase, parseMatrixSpec } from "../src/case-loader.js";
import { parseFlags, resolveShouldDetach, validateCommandFlags } from "../src/cli.js";
import {
  assertNoActiveJob,
  inspectEvalStatus,
  renderStatusReport,
  spawnDetachedEval,
  stripDetachedControlFlags,
  writeJobRecord,
} from "../src/job.js";
import { resumeMatrixEval, runMatrixEval, type SavedEvalState } from "../src/matrix-runner.js";

const LIBRARY_DIR = fileURLToPath(new URL("../../dd-memorybank", import.meta.url));
const cleanupDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function initMinimalRepo(files: Record<string, string>): string {
  const dir = makeTmp("dd-eval-dr-repo-");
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
  return dir;
}

function makeMinimalEvalCase(caseDir: string, repoDir: string): void {
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(
    path.join(caseDir, "case.yaml"),
    `id: dr-test-case
title: "Detach & Resume test"
tier: L1
complexity: 1
repo: ${JSON.stringify(repoDir)}
base_ref: main
flow: sdlc-free
stop_after_stage: specify
checks: []
`,
    "utf8",
  );
  fs.writeFileSync(path.join(caseDir, "task.md"), "# Implement simple change\nAdd feature X cleanly.\n", "utf8");
  fs.writeFileSync(
    path.join(caseDir, "assessment.yaml"),
    `case_id: dr-test-case
scopes:
  specify:
    outcome:
      - id: clarity
        weight: 1.0
        essential: true
        description: "Clear spec"
    flow:
      - id: evidence
        weight: 1.0
        essential: true
        description: "Valid artifacts"
`,
    "utf8",
  );
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("dd-eval --detach, incremental checkpoints, status, and resume", () => {
  it("validates --detach, status, and resume CLI flags cleanly", () => {
    const { positional, flags } = parseFlags(["resume", "results/eval-1", "--detach", "--json"]);
    expect(positional).toEqual(["resume", "results/eval-1"]);
    expect(flags.detach).toBe(true);
    expect(flags.json).toBe(true);
    expect(() => validateCommandFlags("resume", flags)).not.toThrow();

    const stFlags = parseFlags(["status", "results/eval-1", "--json"]);
    expect(() => validateCommandFlags("status", stFlags.flags)).not.toThrow();

    expect(stripDetachedControlFlags(["run", "cases/x", "--detach", "--no-detach", "--detach=false", "--json=true", "--out", "dir"])).toEqual([
      "run",
      "cases/x",
      "--out",
      "dir",
    ]);

    expect(resolveShouldDetach({})).toBe(true);
    expect(resolveShouldDetach({ detach: true })).toBe(true);
    expect(resolveShouldDetach({ "no-detach": true })).toBe(false);
    expect(resolveShouldDetach({ detach: false })).toBe(false);
    expect(() => resolveShouldDetach({ detach: true, "no-detach": true })).toThrow(/Cannot combine --detach with --no-detach/);

    for (const cmd of ["run", "resume", "rejudge", "audit"]) {
      const noDetach = parseFlags([cmd, "target", "--no-detach"]);
      expect(() => validateCommandFlags(cmd, noDetach.flags)).not.toThrow();
    }
    const auditDetach = parseFlags(["audit", "target", "--detach"]);
    expect(() => validateCommandFlags("audit", auditDetach.flags)).not.toThrow();
  });

  it("spawns a detached eval process cleanly, guards active PID lock, and inspects status including dead PID reconciliation", async () => {
    const outDir = makeTmp("dd-eval-job-out-");
    const dummyScript = path.join(makeTmp("dd-eval-job-script-"), "child.mjs");
    fs.writeFileSync(
      dummyScript,
      `console.log("detached child ran", process.argv.slice(2).join(" "), "CHILD=" + process.env.DD_EVAL_DETACHED_CHILD);`,
      "utf8",
    );

    const job = await spawnDetachedEval({
      cliEntryPath: dummyScript,
      rawArgs: ["run", "cases/x", "--detach", "--json"],
      outDir,
      command: "run",
    });
    expect(job.pid).toBeGreaterThan(0);
    expect(job.status).toBe("running");
    expect(job.args).toContain("--out");

    // Active PID lock blocks duplicate launch while another live process PID (ppid) holds the dir
    writeJobRecord(outDir, { ...job, pid: process.ppid });
    expect(() => assertNoActiveJob(outDir)).toThrow(/already running/);

    // Reconcile dead PID -> "interrupted" in inspectEvalStatus
    writeJobRecord(outDir, { ...job, pid: 99999999 });
    await new Promise((r) => setTimeout(r, 150));
    const status = inspectEvalStatus(outDir);
    expect(status.evalStatus).toBe("interrupted");
    expect(status.job?.status).toBe("interrupted");
    const text = renderStatusReport(status);
    expect(text).toContain("Status: interrupted");
  });

  it("writes incremental eval-state checkpoints and resumes an interrupted cell without re-running completed cells", async () => {
    const repoDir = initMinimalRepo({
      "package.json": JSON.stringify({ name: "mini", scripts: { test: "node -e 'process.exit(0)'" } }),
    });
    const caseDir = path.join(makeTmp("dd-eval-dr-case-"), "dr-case");
    makeMinimalEvalCase(caseDir, repoDir);
    const evalCase = loadEvalCase(caseDir);
    const outDir = makeTmp("dd-eval-dr-out-");

    let specifyCallsA = 0;
    let specifyCallsB = 0;
    let allowCellBToPass = false;

    const makeMockAdapter = () =>
      new MockHarnessAdapter((req) => {
        if (
          req.prompt.includes("investigative evaluation Judge") ||
          req.prompt.includes("Grand Judge")
        ) {
          return {
            output: JSON.stringify({
              summary: "Good",
              winner: "mock",
              rationale: "Clean",
              outcome_scores: [{ id: "clarity", score: 8, evidence: ["spec.md"], rationale: "ok", attribution: "none" }],
              flow_scores: [{ id: "evidence", score: 8, evidence: ["output.json"], rationale: "ok", attribution: "none" }],
              golden_coverage: [],
              defects: [],
            }),
          };
        }
        const isCellB = req.cwd.includes(cells[1]!.id);
        if (req.prompt.includes("<output_contract>")) {
          if (!isCellB) specifyCallsA += 1;
          else specifyCallsB += 1;

          if (isCellB && !allowCellBToPass) {
            return { exitCode: 1, output: "", error: "simulated provider drop" };
          }
          const workFilesMatch = req.prompt.match(/Write produced artifact files into:\s*(.+)/);
          const workOutMatch = req.prompt.match(/Write structured result JSON to:\s*(.+)/);
          const filesDir = workFilesMatch?.[1]?.trim();
          const outJsonPath = workOutMatch?.[1]?.trim();
          if (filesDir) {
            fs.mkdirSync(filesDir, { recursive: true });
            fs.writeFileSync(
              path.join(filesDir, "spec.md"),
              "# Spec\n\n## Goal & Non-Goals\nAdd X.\n\n## Method Applicability\nbaseline_only\n\n## Acceptance Criteria\n- AC1\n",
              "utf8",
            );
            fs.writeFileSync(
              path.join(filesDir, "plan.md"),
              "# Plan\n\n## Phase 0: Reflection\nSimple direct plan.\n",
              "utf8",
            );
            fs.writeFileSync(
              path.join(filesDir, "plan.json"),
              JSON.stringify({
                summary: "Plan X",
                tasks: [{ id: "t1", title: "T1", description: "D1", files: ["package.json"], verify_cmd: "npm test" }],
              }),
              "utf8",
            );
          }
          if (outJsonPath) {
            fs.writeFileSync(outJsonPath, JSON.stringify({ status: "ok", summary: "done" }), "utf8");
          }
          return { exitCode: 0, output: "ok" };
        }
        return { exitCode: 0, output: "ok" };
      });

    const cells = parseMatrixSpec("mock:model-a,mock:model-b");
    const adapter = makeMockAdapter();

    // First run: cell A succeeds; cell B fails mid-specify after exhausting FlowEngine repairs -> checkpointed
    const firstReport = await runMatrixEval({
      evalCase,
      cells,
      outDir,
      libraryDir: LIBRARY_DIR,
      judgeHarness: "mock",
      concurrency: 1,
      skipGrandJudge: true,
      adapters: { mock: adapter },
    });
    expect(firstReport.cells).toHaveLength(2);
    expect(specifyCallsA).toBe(1);
    expect(specifyCallsB).toBeGreaterThanOrEqual(1);

    const savedBeforeResume = JSON.parse(
      fs.readFileSync(path.join(outDir, "eval-state.json"), "utf8"),
    ) as SavedEvalState;
    expect(savedBeforeResume.status).toBe("failed");
    expect(savedBeforeResume.expectedCells).toHaveLength(2);
    expect(savedBeforeResume.artifacts).toHaveLength(2);

    // Force cell B's SQLite work updated_at back 1 hour and shrink execution_timeout_ms to prove resume
    // resets stale pickup timestamps AND upgrades stale timeouts from flow.yaml
    const cellBDb = path.join(outDir, "cells", cells[1]!.id, "flow-home", "coordinator.sqlite");
    const db = new DatabaseSync(cellBDb);
    const staleIso = new Date(Date.now() - 3_600_000).toISOString();
    db.prepare("UPDATE works SET updated_at = ?, execution_timeout_ms = 60000 WHERE status = 'failed'").run(staleIso);
    db.prepare("UPDATE works SET updated_at = ?").run(staleIso);
    db.close();

    // Resume: cell A MUST NOT re-run; cell B resets stale work, syncs raised timeout, and finishes cleanly!
    allowCellBToPass = true;
    const callsABeforeResume = specifyCallsA;
    const resumed = await resumeMatrixEval({
      evalDir: outDir,
      libraryDir: LIBRARY_DIR,
      judgeHarness: "mock",
      skipGrandJudge: true,
      adapters: { mock: adapter },
    });
    const dbAfter = new DatabaseSync(cellBDb, { readOnly: true });
    const specifyTimeoutAfter = (
      dbAfter
        .prepare("SELECT execution_timeout_ms FROM works WHERE stage_id = 'specify' ORDER BY seq DESC LIMIT 1")
        .get() as {
        execution_timeout_ms: number;
      }
    ).execution_timeout_ms;
    dbAfter.close();
    expect(specifyTimeoutAfter).toBe(3_600_000);
    expect(specifyCallsA).toBe(callsABeforeResume);
    expect(resumed.report.cells.every((c) => c.flowMetrics.runStatus === "completed"), JSON.stringify(resumed.report.cells, null, 2)).toBe(true);

    const savedAfterResume = JSON.parse(
      fs.readFileSync(path.join(outDir, "eval-state.json"), "utf8"),
    ) as SavedEvalState;
    expect(savedAfterResume.status).toBe("completed");
    expect(savedAfterResume.createdAt).toBe(savedBeforeResume.createdAt);

    // Verify status reporting during running job vs interrupted job vs completed report
    const jobRunningDir = makeTmp("dd-eval-status-prec-");
    fs.writeFileSync(
      path.join(jobRunningDir, "eval-state.json"),
      JSON.stringify({ status: "completed", evalId: "ev1", caseId: "c1", artifacts: [] }),
      "utf8",
    );
    fs.writeFileSync(path.join(jobRunningDir, "report.json"), "{}", "utf8");
    writeJobRecord(jobRunningDir, {
      version: 1,
      pid: process.ppid,
      command: "rejudge",
      status: "running",
      outDir: jobRunningDir,
      logPath: path.join(jobRunningDir, "eval.log"),
      args: ["rejudge"],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(inspectEvalStatus(jobRunningDir).evalStatus).toBe("running");

    writeJobRecord(jobRunningDir, {
      version: 1,
      pid: 99999999,
      command: "rejudge",
      status: "running",
      outDir: jobRunningDir,
      logPath: path.join(jobRunningDir, "eval.log"),
      args: ["rejudge"],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(inspectEvalStatus(jobRunningDir).evalStatus).toBe("interrupted");
  }, 60_000);
});
