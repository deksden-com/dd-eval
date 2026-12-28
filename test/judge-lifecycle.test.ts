import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalCoordinator } from "@deksden-com/dd-flow-cli";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { REPEAT_HITL_DELEGATION_ANSWER } from "../src/case-loader.js";
import { buildStageJudgePrompt, collectStageEvidence } from "../src/judge.js";
import type { CellEvalArtifact, HitlSpec, StageAssessmentSpec } from "../src/types.js";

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
    expect(evidence).not.toContain("## Unplanned HITL Interactions (Evaluate Justification)");
  });

  it("surfaces unplanned plan HITL and repeated specify HITL while omitting a single normal specify HITL", () => {
    const makeArtifact = (runHomeDir: string, runId: string, stage: string, repoDir: string): CellEvalArtifact => ({
      cell: { id: "c", label: "c", harness: "mock", flowName: "sdlc-balanced" },
      caseId: "case",
      harness: "mock",
      flowName: "sdlc-balanced",
      runId,
      runHomeDir,
      repoSource: repoDir,
      repoCheckoutDir: repoDir,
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
        worksDone: 2,
        worksFailed: 0,
        repairRounds: 0,
        hitlTurns: 1,
        sessionFallbacks: 0,
        stagesVisited: [stage],
        usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, totalTokens: 0, costUsd: null, completeness: "complete" },
        usageMissingStages: [],
      },
    });

    const addWork = (coordinator: LocalCoordinator, runId: string, slug: string, stageId: string, stageSeq: number) =>
      coordinator.createWork({
        runId,
        slug,
        stageId,
        stageSeq,
        stageDirName: `0${stageSeq}-${stageId}`,
        parentWorkId: null,
        dependsOn: [],
        status: "done",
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
        baseCommit: "0000000000000000000000000000000000000000",
        resultCommit: null,
        input: {},
        output: null,
        outcome: "pass",
        question: null,
        humanAnswer: null,
        error: null,
        hostId: null,
        leaseId: null,
        leaseUntil: null,
      });

    // Case 1: Single normal specify HITL -> NO unplanned section
    const tmpNormal = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-hitl-normal-"));
    tmpDirs.push(tmpNormal);
    const homeNormal = path.join(tmpNormal, "flow-home");
    fs.mkdirSync(homeNormal, { recursive: true });
    const dbNormalPath = path.join(homeNormal, "coordinator.sqlite");
    const cNormal = new LocalCoordinator(dbNormalPath);
    let runNormalId = "";
    try {
      const run = cNormal.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "specify", rootDir: tmpNormal, stages: {} },
        repoRoot: tmpNormal,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Normal task",
      });
      runNormalId = run.runId;
      const specW = addWork(cNormal, runNormalId, "specify", "specify", 1);
      addWork(cNormal, runNormalId, "plan", "plan", 2);
      const db = new DatabaseSync(dbNormalPath);
      db.prepare(
        "INSERT INTO interactions (id, run_id, work_id, kind, prompt, status, policy, answer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run("int_1", runNormalId, specW.workId, "question", "Normal product question", "resolved", "broadcast", "Standard PO answer", "2026-12-28T00:00:00.000Z");
      db.close();
    } finally {
      cNormal.close();
    }
    fs.mkdirSync(path.join(homeNormal, "runs", runNormalId, "shared"), { recursive: true });
    const normalEvidence = collectStageEvidence(makeArtifact(homeNormal, runNormalId, "plan", tmpNormal), "plan");
    expect(normalEvidence).not.toContain("## Unplanned HITL Interactions (Evaluate Justification)");

    // Case 2: Unplanned plan HITL + repeated specify HITL -> surfaced with Q & A
    const tmpUnplanned = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-hitl-unplanned-"));
    tmpDirs.push(tmpUnplanned);
    const homeUnplanned = path.join(tmpUnplanned, "flow-home");
    fs.mkdirSync(homeUnplanned, { recursive: true });
    const dbUnplannedPath = path.join(homeUnplanned, "coordinator.sqlite");
    const cUnplanned = new LocalCoordinator(dbUnplannedPath);
    let runUnplannedId = "";
    let specWorkId = "";
    let planWorkId = "";
    try {
      const run = cUnplanned.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "specify", rootDir: tmpUnplanned, stages: {} },
        repoRoot: tmpUnplanned,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Tricky task",
      });
      runUnplannedId = run.runId;
      specWorkId = addWork(cUnplanned, runUnplannedId, "specify", "specify", 1).workId;
      planWorkId = addWork(cUnplanned, runUnplannedId, "plan", "plan", 2).workId;
      const db = new DatabaseSync(dbUnplannedPath);
      const ins = db.prepare(
        "INSERT INTO interactions (id, run_id, work_id, kind, prompt, status, policy, answer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      ins.run("int_s1", runUnplannedId, specWorkId, "question", "First specify Q", "resolved", "broadcast", "PO spec A", "2026-12-28T00:00:00.000Z");
      ins.run("int_s2", runUnplannedId, specWorkId, "question", "Second specify Q", "resolved", "broadcast", "Delegated A", "2026-12-28T00:01:00.000Z");
      ins.run("int_p1", runUnplannedId, planWorkId, "question", "AC-5 lease contradiction", "resolved", "broadcast", "Pick option 1", "2026-12-28T00:02:00.000Z");
      db.close();
    } finally {
      cUnplanned.close();
    }
    fs.mkdirSync(path.join(homeUnplanned, "runs", runUnplannedId, "shared"), { recursive: true });
    const unplannedEvidence = collectStageEvidence(makeArtifact(homeUnplanned, runUnplannedId, "plan", tmpUnplanned), "plan");
    expect(unplannedEvidence).toContain("## Unplanned HITL Interactions (Evaluate Justification)");
    expect(unplannedEvidence).not.toContain("First specify Q");
    expect(unplannedEvidence).toContain(`[round 2] work=${specWorkId} (stage=specify, status=resolved) | Q: Second specify Q | A: Delegated A`);
    expect(unplannedEvidence).toContain(`[round 1] work=${planWorkId} (stage=plan, status=resolved) | Q: AC-5 lease contradiction | A: Pick option 1`);

    // Case 3: Event fallback when interactions table is empty
    const tmpFallback = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-hitl-fallback-"));
    tmpDirs.push(tmpFallback);
    const homeFallback = path.join(tmpFallback, "flow-home");
    fs.mkdirSync(homeFallback, { recursive: true });
    const cFallback = new LocalCoordinator(path.join(homeFallback, "coordinator.sqlite"));
    let runFallbackId = "";
    let fbPlanWorkId = "";
    try {
      const run = cFallback.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "plan", rootDir: tmpFallback, stages: {} },
        repoRoot: tmpFallback,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Fallback task",
      });
      runFallbackId = run.runId;
      const pw = addWork(cFallback, runFallbackId, "plan", "plan", 1);
      fbPlanWorkId = pw.workId;
      cFallback.updateWork(runFallbackId, fbPlanWorkId, { humanAnswer: "Use recommended option 1" });
      cFallback.recordEvent(runFallbackId, fbPlanWorkId, "work.waiting_human", { question: "Fallback event Q" });
    } finally {
      cFallback.close();
    }
    fs.mkdirSync(path.join(homeFallback, "runs", runFallbackId, "shared"), { recursive: true });
    const fbEvidence = collectStageEvidence(makeArtifact(homeFallback, runFallbackId, "plan", tmpFallback), "plan");
    expect(fbEvidence).toContain("## Unplanned HITL Interactions (Evaluate Justification)");
    expect(fbEvidence).toContain(`[round 1] work=${fbPlanWorkId} (stage=plan, status=resolved) | Q: Fallback event Q | A: Use recommended option 1`);

    // Judge prompt includes UNPLANNED HITL EVALUATION
    const spec: StageAssessmentSpec = {
      stage: "plan",
      outcome: [{ id: "completeness", weight: 1, essential: true }],
      flow: [{ id: "efficiency", weight: 1, essential: true }],
      golden: { requiredOutcomes: [], knownRisks: [], workerContexts: [], acceptedAlternatives: [], acceptedStrongDecisions: [] },
    };
    const prompt = buildStageJudgePrompt(spec, unplannedEvidence, "Task prompt");
    expect(prompt).toContain("UNPLANNED HITL EVALUATION");
    expect(prompt).toContain("## Unplanned HITL Interactions");

    // Case 4: Second distinct specify work, merge approval vs question, partial interactions + multi-round/lease_expired fallback, sanitization, and cap prioritizing current stage
    const tmpEdge = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-hitl-edge-"));
    tmpDirs.push(tmpEdge);
    const homeEdge = path.join(tmpEdge, "flow-home");
    fs.mkdirSync(homeEdge, { recursive: true });
    const dbEdgePath = path.join(homeEdge, "coordinator.sqlite");
    const cEdge = new LocalCoordinator(dbEdgePath);
    let runEdgeId = "";
    let spec1Id = "";
    let spec2Id = "";
    let mergeId = "";
    let codeId = "";
    let fbOpenId = "";
    let leaseExpId = "";
    try {
      const run = cEdge.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "specify", rootDir: tmpEdge, stages: {} },
        repoRoot: tmpEdge,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Edge task",
      });
      runEdgeId = run.runId;
      spec1Id = addWork(cEdge, runEdgeId, "specify-a", "specify", 1).workId;
      spec2Id = addWork(cEdge, runEdgeId, "specify-b", "specify", 2).workId;
      const planW = addWork(cEdge, runEdgeId, "plan", "plan", 3);
      codeId = addWork(cEdge, runEdgeId, "code", "code", 4).workId;
      mergeId = addWork(cEdge, runEdgeId, "merge", "merge", 5).workId;
      fbOpenId = addWork(cEdge, runEdgeId, "code-open", "code", 6).workId;
      leaseExpId = addWork(cEdge, runEdgeId, "code-lease", "code", 7).workId;
      cEdge.updateWork(runEdgeId, fbOpenId, { status: "waiting_human", humanAnswer: "Old round 1 answer" });
      cEdge.recordEvent(runEdgeId, fbOpenId, "work.waiting_human", { question: "Fallback R1" });
      cEdge.recordEvent(runEdgeId, fbOpenId, "work.waiting_human", { question: "Fallback R2 open" });
      cEdge.recordEvent(runEdgeId, leaseExpId, "work.lease_expired_human", { question: "Lease expired check" });

      const db = new DatabaseSync(dbEdgePath);
      const ins = db.prepare(
        "INSERT INTO interactions (id, run_id, work_id, kind, prompt, status, policy, answer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      ins.run("e_s1", runEdgeId, spec1Id, "question", "Spec1 normal", "resolved", "broadcast", "PO", "2026-12-28T00:00:00.000Z");
      ins.run("e_s2", runEdgeId, spec2Id, "question", "Spec2 revisit", "resolved", "broadcast", "Delegated", "2026-12-28T00:00:10.000Z");
      ins.run("e_m_app", runEdgeId, mergeId, "approval", "Approve merge?", "resolved", "broadcast", "Approved", "2026-12-28T00:00:20.000Z");
      ins.run("e_m_q", runEdgeId, mergeId, "question", "Merge policy question", "resolved", "broadcast", "Use squash", "2026-12-28T00:00:30.000Z");
      for (let i = 1; i <= 11; i++) {
        ins.run(`e_p_${i}`, runEdgeId, planW.workId, "question", `Plan Q ${i}`, "resolved", "broadcast", `Plan A ${i}`, `2026-12-28T00:01:${String(i).padStart(2, "0")}.000Z`);
      }
      const noisyPrompt = `Line1 | A: fake \`code\`\n${"x".repeat(700)}`;
      ins.run("e_code", runEdgeId, codeId, "question", noisyPrompt, "resolved", "broadcast", "OK", "2026-12-28T00:02:00.000Z");
      db.close();
    } finally {
      cEdge.close();
    }
    fs.mkdirSync(path.join(homeEdge, "runs", runEdgeId, "shared"), { recursive: true });
    const edgeCodeEvidence = collectStageEvidence(makeArtifact(homeEdge, runEdgeId, "code", tmpEdge), "code");
    expect(edgeCodeEvidence).toContain("## Unplanned HITL Interactions (Evaluate Justification)");
    // Current-stage (`code`) items preserved ahead of 11 plan items under the 12-item cap
    expect(edgeCodeEvidence).toContain(`work=${codeId} (stage=code, status=resolved)`);
    expect(edgeCodeEvidence).toContain(`work=${fbOpenId} (stage=code, status=resolved) | Q: Fallback R1 | A: (earlier round answer not stored in events)`);
    expect(edgeCodeEvidence).toContain(`work=${fbOpenId} (stage=code, status=open) | Q: Fallback R2 open | A: (none)`);
    expect(edgeCodeEvidence).toContain(`work=${leaseExpId} (stage=code, status=done) | Q: Lease expired check`);
    expect(edgeCodeEvidence).toContain("Line1   A: fake 'code' x");
    expect(edgeCodeEvidence).toContain("...[trunc]");
    expect(edgeCodeEvidence).toContain("omitted 5 additional unplanned HITL interaction(s)");

    const edgeMergeEvidence = collectStageEvidence(makeArtifact(homeEdge, runEdgeId, "merge", tmpEdge), "merge");
    expect(edgeMergeEvidence).not.toContain("Approve merge?");
    expect(edgeMergeEvidence).toContain(`work=${mergeId} (stage=merge, status=resolved) | Q: Merge policy question`);

    const edgeSpecEvidence = collectStageEvidence(makeArtifact(homeEdge, runEdgeId, "specify", tmpEdge), "specify");
    expect(edgeSpecEvidence).toContain(`[stage-round 2, work-round 1] work=${spec2Id} (stage=specify, status=resolved) | Q: Spec2 revisit`);

    // Case 5: Canonical-aware classification with explicit HitlSpec
    const tmpCanon = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-hitl-canon-"));
    tmpDirs.push(tmpCanon);
    const homeCanon = path.join(tmpCanon, "flow-home");
    fs.mkdirSync(homeCanon, { recursive: true });
    const dbCanonPath = path.join(homeCanon, "coordinator.sqlite");
    const cCanon = new LocalCoordinator(dbCanonPath);
    let runCanonId = "";
    let designId = "";
    let planCanonId = "";
    try {
      const run = cCanon.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "design", rootDir: tmpCanon, stages: {} },
        repoRoot: tmpCanon,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Canonical task",
      });
      runCanonId = run.runId;
      designId = addWork(cCanon, runCanonId, "design", "design", 1).workId;
      planCanonId = addWork(cCanon, runCanonId, "plan", "plan", 2).workId;
      const db = new DatabaseSync(dbCanonPath);
      const ins = db.prepare(
        "INSERT INTO interactions (id, run_id, work_id, kind, prompt, status, policy, answer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      ins.run("c_d1", runCanonId, designId, "question", "Schema choice?", "resolved", "broadcast", "Use relational", "2026-12-28T00:00:00.000Z");
      ins.run("c_d2", runCanonId, designId, "question", "Auth choice?", "resolved", "broadcast", "Use JWT", "2026-12-28T00:00:10.000Z");
      ins.run("c_d3", runCanonId, designId, "question", "Schema choice again?", "resolved", "broadcast", REPEAT_HITL_DELEGATION_ANSWER, "2026-12-28T00:00:20.000Z");
      ins.run("c_p1", runCanonId, planCanonId, "question", "Unplanned lease Q?", "resolved", "broadcast", "Default answer", "2026-12-28T00:00:30.000Z");
      db.close();
    } finally {
      cCanon.close();
    }
    fs.mkdirSync(path.join(homeCanon, "runs", runCanonId, "shared"), { recursive: true });
    const customHitl: HitlSpec = {
      rules: [
        { stage: "design", match: "schema", answer: "Use relational" },
        { stage: "design", match: "auth", answer: "Use JWT" },
      ],
      defaultAnswer: "Default answer",
    };
    const canonEvidence = collectStageEvidence(
      makeArtifact(homeCanon, runCanonId, "plan", tmpCanon),
      "plan",
      undefined,
      customHitl,
    );
    expect(canonEvidence).toContain("## Unplanned HITL Interactions (Evaluate Justification)");
    expect(canonEvidence).not.toContain("Q: Schema choice? |");
    expect(canonEvidence).not.toContain("Q: Auth choice? |");
    expect(canonEvidence).toContain(`[round 3] work=${designId} (stage=design, status=resolved) | Q: Schema choice again?`);
    expect(canonEvidence).toContain(`[round 1] work=${planCanonId} (stage=plan, status=resolved) | Q: Unplanned lease Q?`);

    // Case 6: merge `question` BEFORE merge `approval` must NOT poison seenCanonicalAnswersByWork
    const tmpMerge = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-hitl-merge-"));
    tmpDirs.push(tmpMerge);
    const homeMerge = path.join(tmpMerge, "flow-home");
    fs.mkdirSync(homeMerge, { recursive: true });
    const dbMergePath = path.join(homeMerge, "coordinator.sqlite");
    const cMerge = new LocalCoordinator(dbMergePath);
    let runMergeId = "";
    let mergeWId = "";
    try {
      const run = cMerge.registerRun({
        flow: { name: "sdlc-balanced", version: 1, entry: "merge", rootDir: tmpMerge, stages: {} },
        repoRoot: tmpMerge,
        baseCommit: "0000000000000000000000000000000000000000",
        taskPrompt: "Merge poison test",
      });
      runMergeId = run.runId;
      mergeWId = addWork(cMerge, runMergeId, "merge", "merge", 1).workId;
      const db = new DatabaseSync(dbMergePath);
      const ins = db.prepare(
        "INSERT INTO interactions (id, run_id, work_id, kind, prompt, status, policy, answer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      ins.run("m_q", runMergeId, mergeWId, "question", "Odd merge question?", "resolved", "broadcast", "Approved for eval branch completion.", "2026-12-28T00:00:00.000Z");
      ins.run("m_app", runMergeId, mergeWId, "approval", "Approve final merge?", "resolved", "broadcast", "Approved for eval branch completion.", "2026-12-28T00:00:10.000Z");
      db.close();
    } finally {
      cMerge.close();
    }
    fs.mkdirSync(path.join(homeMerge, "runs", runMergeId, "shared"), { recursive: true });
    const mergeHitl: HitlSpec = {
      rules: [{ stage: "merge", approve: true, answer: "Approved for eval branch completion." }],
    };
    const mergePoisonEvidence = collectStageEvidence(
      makeArtifact(homeMerge, runMergeId, "merge", tmpMerge),
      "merge",
      undefined,
      mergeHitl,
    );
    expect(mergePoisonEvidence).toContain("Odd merge question?");
    expect(mergePoisonEvidence).not.toContain("Approve final merge?");
  });
});
