import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalCoordinator } from "@deksden-com/dd-flow-cli";
import { afterEach, describe, expect, it } from "vitest";
import { collectStageEvidence } from "../src/judge.js";
import type { CellEvalArtifact } from "../src/types.js";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Judge coordinator lifecycle evidence", () => {
  it("renders final works table and marks earlier work.failed on recovered works as TRANSIENT — RECOVERED", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-judge-lc-"));
    tmpDirs.push(tmp);
    const runHomeDir = path.join(tmp, "flow-home");
    fs.mkdirSync(runHomeDir, { recursive: true });

    const coordinator = new LocalCoordinator(path.join(runHomeDir, "coordinator.sqlite"));
    let runId = "";
    try {
      const fakeFlow = { name: "sdlc-balanced", version: 1, entry: "plan-review", rootDir: tmp, stages: {} };
      const run = coordinator.registerRun({
        flow: fakeFlow,
        repoRoot: tmp,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Implement feature",
      });
      runId = run.runId;

      const recovered = coordinator.createWork({
        runId,
        slug: "plan-review",
        stageId: "plan-review",
        stageSeq: 1,
        stageDirName: "01-plan-review",
        parentWorkId: null,
        dependsOn: [],
        status: "ready",
        attempt: 1,
        repairRound: 0,
        placement: "local",
        harness: null,
        model: null,
        session: { kind: "fresh" },
        writesCode: false,
        requiresApproval: false,
        approved: false,
        retryable: true,
        skipAgent: false,
        promptPath: null,
        promptInline: null,
        prepareCmd: null,
        verifyCmd: null,
        reduceCmd: null,
        maxRepairs: 2,
        pickupTimeoutMs: 60_000,
        executionTimeoutMs: 60_000,
        baseCommit: run.baseCommit,
        resultCommit: null,
        input: {},
        output: null,
        outcome: null,
        question: null,
        humanAnswer: null,
        error: null,
        hostId: null,
        leaseId: null,
        leaseUntil: null,
      });
      coordinator.recordEvent(runId, recovered.workId, "work.failed", { error: "All reviewers failed" });
      coordinator.recordEvent(runId, null, "run.retry_failed", { count: 1 });
      coordinator.updateWork(runId, recovered.workId, { status: "done", attempt: 2, outcome: "pass" });
      coordinator.recordEvent(runId, recovered.workId, "work.done", { outcome: "pass" });
      coordinator.recordEvent(runId, recovered.workId, "work.reduced", { outcome: "pass" });

      const terminal = coordinator.createWork({
        runId,
        slug: "code",
        stageId: "code",
        stageSeq: 2,
        stageDirName: "02-code",
        parentWorkId: null,
        dependsOn: [],
        status: "ready",
        attempt: 1,
        repairRound: 0,
        placement: "local",
        harness: null,
        model: null,
        session: { kind: "fresh" },
        writesCode: true,
        requiresApproval: false,
        approved: false,
        retryable: true,
        skipAgent: false,
        promptPath: null,
        promptInline: null,
        prepareCmd: null,
        verifyCmd: null,
        reduceCmd: null,
        maxRepairs: 1,
        pickupTimeoutMs: 60_000,
        executionTimeoutMs: 60_000,
        baseCommit: run.baseCommit,
        resultCommit: null,
        input: {},
        output: null,
        outcome: null,
        question: null,
        humanAnswer: null,
        error: null,
        hostId: null,
        leaseId: null,
        leaseUntil: null,
      });
      coordinator.updateWork(runId, terminal.workId, { status: "failed", error: "terminal failure" });
      coordinator.recordEvent(runId, terminal.workId, "work.failed", { error: "terminal failure" });
    } finally {
      coordinator.close();
    }

    const runDir = path.join(runHomeDir, "runs", runId);
    fs.mkdirSync(path.join(runDir, "shared"), { recursive: true });

    const artifact: CellEvalArtifact = {
      cell: {
        id: "test-cell",
        label: "test-cell",
        harness: "mock",
        flowName: "sdlc-balanced",
      },
      caseId: "test-case",
      harness: "mock",
      flowName: "sdlc-balanced",
      runId,
      runHomeDir,
      repoSource: tmp,
      repoCheckoutDir: tmp,
      baseCommit: "0000000000000000000000000000000000000000",
      headCommit: "0000000000000000000000000000000000000000",
      checks: [],
      allChecksPassed: true,
      flowMetrics: {
        runId,
        harness: "mock",
        flowName: "sdlc-balanced",
        runStatus: "completed",
        durationMs: 1000,
        worksTotal: 2,
        worksDone: 1,
        worksFailed: 1,
        repairRounds: 0,
        hitlTurns: 0,
        sessionFallbacks: 0,
        stagesVisited: ["plan-review", "code"],
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          cacheReadTokens: 0,
          totalTokens: 0,
          costUsd: null,
          completeness: "complete",
        },
        usageMissingStages: [],
      },
    };

    const evidence = collectStageEvidence(artifact, "plan-review");
    expect(evidence).toContain("## Coordinator Final Work States (`works` table)");
    expect(evidence).toContain("| 1 | 0001-plan-review | plan-review | done | 2 | 0 | pass |");
    expect(evidence).toContain("work.failed (0001-plan-review) [TRANSIENT — RECOVERED: final work status=done]");
    expect(evidence).toContain("work.reduced (0001-plan-review)");
    expect(evidence).toContain("run.retry_failed (run)");
    expect(evidence).not.toContain("work.failed (0002-code) [TRANSIENT — RECOVERED");
  });

  it("preserves early priority failures/HITL/merge_conflict events ahead of >200 routine work.done events", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-judge-cap-"));
    tmpDirs.push(tmp);
    const runHomeDir = path.join(tmp, "flow-home");
    fs.mkdirSync(runHomeDir, { recursive: true });

    const coordinator = new LocalCoordinator(path.join(runHomeDir, "coordinator.sqlite"));
    let runId = "";
    try {
      const run = coordinator.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "code", rootDir: tmp, stages: {} },
        repoRoot: tmp,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Large fanout",
      });
      runId = run.runId;
      coordinator.recordEvent(runId, "0001-early", "work.waiting_human", { question: "Need decision" });
      coordinator.recordEvent(runId, "0001-early", "work.merge_conflict", { conflicts: ["a.ts"] });
      for (let i = 0; i < 215; i++) {
        coordinator.recordEvent(runId, `w-${i}`, "work.done", { idx: i });
      }
    } finally {
      coordinator.close();
    }

    const runDir = path.join(runHomeDir, "runs", runId);
    fs.mkdirSync(path.join(runDir, "shared"), { recursive: true });
    const artifact: CellEvalArtifact = {
      cell: { id: "c", label: "c", harness: "mock", flowName: "sdlc-balanced" },
      caseId: "case",
      harness: "mock",
      flowName: "sdlc-balanced",
      runId,
      runHomeDir,
      repoSource: tmp,
      repoCheckoutDir: tmp,
      baseCommit: "0000000000000000000000000000000000000000",
      headCommit: "0000000000000000000000000000000000000000",
      checks: [],
      allChecksPassed: true,
      flowMetrics: {
        runId,
        harness: "mock",
        flowName: "sdlc-balanced",
        runStatus: "completed",
        durationMs: 1000,
        worksTotal: 1,
        worksDone: 1,
        worksFailed: 0,
        repairRounds: 0,
        hitlTurns: 1,
        sessionFallbacks: 0,
        stagesVisited: ["code"],
        usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, totalTokens: 0, costUsd: null, completeness: "complete" },
        usageMissingStages: [],
      },
    };
    const evidence = collectStageEvidence(artifact, "code");
    expect(evidence).toContain("work.waiting_human (0001-early)");
    expect(evidence).toContain("work.merge_conflict (0001-early)");
    expect(evidence).toContain("omitted 17 routine event(s) to fit cap (200)");
  });
});
