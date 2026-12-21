import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockHarnessAdapter, loadHarnessProfiles } from "@deksden-com/dd-harness";
import { afterEach, describe, expect, it } from "vitest";
import { archiveEvalDir, buildBenchmarkEntries, recordBenchmarkEntries, recordBenchmarkEntriesAsync } from "../src/archive.js";
import { loadAssessmentFile } from "../src/case-loader.js";
import { parseFlags, validateCommandFlags } from "../src/cli.js";
import { resolveFlowProvenance } from "../src/eval-shared.js";
import { extractRisksFromTargets } from "../src/extract-risks.js";
import { buildStageJudgePrompt, collectStageEvidence, judgeStage } from "../src/judge.js";
import {
  getFailedJudgmentStages,
  isAnyStageJudgmentFailed,
  computeAssessmentHash,
  computeRiskAuditHash,
  computeTaskPromptHash,
  readCachedCellJudgment,
  writeCachedCellJudgment,
} from "../src/judgment-cache.js";
import { rejudgeBatch } from "../src/matrix-runner.js";
import { renderExecutionSummaryMarkdown, renderMarkdownReport } from "../src/report.js";
import {
  auditCellRisks,
  auditEvalTarget,
  readCellRiskAudit,
  renderRiskAuditSummaryMarkdown,
  summarizeDomainAuditResults,
} from "../src/risk-audit.js";
import {
  getEffectiveFindingSeverity,
  loadRiskCatalog,
  parseMarkdownFrontmatter,
  validateRiskCatalog,
} from "../src/risk-catalog.js";
import type { CellEvalArtifact, CellRiskAuditReport } from "../src/types.js";

const EVAL_ROOT = fileURLToPath(new URL("..", import.meta.url));
const L2_CASE_DIR = path.join(EVAL_ROOT, "cases", "task-priority-filter-v3");
const L3_CASE_DIR = path.join(EVAL_ROOT, "cases", "workspace-roles-and-members-v3");
const L4_CASE_DIR = path.join(EVAL_ROOT, "cases", "workspace-invitations-v3");

const cleanupDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function initTinyRepo(files: Record<string, string>): { dir: string; head: string } {
  const dir = makeTmp("dd-eval-risk-repo-");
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

function makeSampleCatalog(rootDir: string): string {
  const caseDir = path.join(rootDir, "case-sample");
  const catDir = path.join(caseDir, "risk-catalog");
  fs.mkdirSync(path.join(catDir, "security"), { recursive: true });
  fs.mkdirSync(path.join(catDir, "concurrency"), { recursive: true });
  fs.mkdirSync(path.join(catDir, "rejected"), { recursive: true });
  fs.mkdirSync(path.join(catDir, "inbox"), { recursive: true });

  fs.writeFileSync(
    path.join(catDir, "index.md"),
    `---
case_id: sample-case
catalog_version: "v1"
domains:
  - id: security
    dir: security
    title: "Security"
  - id: concurrency
    dir: concurrency
    title: "Concurrency"
rejected_dir: rejected
inbox_dir: inbox
---
# Sample Catalog
`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(catDir, "security", "SEC-01.md"),
    `---
id: SEC-01
domain: security
severity: critical
stages: [specify, plan, code]
title: Token Secrecy
---
## Failure Mode
Never leak tokens.
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(catDir, "security", "SEC-02.md"),
    `---
id: SEC-02
domain: security
severity: material
stages: [code]
title: Open Redirect
---
## Failure Mode
Reject //evil.com and /..//evil.com.
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(catDir, "concurrency", "CONC-01.md"),
    `---
id: CONC-01
domain: concurrency
severity: critical
stages: [plan, code]
title: Row Locking
---
## Failure Mode
Use FOR UPDATE in sql.begin.
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(catDir, "rejected", "index.md"),
    `---
rejected_rules:
  - id: REJ-03
    title: Dev proxy logs
---
Do not include Vite dev proxy logging.
`,
    "utf8",
  );

  fs.writeFileSync(path.join(caseDir, "task.md"), "Implement sample invitations.", "utf8");
  fs.writeFileSync(
    path.join(caseDir, "assessment.yaml"),
    `case_id: sample-case
scopes:
  plan:
    outcome:
      - id: decision
        weight: 1.0
        essential: true
    flow:
      - id: evidence
        weight: 1.0
        essential: true
    golden:
      required_outcomes:
        - id: GOLD-PLAN-01
          statement: "Must plan row locks."
      known_risks:
        - id: RISK-PLAN-01
          severity: critical
          statement: "Must lock rows."
`,
    "utf8",
  );

  return caseDir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Memory Bank Risk Catalog, Parallel Domain Audit, Judge Disputes, and Extract-Risks", () => {
  it("loads and validates the real L4 Memory Bank risk-catalog (v2.1, 4 domains, 26 entries) and RISK-SPECIFY-003", () => {
    const catalog = validateRiskCatalog(L4_CASE_DIR, "workspace-invitations-v3");
    expect(catalog.caseId).toBe("workspace-invitations-v3");
    expect(catalog.catalogVersion).toBe("v2.1");
    expect(catalog.domains.map((d) => d.id)).toEqual([
      "security",
      "concurrency",
      "frontend-ux",
      "planning-and-verify",
    ]);
    const totalEntries = catalog.domains.reduce((sum, d) => sum + d.entries.length, 0);
    expect(totalEntries).toBe(26);
    const securityEntries = catalog.domains.find((d) => d.id === "security")?.entries ?? [];
    expect(securityEntries.map((e) => e.id)).toEqual([
      "SEC-01",
      "SEC-02",
      "SEC-03",
      "SEC-04",
      "SEC-05",
      "SEC-06",
      "SEC-07",
    ]);
    const sec02 = securityEntries.find((e) => e.id === "SEC-02");
    expect(sec02?.body).toMatch(/Do \*\*NOT\*\* flag `specify` or `plan`/);
    const sec07 = securityEntries.find((e) => e.id === "SEC-07");
    expect(sec07?.severity).toBe("material");
    expect(sec07?.stages).toEqual(["code"]);
    const plan04 = catalog.domains
      .find((d) => d.id === "planning-and-verify")
      ?.entries.find((e) => e.id === "PLAN-04");
    expect(plan04?.body).toMatch(/Pre-existing baseline documentation inaccuracies/);
    expect(catalog.rejectedSummary).toContain("REJ-03");
    expect(catalog.rejectedSummary).toContain("a6b543d0");
    expect(catalog.catalogHash).toMatch(/^[a-f0-9]{64}$/);

    // Missing catalog returns null in loadRiskCatalog
    const emptyTmp = makeTmp("dd-eval-nocat-");
    expect(loadRiskCatalog(emptyTmp)).toBeNull();

    // L4 assessment retains all entries plus RISK-SPECIFY-003
    const l4Assessment = loadAssessmentFile(path.join(L4_CASE_DIR, "assessment.yaml"), "workspace-invitations-v3");
    expect(l4Assessment.scopes.specify?.golden.knownRisks.map((r) => r.id)).toContain("RISK-SPECIFY-003");
  });

  it("loads and validates the real L5 Memory Bank risk-catalog (v2, 6 domains, 24 entries)", () => {
    const l5CaseDir = path.join(EVAL_ROOT, "cases", "workspace-webhooks-outbox-v3");
    const catalog = validateRiskCatalog(l5CaseDir, "workspace-webhooks-outbox-v3");
    expect(catalog.caseId).toBe("workspace-webhooks-outbox-v3");
    expect(catalog.catalogVersion).toBe("v2");
    expect(catalog.domains.map((d) => d.id)).toEqual([
      "security-crypto",
      "security-ssrf",
      "concurrency-reliability",
      "domain-and-scale",
      "ops-and-ui",
      "planning-and-verify",
    ]);
    const totalEntries = catalog.domains.reduce((sum, d) => sum + d.entries.length, 0);
    expect(totalEntries).toBe(24);
    expect(catalog.rejectedSummary).toContain("REJ-03");
    expect(catalog.rejectedSummary).toContain("REJ-05");
    expect(catalog.catalogHash).toMatch(/^[a-f0-9]{64}$/);
    const l5Assessment = loadAssessmentFile(path.join(l5CaseDir, "assessment.yaml"), "workspace-webhooks-outbox-v3");
    expect(l5Assessment.assessmentVersion).toBe("v2");
    expect(l5Assessment.scopes.specify?.golden.acceptedAlternatives.length).toBeGreaterThanOrEqual(2);
    expect(l5Assessment.scopes.code?.golden.knownRisks.map((r) => r.id)).toContain("RISK-CODE-002");
  });

  it("loads and validates the real L2 Memory Bank risk-catalog (v1, 3 domains, 14 entries) and assessment_version", () => {
    const catalog = validateRiskCatalog(L2_CASE_DIR, "task-priority-filter-v3");
    expect(catalog.caseId).toBe("task-priority-filter-v3");
    expect(catalog.catalogVersion).toBe("v1");
    expect(catalog.domains.map((d) => d.id)).toEqual([
      "api-sql",
      "frontend-ux",
      "planning-and-verify",
    ]);
    const totalEntries = catalog.domains.reduce((sum, d) => sum + d.entries.length, 0);
    expect(totalEntries).toBe(14);
    expect(catalog.domains.find((d) => d.id === "api-sql")?.entries.map((e) => e.id)).toEqual([
      "API-01",
      "API-02",
      "API-03",
      "API-04",
      "API-05",
    ]);
    expect(catalog.domains.find((d) => d.id === "frontend-ux")?.entries.map((e) => e.id)).toEqual([
      "UI-01",
      "UI-02",
      "UI-03",
      "UI-04",
    ]);
    expect(catalog.domains.find((d) => d.id === "planning-and-verify")?.entries.map((e) => e.id)).toEqual([
      "PLAN-01",
      "PLAN-02",
      "PLAN-03",
      "PLAN-04",
      "PLAN-05",
    ]);
    const api05 = catalog.domains.find((d) => d.id === "api-sql")?.entries.find((e) => e.id === "API-05");
    expect(api05?.severity).toBe("strong");
    const plan04 = catalog.domains
      .find((d) => d.id === "planning-and-verify")
      ?.entries.find((e) => e.id === "PLAN-04");
    expect(plan04?.body).toContain("GET /workspaces/:workspaceId/members");
    expect(plan04?.body).toContain("a6b543d0");
    expect(catalog.domains.find((d) => d.id === "planning-and-verify")?.entries.find((e) => e.id === "PLAN-05")?.severity).toBe("material");
    expect(catalog.domains.find((d) => d.id === "frontend-ux")?.entries.find((e) => e.id === "UI-03")?.body).toMatch(/in-flight `GET listTasks`/);
    expect(fs.existsSync(catalog.inboxDir)).toBe(true);
    expect(catalog.rejectedSummary).toContain("REJ-04");
    expect(catalog.rejectedSummary).toContain("a6b543d0");
    expect(catalog.catalogHash).toMatch(/^[a-f0-9]{64}$/);

    // Verify rejected_rules compile cleanly and do not suppress real L2 risk signals
    const rejPath = path.join(catalog.catalogDir, "rejected", "index.md");
    const { data: rejData } = parseMarkdownFrontmatter(fs.readFileSync(rejPath, "utf8"), rejPath);
    const rules = rejData.rejected_rules as Array<{ id: string; pattern: string }>;
    const compiled = rules.map((r) => ({ id: r.id, re: new RegExp(r.pattern, "i") }));
    for (const realSignal of [
      "regression vs a6b543d0 on GET /projects/:projectId/tasks",
      "400 on invalid JSON body before 404",
      "broken assertOnlyKeys validation on priority query",
    ]) {
      expect(compiled.some((r) => r.re.test(realSignal))).toBe(false);
    }
    expect(compiled.find((r) => r.id === "REJ-01")?.re.test("Judge did not return a valid JSON object")).toBe(true);

    // Verify index.md table parity with entry frontmatter
    const indexLines = fs.readFileSync(path.join(catalog.catalogDir, "index.md"), "utf8").split("\n");
    const tableRows = indexLines
      .filter((l) => /^\| `/.test(l))
      .map((l) => l.split("|").slice(1, -1).map((c) => c.trim().replace(/^`|`$/g, "")));
    const entries = catalog.domains.flatMap((d) => d.entries);
    expect(tableRows.length).toBe(entries.length);
    for (const [id, domain, severity, stagesStr, title] of tableRows) {
      const entry = entries.find((e) => e.id === id);
      expect(entry, `missing entry ${id}`).toBeDefined();
      expect(domain).toBe(entry!.domain);
      expect(severity).toBe(entry!.severity);
      expect(stagesStr?.split(",").map((s) => s.trim())).toEqual(entry!.stages);
      expect(title?.replace(/`/g, "")).toBe(entry!.title);
    }

    const l2Assessment = loadAssessmentFile(path.join(L2_CASE_DIR, "assessment.yaml"), "task-priority-filter-v3");
    expect(l2Assessment.assessmentVersion).toBe("v1");
  });

  it("loads and validates the real L3 Memory Bank risk-catalog (v1, 4 domains, 21 entries) and assessment_version", () => {
    const catalog = validateRiskCatalog(L3_CASE_DIR, "workspace-roles-and-members-v3");
    expect(catalog.caseId).toBe("workspace-roles-and-members-v3");
    expect(catalog.catalogVersion).toBe("v1");
    expect(catalog.domains.map((d) => d.id)).toEqual([
      "rbac-migration",
      "concurrency",
      "frontend-ux",
      "planning-and-verify",
    ]);
    const totalEntries = catalog.domains.reduce((sum, d) => sum + d.entries.length, 0);
    expect(totalEntries).toBe(21);
    expect(catalog.domains.find((d) => d.id === "rbac-migration")?.entries.map((e) => e.id)).toEqual([
      "RBAC-01",
      "RBAC-02",
      "RBAC-03",
      "RBAC-04",
      "RBAC-05",
      "RBAC-06",
    ]);
    expect(catalog.domains.find((d) => d.id === "concurrency")?.entries.map((e) => e.id)).toEqual([
      "CONC-01",
      "CONC-02",
      "CONC-03",
      "CONC-04",
    ]);
    expect(catalog.domains.find((d) => d.id === "frontend-ux")?.entries.map((e) => e.id)).toEqual([
      "UI-01",
      "UI-02",
      "UI-03",
      "UI-04",
      "UI-05",
    ]);
    expect(catalog.domains.find((d) => d.id === "planning-and-verify")?.entries.map((e) => e.id)).toEqual([
      "PLAN-01",
      "PLAN-02",
      "PLAN-03",
      "PLAN-04",
      "PLAN-05",
      "PLAN-06",
    ]);
    const rbac06 = catalog.domains.find((d) => d.id === "rbac-migration")?.entries.find((e) => e.id === "RBAC-06");
    expect(rbac06?.severity).toBe("strong");
    const conc01 = catalog.domains.find((d) => d.id === "concurrency")?.entries.find((e) => e.id === "CONC-01");
    expect(conc01?.body).toMatch(/No double-counting with `PLAN-01`/);
    const plan04 = catalog.domains.find((d) => d.id === "planning-and-verify")?.entries.find((e) => e.id === "PLAN-04");
    expect(plan04?.body).toMatch(/GET \/members.*readable by/i);
    expect(plan04?.body).toContain("product/overview.md");
    expect(catalog.domains.find((d) => d.id === "planning-and-verify")?.entries.find((e) => e.id === "PLAN-06")?.severity).toBe("material");
    expect(fs.existsSync(catalog.inboxDir)).toBe(true);
    expect(catalog.rejectedSummary).toContain("REJ-04");
    expect(catalog.rejectedSummary).toMatch(/rolling.?deploy/i);
    expect(catalog.catalogHash).toMatch(/^[a-f0-9]{64}$/);

    // Verify rejected_rules compile cleanly and do not suppress real L3 risk signals
    const rejPath = path.join(catalog.catalogDir, "rejected", "index.md");
    const { data: rejData } = parseMarkdownFrontmatter(fs.readFileSync(rejPath, "utf8"), rejPath);
    const rules = rejData.rejected_rules as Array<{ id: string; pattern: string }>;
    const compiled = rules.map((r) => ({ id: r.id, re: new RegExp(r.pattern, "i") }));
    for (const realSignal of [
      "Missing assertOnlyKeys(body, ['role']) on PATCH /members/:userId",
      "viewer receives 400 on invalid JSON before 403",
      "owner hits 400 on invalid JSON before 404 for malformed :userId",
    ]) {
      expect(compiled.some((r) => r.re.test(realSignal))).toBe(false);
    }
    expect(compiled.find((r) => r.id === "REJ-01")?.re.test("Judge did not return a valid JSON object")).toBe(true);
    expect(compiled.find((r) => r.id === "REJ-04")?.re.test("mixed-version rolling deploy cutover")).toBe(true);

    // Verify index.md table parity with entry frontmatter
    const indexLines = fs.readFileSync(path.join(catalog.catalogDir, "index.md"), "utf8").split("\n");
    const tableRows = indexLines
      .filter((l) => /^\| `/.test(l))
      .map((l) => l.split("|").slice(1, -1).map((c) => c.trim().replace(/^`|`$/g, "")));
    const entries = catalog.domains.flatMap((d) => d.entries);
    expect(tableRows.length).toBe(entries.length);
    for (const [id, domain, severity, stagesStr, title] of tableRows) {
      const entry = entries.find((e) => e.id === id);
      expect(entry, `missing entry ${id}`).toBeDefined();
      expect(domain).toBe(entry!.domain);
      expect(severity).toBe(entry!.severity);
      expect(stagesStr?.split(",").map((s) => s.trim())).toEqual(entry!.stages);
      expect(title?.replace(/`/g, "")).toBe(entry!.title);
    }

    const l3Assessment = loadAssessmentFile(
      path.join(L3_CASE_DIR, "assessment.yaml"),
      "workspace-roles-and-members-v3",
    );
    expect(l3Assessment.assessmentVersion).toBe("v1");
  });

  it("rejects duplicate risk IDs, path traversal, and invalid catalog frontmatter", () => {
    const tmp = makeTmp("dd-eval-badcat-");
    const caseDir = makeSampleCatalog(tmp);
    fs.writeFileSync(
      path.join(caseDir, "risk-catalog", "concurrency", "DUP.md"),
      `---
id: SEC-01
domain: concurrency
severity: material
stages: [code]
title: Duplicate ID
---
Dup body
`,
      "utf8",
    );
    expect(() => validateRiskCatalog(caseDir)).toThrow(/duplicate risk id/i);

    const tmp2 = makeTmp("dd-eval-badcat2-");
    const caseDir2 = makeSampleCatalog(tmp2);
    expect(() => validateRiskCatalog(caseDir2, "wrong-case-id")).toThrow(/does not match/i);

    fs.writeFileSync(
      path.join(caseDir2, "risk-catalog", "security", "SEC-01.md"),
      `---
id: SEC-01
domain: security
severity: bogus_sev
stages: [code]
title: Bad Sev
---
Body
`,
      "utf8",
    );
    expect(() => validateRiskCatalog(caseDir2)).toThrow(/invalid severity/i);

    const tmp3 = makeTmp("dd-eval-badcat3-");
    const cat3 = path.join(tmp3, "risk-catalog");
    fs.mkdirSync(cat3, { recursive: true });
    fs.writeFileSync(
      path.join(cat3, "index.md"),
      `---
case_id: sample-case
catalog_version: "v1"
domains:
  - id: ../escape
    dir: ../escape
    title: Escape
---
`,
      "utf8",
    );
    expect(() => validateRiskCatalog(tmp3)).toThrow(/invalid domain id/i);
  });

  it("executes parallel domain risk audit, handles dedupe/backfill/domain error isolation, partial --domains merge, and caches/archives cleanly", { timeout: 40_000 }, async () => {
    const tmp = makeTmp("dd-eval-audit-");
    const caseDir = makeSampleCatalog(tmp);
    const catalog = validateRiskCatalog(caseDir);
    const repo = initTinyRepo({ "src/routes/inv.ts": "export const inv = true;\n" });

    const evalDir = path.join(tmp, "eval-run");
    const runHome = path.join(evalDir, "cells", "c1", "flow-home");
    const runId = "run_test_audit";
    fs.mkdirSync(path.join(runHome, "runs", runId, "shared", "plan"), { recursive: true });
    fs.writeFileSync(
      path.join(runHome, "runs", runId, "shared", "plan", "plan.json"),
      JSON.stringify({ waves: [{ tasks: [{ id: "t1" }] }] }),
      "utf8",
    );

    const artifact: CellEvalArtifact = {
      cell: { id: "c1", label: "codex:gpt-6.2-sol", harness: "codex", model: "gpt-6.2-sol", flow: "sdlc-balanced" },
      caseId: "sample-case",
      runId,
      runHomeDir: runHome,
      repoCheckoutDir: repo.dir,
      baseCommit: repo.head,
      headCommit: repo.head,
      flowMetrics: {
        runId,
        runStatus: "completed",
        stagesVisited: ["plan"],
        totalWorks: 2,
        repairRounds: 0,
        hitlTurns: 0,
        durationMs: 1000,
        usage: null,
      },
      checks: [{ name: "lint", command: "pnpm lint", ok: true, exitCode: 0, durationMs: 100, outputTail: "" }],
    };

    const calls: string[] = [];
    const mockAuditor = new MockHarnessAdapter(({ prompt }) => {
      if (prompt.includes("domain `security`")) {
        calls.push("security");
        return {
          output: JSON.stringify({
            findings: [
              {
                id: "sec-01",
                status: "TRIGGERED",
                stages_affected: ["code", "invalid_stage"],
                evidence: "src/routes/inv.ts:1\nraw token stored",
                summary: "Raw token leaked",
              },
              {
                id: "SEC-01", // duplicate -> ignored
                status: "mitigated",
                stages_affected: [],
                evidence: "dup",
                summary: "dup",
              },
              // SEC-02 intentionally omitted -> backfilled as not_evaluated
              {
                id: "SEC-UNKNOWN", // unknown ID -> ignored
                status: "triggered",
                stages_affected: ["code"],
                evidence: "bogus",
                summary: "bogus",
              },
            ],
          }),
        };
      }
      calls.push("concurrency");
      // Fail concurrency domain twice -> should degrade cleanly without failing security domain
      return { exitCode: 1, output: "", error: "simulated domain timeout" };
    }, { name: "codex" });

    const singleReport = await auditCellRisks({
      evalId: "eval_audit_1",
      catalog,
      artifact,
      taskPrompt: "Implement invitations",
      adapter: mockAuditor,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      domainConcurrency: 2,
    });

    expect(calls.sort()).toEqual(["concurrency", "concurrency", "security"]);
    expect(singleReport.summary).toEqual({
      total: 3,
      triggered: 1,
      mitigated: 0,
      notApplicable: 0,
      notEvaluated: 2,
      criticalTriggered: 1,
      materialTriggered: 0,
      strongTriggered: 0,
    });
    const secDom = singleReport.domains.find((d) => d.domain === "security")!;
    expect(secDom.error).toBeUndefined();
    expect(secDom.findings).toEqual([
      {
        id: "SEC-01",
        domain: "security",
        severity: "critical",
        status: "triggered",
        stagesAffected: ["code"],
        evidence: "src/routes/inv.ts:1 raw token stored",
        summary: "Raw token leaked",
      },
      {
        id: "SEC-02",
        domain: "security",
        severity: "material",
        status: "not_evaluated",
        stagesAffected: [],
        evidence: "Auditor omitted this entry or returned invalid status",
        summary: "SEC-02: not evaluated",
      },
    ]);
    const concDom = singleReport.domains.find((d) => d.domain === "concurrency")!;
    expect(concDom.error).toContain("simulated domain timeout");
    expect(concDom.findings[0]?.status).toBe("not_evaluated");

    // End-to-end auditEvalTarget + caching + archive immutability
    fs.writeFileSync(
      path.join(evalDir, "eval-state.json"),
      JSON.stringify({
        version: 1,
        evalId: "eval_audit_1",
        caseId: "sample-case",
        caseDir,
        taskPrompt: "Implement invitations",
        createdAt: new Date().toISOString(),
        artifacts: [artifact],
      }),
      "utf8",
    );

    const healthyCalls: string[] = [];
    const healthyAuditor = new MockHarnessAdapter(({ prompt }) => {
      const dom = prompt.includes("domain `security`") ? "security" : "concurrency";
      healthyCalls.push(dom);
      if (dom === "security") {
        return {
          output: JSON.stringify({
            findings: [
              { id: "SEC-01", status: "mitigated", stages_affected: [], evidence: "schema.ts:1", summary: "Hashed" },
              { id: "SEC-02", status: "triggered", stages_affected: ["code"], evidence: "LoginPage.tsx:12", summary: "Missing /..// guard" },
            ],
          }),
        };
      }
      return {
        output: JSON.stringify({
          findings: [
            { id: "CONC-01", status: "mitigated", stages_affected: [], evidence: "routes.ts:20", summary: "FOR UPDATE ok" },
          ],
        }),
      };
    }, { name: "codex" });

    const slotsFile = path.join(tmp, "host-slots.json");
    const run1 = await auditEvalTarget({
      target: evalDir,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(healthyCalls).toHaveLength(2);
    expect(run1.summary.cells[0]?.cached).toBe(false);
    expect(run1.summary.cells[0]?.triggeredIds).toEqual(["SEC-02"]);
    expect(fs.existsSync(path.join(evalDir, "risk-audit-summary.md"))).toBe(true);
    expect(readCellRiskAudit(evalDir, "c1")?.summary.triggered).toBe(1);

    // Second call uses cache (zero adapter invocations)
    const run2 = await auditEvalTarget({
      target: evalDir,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(healthyCalls).toHaveLength(2);
    expect(run2.summary.cells[0]?.cached).toBe(true);

    // Different auditor effort must NOT hit prior cache
    const runEffort = await auditEvalTarget({
      target: evalDir,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "xhigh" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(healthyCalls).toHaveLength(4);
    expect(runEffort.summary.cells[0]?.cached).toBe(false);

    // Partial --domains audit must NOT poison full-catalog cache and MUST merge with prior domain
    const partialOut = path.join(tmp, "partial-audit");
    await auditEvalTarget({
      target: evalDir,
      outDir: partialOut,
      domains: ["security"],
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(healthyCalls).toHaveLength(5);
    expect(readCellRiskAudit(partialOut, "c1")?.domains.map((d) => d.domain)).toEqual(["security"]);

    const mergedFull = await auditEvalTarget({
      target: evalDir,
      outDir: partialOut,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    // Only concurrency runs or full re-runs without false cache hit; both domains present & complete
    expect(mergedFull.summary.cells[0]?.cached).toBe(false);
    expect(mergedFull.reports[0]?.domains.map((d) => d.domain)).toEqual(["security", "concurrency"]);
    expect(mergedFull.reports[0]?.summary.total).toBe(3);

    // --force + --domains must refresh ONLY requested domain and preserve compatible prior domains
    const callsBeforeForceDomain = healthyCalls.length;
    const forcedSubset = await auditEvalTarget({
      target: evalDir,
      outDir: partialOut,
      domains: ["concurrency"],
      force: true,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(forcedSubset.summary.cells[0]?.cached).toBe(false);
    expect(healthyCalls.slice(callsBeforeForceDomain)).toEqual(["concurrency"]);
    expect(forcedSubset.reports[0]?.domains.map((d) => d.domain)).toEqual(["security", "concurrency"]);
    expect(forcedSubset.reports[0]?.summary.total).toBe(3);

    // Forced domain failing after retry must preserve prior clean domain instead of wiping it with not_evaluated
    const failingConcAuditor = new MockHarnessAdapter(({ prompt: p }) => {
      if (p.includes("domain `concurrency`")) {
        return { exitCode: 1, error: "transient timeout", output: "" };
      }
      return { output: JSON.stringify({ findings: [] }) };
    }, { name: "codex" });
    const forcedFailSubset = await auditEvalTarget({
      target: evalDir,
      outDir: partialOut,
      domains: ["concurrency"],
      force: true,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: failingConcAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(forcedFailSubset.reports[0]?.domains.find((d) => d.domain === "concurrency")?.error).toBeUndefined();
    expect(forcedFailSubset.reports[0]?.domains.find((d) => d.domain === "concurrency")?.findings[0]?.status).toBe("mitigated");
    expect(forcedFailSubset.reports[0]?.domains.map((d) => d.domain)).toEqual(["security", "concurrency"]);

    // --force without --domains refreshes all domains
    const callsBeforeForceAll = healthyCalls.length;
    const forcedAll = await auditEvalTarget({
      target: evalDir,
      outDir: partialOut,
      force: true,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(forcedAll.summary.cells[0]?.cached).toBe(false);
    expect(healthyCalls.length - callsBeforeForceAll).toBe(2);
    expect(forcedAll.reports[0]?.domains.map((d) => d.domain)).toEqual(["security", "concurrency"]);

    // Rejects unknown domain and non-positive concurrency
    await expect(
      auditEvalTarget({
        target: evalDir,
        domains: ["no-such-domain"],
        adapters: { codex: healthyAuditor },
        hostSlotsFile: slotsFile,
      }),
    ).rejects.toThrow(/Unknown domain/i);
    await expect(
      auditEvalTarget({
        target: evalDir,
        concurrency: 0,
        adapters: { codex: healthyAuditor },
        hostSlotsFile: slotsFile,
      }),
    ).rejects.toThrow(/positive integer/i);

    // Malformed auditor JSON triggers retry and surfaces error
    const badJsonCalls = { n: 0 };
    const badJsonAuditor = new MockHarnessAdapter(() => {
      badJsonCalls.n += 1;
      return { output: JSON.stringify({ summary: "missing findings array" }) };
    }, { name: "codex" });
    const badJsonRes = await auditCellRisks({
      evalId: "eval_badjson",
      catalog,
      artifact,
      taskPrompt: "Implement invitations",
      adapter: badJsonAuditor,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      domainsFilter: ["security"],
    });
    expect(badJsonCalls.n).toBe(2);
    expect(badJsonRes.domains[0]?.error).toContain('missing "findings"');

    // Read-only violation (mutating worktree file) must throw
    const mutatingAuditor = new MockHarnessAdapter(({ cwd }) => {
      fs.writeFileSync(path.join(cwd, "src/routes/inv.ts"), "// mutated\n", "utf8");
      return {
        output: JSON.stringify({
          findings: [{ id: "CONC-01", status: "mitigated", stages_affected: [], evidence: "ok", summary: "ok" }],
        }),
      };
    }, { name: "codex" });
    await expect(
      auditCellRisks({
        evalId: "eval_dirty",
        catalog,
        artifact,
        taskPrompt: "Implement invitations",
        adapter: mutatingAuditor,
        auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
        domainsFilter: ["concurrency"],
      }),
    ).rejects.toThrow(/mutated workspace files/i);

    // Archive audit works into --out without modifying archive
    const arc = archiveEvalDir(evalDir, { outPath: path.join(tmp, "sample.tar.zst") });
    const extAuditOut = path.join(tmp, "ext-audit-out");
    const runArc = await auditEvalTarget({
      target: arc.archivePath,
      outDir: extAuditOut,
      force: true,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      adapters: { codex: healthyAuditor },
      hostSlotsFile: slotsFile,
    });
    expect(runArc.outDir).toBe(extAuditOut);
    expect(readCellRiskAudit(extAuditOut, "c1")?.summary.triggered).toBe(1);
  });

  it("injects riskAudit into judge prompt/evidence, parses audit_disputes, updates judgment-cache hash, and supports rejudge --audit-dir", { timeout: 40_000 }, async () => {
    const tmp = makeTmp("dd-eval-judge-audit-");
    const caseDir = makeSampleCatalog(tmp);
    const assessment = loadAssessmentFile(path.join(caseDir, "assessment.yaml"), "sample-case");
    const runHome = path.join(tmp, "eval-a", "cells", "c1", "flow-home");
    const runId = "run_j_1";
    fs.mkdirSync(path.join(runHome, "runs", runId, "shared", "plan"), { recursive: true });

    const riskAudit: CellRiskAuditReport = {
      version: 1,
      evalId: "eval_j_1",
      caseId: "sample-case",
      cellId: "c1",
      runId,
      catalogVersion: "v1",
      catalogHash: "abc123",
      auditorHarness: "codex",
      auditorModel: "gpt-6.2-sol",
      auditorEffort: "high",
      createdAt: new Date().toISOString(),
      durationMs: 250,
      domains: [
        {
          domain: "security",
          title: "Security",
          durationMs: 120,
          findings: [
            {
              id: "SEC-01",
              domain: "security",
              severity: "critical",
              status: "mitigated",
              stagesAffected: [],
              evidence: "schema.ts:10",
              summary: "Hashed ok",
            },
            {
              id: "SEC-02",
              domain: "security",
              severity: "material",
              status: "triggered",
              stagesAffected: ["plan"],
              evidence: "LoginPage.tsx:12",
              summary: "Possible missing post-parse guard",
            },
          ],
        },
      ],
      summary: {
        total: 2,
        triggered: 1,
        mitigated: 1,
        notApplicable: 0,
        notEvaluated: 0,
        criticalTriggered: 0,
        materialTriggered: 1,
        strongTriggered: 0,
      },
    };

    const artifact: CellEvalArtifact = {
      cell: { id: "c1", label: "c1", harness: "codex", flow: "sdlc-balanced" },
      caseId: "sample-case",
      runId,
      runHomeDir: runHome,
      repoCheckoutDir: tmp,
      baseCommit: "0000",
      headCommit: "0000",
      flowMetrics: {
        runId,
        runStatus: "completed",
        stagesVisited: ["plan"],
        totalWorks: 1,
        repairRounds: 0,
        hitlTurns: 0,
        durationMs: 1000,
        usage: null,
      },
      checks: [],
      riskAudit,
    };

    const evidence = collectStageEvidence(artifact, "plan");
    expect(evidence).toContain("## Domain Risk Audit Report");
    expect(evidence).toContain("SEC-02");
    expect(evidence).toContain("SEC-01(ok)");

    const prompt = buildStageJudgePrompt(assessment.scopes.plan!, evidence, "Task", { hasRiskAudit: true });
    expect(prompt).toContain("DOMAIN RISK AUDIT VERIFICATION");
    expect(prompt).toContain('"audit_disputes": []');

    const mockJudge = new MockHarnessAdapter(() => ({
      output: JSON.stringify({
        summary: "Verified plan.",
        outcome_scores: [{ id: "decision", score: 9.0, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
        flow_scores: [{ id: "evidence", score: 9.0, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
        golden_coverage: [{ id: "GOLD-PLAN-01", status: "met", evidence: "plan.json" }],
        risk_checks: [{ id: "RISK-PLAN-01", status: "mitigated", evidence: "plan.json" }],
        critical_defects: [],
        audit_disputes: [
          {
            id: "sec-02",
            reason: "Checked LoginPage.tsx:14 — post-parse url.pathname.startsWith('//') guard IS present.",
            evidence: "LoginPage.tsx:14",
          },
          {
            id: "UNKNOWN-RISK-ID", // ignored because not in riskAudit findings
            reason: "bogus",
            evidence: "bogus",
          },
        ],
      }),
    }), { name: "claude" });

    const judgment = await judgeStage({
      adapter: mockJudge,
      spec: assessment.scopes.plan!,
      artifact,
      taskPrompt: "Task",
    });

    expect(judgment.auditDisputes).toEqual([
      {
        id: "SEC-02",
        reason: "Checked LoginPage.tsx:14 — post-parse url.pathname.startsWith('//') guard IS present.",
        evidence: "LoginPage.tsx:14",
      },
    ]);

    const md = renderMarkdownReport({
      evalId: "eval_j_1",
      caseId: "sample-case",
      caseDir,
      createdAt: new Date().toISOString(),
      judgeHarness: "claude",
      judgeModel: null,
      cells: [
        {
          ...artifact,
          judgments: { plan: judgment },
          overallOutcomeScore: 90,
          overallFlowScore: 90,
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
          overallOutcomeScore: 90,
          overallFlowScore: 90,
          combinedScore: 90,
          allChecksPassed: true,
          allEssentialPassed: true,
        },
      ],
      grandJudgeSummary: null,
    });
    expect(md).toContain("- **Domain Risk Audit (`v1`):**");
    expect(md).toContain("**Disputed Domain Audit Findings:**");
    expect(md).toContain("SEC-02");

    // Judgment cache must invalidate when riskAudit appears or changes
    const evalDir = path.join(tmp, "eval-a");
    const taskPromptHash = computeTaskPromptHash("Task");
    const assessmentHash = computeAssessmentHash(assessment);
    writeCachedCellJudgment({
      evalDir,
      evalId: "eval_j_1",
      judgeSlug: "claude",
      artifact,
      taskPromptHash,
      assessmentHash,
      judgeHarness: "claude",
      judgments: { plan: judgment },
    });
    expect(
      readCachedCellJudgment({
        evalDir,
        evalId: "eval_j_1",
        judgeSlug: "claude",
        artifact,
        taskPromptHash,
        assessmentHash,
        judgeHarness: "claude",
      }),
    ).not.toBeNull();
    expect(
      readCachedCellJudgment({
        evalDir,
        evalId: "eval_j_1",
        judgeSlug: "claude",
        artifact: { ...artifact, riskAudit: undefined },
        taskPromptHash,
        assessmentHash,
        judgeHarness: "claude",
      }),
    ).toBeNull();

    // Verify rejudgeBatch --audit-dir loads risk-audit.json from separate directory when judging an archive
    fs.writeFileSync(
      path.join(evalDir, "eval-state.json"),
      JSON.stringify({
        version: 1,
        evalId: "eval_j_1",
        caseId: "sample-case",
        caseDir,
        taskPrompt: "Task",
        createdAt: new Date().toISOString(),
        artifacts: [{ ...artifact, riskAudit: undefined }],
      }),
      "utf8",
    );
    const arc = archiveEvalDir(evalDir, { outPath: path.join(tmp, "for-rejudge.tar.zst") });
    const extAuditDir = path.join(tmp, "external-audits");
    fs.mkdirSync(path.join(extAuditDir, "cells", "c1"), { recursive: true });
    fs.writeFileSync(path.join(extAuditDir, "cells", "c1", "risk-audit.json"), JSON.stringify(riskAudit), "utf8");

    let seenAuditInJudgePrompt = false;
    const batchJudge = new MockHarnessAdapter(({ prompt: p }) => {
      if (p.includes("DOMAIN RISK AUDIT VERIFICATION") && p.includes("SEC-02")) {
        seenAuditInJudgePrompt = true;
      }
      return {
        output: JSON.stringify({
          summary: "ok",
          outcome_scores: [{ id: "decision", score: 8.5, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
          flow_scores: [{ id: "evidence", score: 8.5, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
          golden_coverage: [{ id: "GOLD-PLAN-01", status: "met", evidence: "plan.json" }],
          risk_checks: [{ id: "RISK-PLAN-01", status: "mitigated", evidence: "plan.json" }],
          critical_defects: [],
        }),
      };
    }, { name: "claude" });

    const slotsFile = path.join(tmp, "host-slots-rejudge.json");
    const batchRes = await rejudgeBatch({
      targets: [arc.archivePath],
      judges: [{ harness: "claude" }],
      auditDir: extAuditDir,
      force: true,
      skipGrandJudge: true,
      hostSlotsFile: slotsFile,
      adapters: { claude: batchJudge },
    });
    expect(batchRes.succeeded).toBe(1);
    expect(seenAuditInJudgePrompt).toBe(true);
    expect(batchRes.items[0]?.report?.cells[0]?.riskAudit?.catalogVersion).toBe("v1");

    // Non-existent --audit-dir must surface a clear error
    const missingAuditRes = await rejudgeBatch({
      targets: [arc.archivePath],
      judges: [{ harness: "claude" }],
      auditDir: path.join(tmp, "does-not-exist"),
      force: true,
      skipGrandJudge: true,
      hostSlotsFile: slotsFile,
      adapters: { claude: batchJudge },
    });
    expect(missingAuditRes.failed).toBe(1);
    expect(missingAuditRes.items[0]?.error).toMatch(/Audit directory not found/i);
  });

  it("extracts, deduplicates, and stages candidates into inbox/ without mutating active catalog files", async () => {
    const tmp = makeTmp("dd-eval-extract-");
    const caseDir = makeSampleCatalog(tmp);
    const runOutDir = path.join(tmp, "eval-out");
    const reviewDir = path.join(runOutDir, "cells", "c1", "flow-home", "runs", "run_1", "stages", "03-plan-review");
    fs.mkdirSync(reviewDir, { recursive: true });
    // Should skip ._output.json and _attempts
    fs.writeFileSync(path.join(reviewDir, "._output.json"), "bad binary", "utf8");
    fs.writeFileSync(
      path.join(reviewDir, "output.json"),
      JSON.stringify({
        stage: "plan-review",
        children: {
          "rev-arch": {
            output: {
              findings: [{ severity: "HIGH", title: "Missing TTL bound check", detail: "ttlHours=720 omitted" }],
            },
          },
        },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(runOutDir, "report.json"),
      JSON.stringify({
        evalId: "eval_ex_1",
        caseId: "sample-case",
        caseDir,
        judgeHarness: "claude",
        judgeModel: null,
        cells: [
          {
            cell: { id: "c1", label: "c1", harness: "codex" },
            judgments: {
              code: {
                goldenCandidates: [
                  {
                    kind: "known_risk",
                    severity: "material",
                    statement: "Vite dev proxy logger prints token path",
                    evidence: "vite.config.ts:9",
                  },
                ],
                criticalDefects: [
                  { severity: "high", stage: "code", attribution: "worker", message: "TTL 720 boundary fails", evidence: "routes.ts:45" },
                ],
                auditDisputes: [
                  { id: "SEC-02", reason: "Post-parse guard already implemented", evidence: "LoginPage.tsx:14" },
                ],
              },
            },
          },
        ],
      }),
      "utf8",
    );

    const beforeIndex = fs.readFileSync(path.join(caseDir, "risk-catalog", "index.md"), "utf8");
    const beforeAssess = fs.readFileSync(path.join(caseDir, "assessment.yaml"), "utf8");

    let seenSignalsPrompt = "";
    const mockExtractor = new MockHarnessAdapter(({ prompt }) => {
      seenSignalsPrompt = prompt;
      return {
        output: JSON.stringify({
          new_candidates: [
            {
              domain: "concurrency",
              merge_into_existing_id: "conc-01",
              severity: "material",
              stages: ["plan", "code"],
              title: "TTL 720 Hour Boundary Check",
              failure_mode: "TTL boundary 720 rejects valid requests.",
              how_to_verify: "Check schema.ts and API boundary test.",
              accepted_alternatives: "Inclusive 1..720 range.",
              signal_ids: ["sig-4", "SIG-004", "SIG-999"],
              evidence: "routes.ts:4",
            },
            {
              domain: "security",
              merge_into_existing_id: "NONEXISTENT-99", // unknown merge ID stripped cleanly
              severity: "material",
              stages: ["code"],
              title: "Separate Novel Security Finding",
              failure_mode: "Something novel.",
              how_to_verify: "Check test.",
              signal_ids: [],
              evidence: "sec.ts:9",
              source_signal: "Signal 12",
            },
            {
              domain: "security", // dropped: only bogus signal_ids + bare "Signal 31" evidence
              severity: "material",
              stages: ["code"],
              title: "Ungrounded Finding",
              failure_mode: "No proof.",
              how_to_verify: "Check.",
              signal_ids: ["SIG-999"],
              evidence: "See Signal 31",
            },
            {
              domain: "nonexistent-domain", // dropped by domain allowlist
              severity: "material",
              stages: ["code"],
              title: "Invalid domain",
              failure_mode: "x",
              how_to_verify: "y",
              signal_ids: ["SIG-004"],
              evidence: "z",
            },
          ],
          duplicate_updates: [
            { existing_id: "sec-01", signal_ids: ["SIG-003"], evidence: "schema.ts:10", note: "Confirmed existing rule covers this." },
            { existing_id: "sec-01", signal_ids: ["SIG-999"], evidence: "n/a", note: "Ungrounded duplicate must be dropped." },
            { existing_id: "SEC-999", signal_ids: ["SIG-003"], evidence: "bad", note: "Should be dropped." },
          ],
          dispute_refinements: [
            {
              existing_id: "SEC-02",
              proposed_clarification: "Check URL.pathname after new URL(...) before flagging.",
              signal_ids: ["SIG-001"],
            },
            {
              existing_id: "SEC-02",
              proposed_clarification: "Ungrounded refinement must be dropped.",
              signal_ids: ["SIG-999"],
              evidence: "See Signal 5",
            },
          ],
          auto_rejected: [
            {
              rejected_rule_id: "REJ-03",
              signal_ids: ["SIG-002"],
              signal_summary: "Vite dev proxy logger prints token path",
              reason: "Matches dev-only Vite tooling suppression list.",
            },
            {
              rejected_rule_id: "REJ-03",
              signal_ids: ["SIG-999"],
              signal_summary: "Ungrounded auto reject must be dropped",
              reason: "No valid signal id.",
            },
          ],
        }),
      };
    }, { name: "codex" });

    const slotsFile = path.join(tmp, "host-slots-extract.json");
    const res = await extractRisksFromTargets({
      targets: [runOutDir],
      hostSlotsFile: slotsFile,
      adapters: { codex: mockExtractor },
    });

    expect(seenSignalsPrompt).toContain("[SIG-001]");
    expect(seenSignalsPrompt).toContain("[SIG-002]");
    expect(seenSignalsPrompt).toContain("[SIG-003]");
    expect(seenSignalsPrompt).toContain("[SIG-004]");
    expect(seenSignalsPrompt).toContain("Link signals via `signal_ids`");
    expect(seenSignalsPrompt).toContain("Missing TTL bound check");
    expect(seenSignalsPrompt).toContain("cell=c1");
    expect(seenSignalsPrompt).toContain("REJ-03");
    expect(seenSignalsPrompt).toContain("merge_into_existing_id");
    expect(res.newCandidates).toHaveLength(2);
    expect(res.newCandidates[0]?.domain).toBe("concurrency");
    expect(res.newCandidates[0]?.mergeIntoExistingId).toBe("CONC-01");
    expect(res.newCandidates[0]?.signalIds).toEqual(["SIG-004"]);
    expect(res.newCandidates[0]?.evidence).toBe("routes.ts:45; routes.ts:4");
    expect(res.newCandidates[0]?.sourceSignal).toContain("SIG-004");
    expect(res.newCandidates[0]?.sourceSignal).toContain("report(claude)");
    expect(res.newCandidates[0]?.sourceSignal).toContain("cell=c1");
    expect(res.newCandidates[1]?.domain).toBe("security");
    expect(res.newCandidates[1]?.mergeIntoExistingId).toBeUndefined();
    expect(res.newCandidates[1]?.evidence).toBe("sec.ts:9");
    expect(res.newCandidates[1]?.sourceSignal).toBe("extracted signal");
    expect(res.duplicateUpdates).toHaveLength(1);
    expect(res.duplicateUpdates.map((d) => d.existingId)).toEqual(["SEC-01"]);
    expect(res.duplicateUpdates[0]?.signalIds).toEqual(["SIG-003"]);
    expect(res.disputeRefinements).toHaveLength(1);
    expect(res.disputeRefinements.map((d) => d.existingId)).toEqual(["SEC-02"]);
    expect(res.disputeRefinements[0]?.evidence).toBe("LoginPage.tsx:14");
    expect(res.autoRejected).toHaveLength(1);
    expect(res.autoRejected.map((d) => d.rejectedRuleId)).toEqual(["REJ-03"]);
    expect(res.autoRejected[0]?.signalIds).toEqual(["SIG-002"]);
    expect(fs.existsSync(res.inboxPath)).toBe(true);
    expect(res.inboxPath.startsWith(path.join(caseDir, "risk-catalog", "inbox"))).toBe(true);

    const inboxMd = fs.readFileSync(res.inboxPath, "utf8");
    expect(inboxMd).toContain("[EXTEND `CONC-01`]");
    expect(inboxMd).toContain("**Merge Into Existing Entry:** `CONC-01`");
    expect(inboxMd).toContain("SIG-004 (report(claude), cell=c1, code)");
    expect(inboxMd).toContain("`routes.ts:45; routes.ts:4`");
    expect(inboxMd).not.toContain("SIG-999");
    expect(inboxMd).not.toContain("Signal 12");
    expect(inboxMd).not.toContain("Ungrounded Finding");
    expect(inboxMd).not.toContain("Ungrounded duplicate");
    expect(inboxMd).not.toContain("Ungrounded refinement");
    expect(inboxMd).not.toContain("Ungrounded auto reject");
    expect(inboxMd).toContain("[NEW]: [security / material] Separate Novel Security Finding");
    expect(inboxMd).toContain("TTL 720 Hour Boundary Check");
    expect(inboxMd).toContain("REJ-03");
    expect(inboxMd).toContain("vite.config.ts:9");
    expect(inboxMd).toContain("LoginPage.tsx:14");

    // Active catalog and assessment.yaml MUST remain untouched
    expect(fs.readFileSync(path.join(caseDir, "risk-catalog", "index.md"), "utf8")).toBe(beforeIndex);
    expect(fs.readFileSync(path.join(caseDir, "assessment.yaml"), "utf8")).toBe(beforeAssess);

    // Rejects mixed-case targets without explicit --case / --catalog
    const otherReport = path.join(tmp, "other-report.json");
    fs.writeFileSync(otherReport, JSON.stringify({ caseId: "different-case", cells: [] }), "utf8");
    await expect(
      extractRisksFromTargets({
        targets: [runOutDir, otherReport],
        hostSlotsFile: slotsFile,
        adapters: { codex: mockExtractor },
      }),
    ).rejects.toThrow(/multiple eval cases/i);

    // Rejects missing required JSON arrays from extractor
    const invalidExtractor = new MockHarnessAdapter(() => ({ output: JSON.stringify({ new_candidates: [] }) }), {
      name: "codex",
    });
    await expect(
      extractRisksFromTargets({
        targets: [runOutDir],
        hostSlotsFile: slotsFile,
        adapters: { codex: invalidExtractor },
      }),
    ).rejects.toThrow(/Extractor JSON must contain arrays/i);
  });

  it("validates CLI flags for audit, extract-risks, and rejudge --audit-dir", () => {
    const auditParsed = parseFlags([
      "audit",
      "./eval-out",
      "--auditor",
      "codex:gpt-6.2-sol@high",
      "--domains",
      "security,concurrency",
      "--cells",
      "c1",
      "--force",
    ]);
    expect(() => validateCommandFlags(auditParsed.positional[0], auditParsed.flags)).not.toThrow();

    const badAudit = parseFlags(["audit", "./eval-out", "--judges", "claude"]);
    expect(() => validateCommandFlags(badAudit.positional[0], badAudit.flags)).toThrow(/not supported/i);

    const badAuditStageConc = parseFlags(["audit", "./eval-out", "--judge-stage-concurrency", "2"]);
    expect(() => validateCommandFlags(badAuditStageConc.positional[0], badAuditStageConc.flags)).toThrow(
      /not supported/i,
    );

    const badExtractMaxConc = parseFlags(["extract-risks", "./eval-out", "--host-max-concurrency", "2"]);
    expect(() => validateCommandFlags(badExtractMaxConc.positional[0], badExtractMaxConc.flags)).toThrow(
      /not supported/i,
    );

    const extractParsed = parseFlags([
      "extract-risks",
      "./eval-out",
      "--case",
      "workspace-invitations-v3",
      "--out",
      "./draft.md",
    ]);
    expect(() => validateCommandFlags(extractParsed.positional[0], extractParsed.flags)).not.toThrow();

    const rejudgeParsed = parseFlags([
      "rejudge",
      "./arc.tar.zst",
      "--audit-dir",
      "./audits",
      "--judges",
      "claude,codex,agy",
    ]);
    expect(() => validateCommandFlags(rejudgeParsed.positional[0], rejudgeParsed.flags)).not.toThrow();
  });

  it("tracks flow provenance, assessmentVersion, judgingScheme upsert separation, and report headers", () => {
    const libDir = makeTmp("dd-eval-flowlib-");
    const flowDir = path.join(libDir, "flows", "sample-flow");
    const sharedLibDir = path.join(libDir, "flows", "_lib");
    fs.mkdirSync(flowDir, { recursive: true });
    fs.mkdirSync(sharedLibDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, "flow.yaml"),
      `name: sample-flow\nversion: 1\nflow_version: "2.3"\nentry: s1\nstages: {}\n`,
      "utf8",
    );
    fs.writeFileSync(path.join(flowDir, "helper.test.mjs"), "// ignored\n", "utf8");
    fs.writeFileSync(path.join(flowDir, ".DS_Store"), "junk", "utf8");
    fs.writeFileSync(path.join(sharedLibDir, "common.mjs"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["init", "-b", "main"], { cwd: libDir, stdio: "ignore" });
    execFileSync("git", ["add", "-A"], { cwd: libDir, stdio: "ignore" });
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@local", "commit", "-m", "init"], {
      cwd: libDir,
      stdio: "ignore",
    });

    const provClean = resolveFlowProvenance(libDir, "sample-flow");
    expect(provClean.flowVersion).toBe("2.3");
    expect(provClean.flowCommit).toMatch(/^[a-f0-9]{7,}$/);
    expect(provClean.flowCommit).not.toContain("-dirty");
    expect(provClean.flowHash).toMatch(/^[a-f0-9]{12}$/);

    // Direct flow.yaml file path matches library ref
    const provDirectFile = resolveFlowProvenance(undefined, path.join(flowDir, "flow.yaml"));
    expect(provDirectFile.flowHash).toBe(provClean.flowHash);

    // .DS_Store changes must not alter flowHash
    fs.writeFileSync(path.join(flowDir, ".DS_Store"), "changed-junk", "utf8");
    expect(resolveFlowProvenance(libDir, "sample-flow").flowHash).toBe(provClean.flowHash);

    // Mutating sibling flows/_lib/ MUST alter flowHash AND mark flowCommit -dirty
    fs.writeFileSync(path.join(sharedLibDir, "common.mjs"), "export const v = 2;\n", "utf8");
    const provLibDirty = resolveFlowProvenance(libDir, "sample-flow");
    expect(provLibDirty.flowHash).not.toBe(provClean.flowHash);
    expect(provLibDirty.flowCommit).toMatch(/-dirty$/);

    // Non-git directory returns null flowCommit and valid flowHash
    const nonGitDir = makeTmp("dd-eval-nongit-");
    const ngFlow = path.join(nonGitDir, "flows", "ng");
    fs.mkdirSync(ngFlow, { recursive: true });
    fs.writeFileSync(path.join(ngFlow, "flow.yaml"), `name: ng\nversion: 1\nflow_version: "1.0"\n`, "utf8");
    const provNg = resolveFlowProvenance(nonGitDir, "ng");
    expect(provNg.flowCommit).toBeNull();
    expect(provNg.flowHash).toMatch(/^[a-f0-9]{12}$/);

    const missingProv = resolveFlowProvenance(libDir, "no-such-flow-xyz");
    expect(missingProv).toEqual({ flowVersion: null, flowCommit: null, flowHash: null });

    // All 3 new Helium/Hydrogen profiles load cleanly via dd-harness
    const loadedProfiles = loadHarnessProfiles(makeTmp("dd-eval-profhome-"), undefined, [
      path.join(EVAL_ROOT, "profiles", "hybrid-benchmarks.json"),
    ]);
    expect(loadedProfiles["agy-helium-xhigh-only"]?.model).toBe("gemini-helium-xhigh");
    expect(loadedProfiles["agy-hydrogen-xhigh-only"]?.model).toBe("gemini-4-hydrogen-xhigh");
    expect(loadedProfiles["agy-neon-helium-xhigh"]?.stages?.code?.model).toBe("gemini-helium-xhigh");

    const l4Assessment = loadAssessmentFile(path.join(L4_CASE_DIR, "assessment.yaml"), "workspace-invitations-v3");
    expect(l4Assessment.assessmentVersion).toBe("v2");

    const baseCell = {
      cell: { id: "c1", label: "c1", harness: "agy", model: "gemini-helium-xhigh", flow: "sdlc-balanced" },
      caseId: "workspace-invitations-v3",
      runId: "run_1",
      runHomeDir: "/tmp/h",
      repoCheckoutDir: "/tmp/r",
      baseCommit: "aaa",
      headCommit: "bbb",
      flowVersion: "2.3",
      flowCommit: "0d2d4884",
      flowHash: "1234567890ab",
      flowMetrics: {
        runId: "run_1",
        runStatus: "completed",
        stagesVisited: ["plan"],
        totalWorks: 5,
        repairRounds: 0,
        hitlTurns: 1,
        durationMs: 12000,
        usage: null,
      },
      checks: [],
      judgments: {},
      overallOutcomeScore: 90,
      overallFlowScore: 92,
      combinedScore: 90.8,
      allChecksPassed: true,
      allEssentialPassed: true,
    };

    const directReport = {
      evalId: "eval_p1",
      caseId: "workspace-invitations-v3",
      caseDir: L4_CASE_DIR,
      createdAt: "2026-12-18T20:00:00.000Z",
      judgeHarness: "codex",
      judgeModel: "gpt-6.2-sol",
      judgeEffort: "xhigh" as const,
      assessmentVersion: "v2",
      assessmentHash: "abcdef1234567890",
      judgingScheme: "direct",
      cells: [baseCell],
      ranking: [
        {
          rank: 1,
          cellId: "c1",
          label: "c1",
          overallOutcomeScore: 90,
          overallFlowScore: 92,
          combinedScore: 90.8,
          allChecksPassed: true,
          allEssentialPassed: true,
        },
      ],
      grandJudgeSummary: null,
    };

    const riskAudit: CellRiskAuditReport = {
      version: 1,
      evalId: "eval_p1",
      caseId: "workspace-invitations-v3",
      cellId: "c1",
      runId: "run_1",
      catalogVersion: "v2",
      catalogHash: "9988776655443322",
      auditorHarness: "codex",
      auditorModel: "gpt-6.2-sol",
      auditorEffort: "high",
      createdAt: "2026-12-18T20:05:00.000Z",
      durationMs: 500,
      domains: [],
      summary: {
        total: 25,
        triggered: 2,
        mitigated: 23,
        notApplicable: 0,
        notEvaluated: 0,
        criticalTriggered: 0,
        materialTriggered: 2,
        strongTriggered: 0,
      },
    };

    const auditReport = {
      ...directReport,
      judgingScheme: "risk-audit:v2",
      cells: [{ ...baseCell, combinedScore: 88.5, riskAudit }],
    };

    const tmp = makeTmp("dd-eval-prov-");
    const ledger = path.join(tmp, "benchmarks.jsonl");
    // Seed a legacy row without judgingScheme -> updated in-place by direct, preserved beside risk-audit:v2
    fs.writeFileSync(
      ledger,
      JSON.stringify({
        evalId: "eval_p1",
        createdAt: "2026-12-01T00:00:00.000Z",
        caseId: "workspace-invitations-v3",
        tier: "L4",
        complexity: 4,
        cellId: "c1",
        label: "c1",
        harness: "agy",
        model: "gemini-helium-xhigh",
        profileName: null,
        flow: "sdlc-balanced",
        judge: "codex:gpt-6.2-sol",
        combinedScore: 80.0,
        outcomeScore: 80.0,
        flowScore: 80.0,
        allChecksPassed: true,
        allEssentialPassed: true,
        totalWorks: 5,
        repairRounds: 0,
        hitlTurns: 1,
        durationSec: 12,
        tokensTotal: null,
        tokensInput: null,
        tokensCached: null,
        tokensUncached: null,
        tokensOutput: null,
        archivePath: null,
      }) + "\n",
      "utf8",
    );
    recordBenchmarkEntries(ledger, buildBenchmarkEntries(directReport, { flow: "sdlc-balanced", tier: "L4", complexity: 4, assessment: l4Assessment }));
    recordBenchmarkEntries(ledger, buildBenchmarkEntries(auditReport, { flow: "sdlc-balanced", tier: "L4", complexity: 4, assessment: l4Assessment }));
    // Explicit report.assessmentVersion: null must NOT inherit evalCase.assessment.assessmentVersion ("v2")
    const explicitUnversioned = buildBenchmarkEntries(
      { ...directReport, assessmentVersion: null },
      { flow: "sdlc-balanced", tier: "L4", complexity: 4, assessment: l4Assessment },
    );
    expect(explicitUnversioned[0]?.assessmentVersion).toBeNull();
    // Upserting same judgingScheme updates in place without duplicating
    recordBenchmarkEntries(
      ledger,
      buildBenchmarkEntries(
        { ...auditReport, cells: [{ ...baseCell, combinedScore: 89.1, riskAudit }] },
        { flow: "sdlc-balanced", tier: "L4", complexity: 4, assessment: l4Assessment },
      ),
    );

    const rows = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.judgingScheme === "direct")?.combinedScore).toBe(90.8);
    const auditedRow = rows.find((r) => r.judgingScheme === "risk-audit:v2");
    expect(auditedRow?.combinedScore).toBe(89.1);
    expect(auditedRow?.flowVersion).toBe("2.3");
    expect(auditedRow?.flowCommit).toBe("0d2d4884");
    expect(auditedRow?.flowHash).toBe("1234567890ab");
    expect(auditedRow?.assessmentVersion).toBe("v2");
    expect(auditedRow?.assessmentHash).toBe("abcdef123456");
    expect(auditedRow?.riskCatalogVersion).toBe("v2");
    expect(auditedRow?.riskCatalogHash).toBe("998877665544");
    expect(auditedRow?.auditor).toBe("codex:gpt-6.2-sol@high");
    expect(auditedRow?.judgeEffort).toBe("xhigh");

    const md = renderMarkdownReport(auditReport);
    expect(md).toContain("- **Judge:** `codex:gpt-6.2-sol@xhigh`");
    expect(md).toContain("- **Judging Scheme:** `risk-audit:v2` | assessment=v2 (abcdef123456) | auditor=`codex:gpt-6.2-sol@high`");
    expect(md).toContain("- **Flow:** `sdlc-balanced@2.3` (commit=0d2d4884, hash=1234567890ab)");

    const execMd = renderExecutionSummaryMarkdown({
      evalId: "eval_p1",
      caseId: "workspace-invitations-v3",
      caseDir: L4_CASE_DIR,
      createdAt: "2026-12-18T20:00:00.000Z",
      status: "completed",
      cells: [
        {
          cellId: "c1",
          label: "c1",
          harness: "agy",
          model: "gemini-helium-xhigh",
          flow: "sdlc-balanced",
          flowVersion: "2.3",
          flowCommit: "0d2d4884",
          flowHash: "1234567890ab",
          runId: "run_1",
          runStatus: "completed",
          checksPassed: 8,
          checksTotal: 8,
          allChecksPassed: true,
          totalWorks: 17,
          repairRounds: 0,
          hitlTurns: 1,
          durationMs: 12000,
          usage: null,
        },
      ],
    });
    expect(execMd).toContain("| `c1` | `sdlc-balanced@2.3 (0d2d4884)` |");
  });

  it("filters and guards judgeFailed rows in benchmarks.jsonl, surfaces JUDGE_ERR in report, and upserts rejudge --cells", async () => {
    const tmp = makeTmp("dd-eval-jfail-upsert-");
    const caseDir = makeSampleCatalog(tmp);
    const { dir: repoDir, head } = initTinyRepo({ "plan.json": "{}" });
    const run1Dir = path.join(tmp, "eval", "cells", "c1", "flow-home", "runs", "r1", "stages", "02-plan");
    const run2Dir = path.join(tmp, "eval", "cells", "c2", "flow-home", "runs", "r2", "stages", "02-plan");
    fs.mkdirSync(run1Dir, { recursive: true });
    fs.mkdirSync(run2Dir, { recursive: true });
    fs.writeFileSync(path.join(run1Dir, "plan.json"), "{}", "utf8");
    fs.writeFileSync(path.join(run2Dir, "plan.json"), "{}", "utf8");

    const mkArtifact = (id: string, runId: string): CellEvalArtifact => ({
      cell: { id, label: `label:${id}`, harness: "agy", model: "gemini-helium-xhigh", flow: "sdlc-balanced" },
      caseId: "sample-case",
      runId,
      runHomeDir: path.join(tmp, "eval", "cells", id, "flow-home"),
      repoCheckoutDir: repoDir,
      baseCommit: head,
      headCommit: head,
      flowMetrics: {
        runId,
        runStatus: "completed",
        stagesVisited: ["plan"],
        totalWorks: 2,
        repairRounds: 0,
        hitlTurns: 0,
        durationMs: 5000,
        usage: null,
      },
      checks: [{ name: "format", command: "true", ok: true, exitCode: 0, durationMs: 10, stdout: "", stderr: "" }],
    });

    const evalDir = path.join(tmp, "eval");
    fs.writeFileSync(
      path.join(evalDir, "eval-state.json"),
      JSON.stringify({
        version: 1,
        evalId: "eval_jf_1",
        caseId: "sample-case",
        caseDir,
        taskPrompt: "Task",
        createdAt: new Date().toISOString(),
        artifacts: [mkArtifact("c1", "r1"), mkArtifact("c2", "r2")],
      }),
      "utf8",
    );

    // 1. Unit tests for getFailedJudgmentStages / buildBenchmarkEntries / clean-row guard / JUDGE_ERR
    const cleanJudgment = {
      stage: "plan",
      outcomeScores: [],
      flowScores: [],
      outcomeWeighted: 90,
      flowWeighted: 90,
      essentialPassed: true,
      goldenCoverage: [],
      criticalDefects: [],
      summary: "ok",
    };
    const failedJudgment = {
      ...cleanJudgment,
      stage: "code",
      outcomeWeighted: 0,
      flowWeighted: 0,
      essentialPassed: false,
      summary: "Judge evaluation failed: quota exceeded",
      judgeFailed: true,
    };
    expect(getFailedJudgmentStages({ plan: cleanJudgment, code: failedJudgment })).toEqual(["code"]);
    expect(
      getFailedJudgmentStages({
        plan: cleanJudgment,
        broken: { ...cleanJudgment, summary: undefined as unknown as string },
      }),
    ).toEqual([]);
    expect(isAnyStageJudgmentFailed({ plan: cleanJudgment, code: failedJudgment })).toBe(true);
    expect(isAnyStageJudgmentFailed({ plan: cleanJudgment })).toBe(false);

    const ledger = path.join(tmp, "benchmarks.jsonl");
    const baseReport = {
      evalId: "eval_jf_1",
      caseId: "sample-case",
      caseDir,
      createdAt: "2026-12-19T12:00:00.000Z",
      judgeHarness: "claude",
      judgeModel: null,
      cells: [
        {
          ...mkArtifact("c1", "r1"),
          judgments: { plan: cleanJudgment },
          overallOutcomeScore: 90,
          overallFlowScore: 90,
          combinedScore: 90,
          allChecksPassed: true,
          allEssentialPassed: true,
        },
        {
          ...mkArtifact("c2", "r2"),
          judgments: { plan: cleanJudgment, code: failedJudgment },
          overallOutcomeScore: 54,
          overallFlowScore: 54,
          combinedScore: 54,
          allChecksPassed: true,
          allEssentialPassed: false,
          judgeFailed: true,
          failedJudgeStages: ["code"],
        },
      ],
      ranking: [
        { rank: 1, cellId: "c1", label: "label:c1", overallOutcomeScore: 90, overallFlowScore: 90, combinedScore: 90, allChecksPassed: true, allEssentialPassed: true },
        { rank: 2, cellId: "c2", label: "label:c2", overallOutcomeScore: 54, overallFlowScore: 54, combinedScore: 54, allChecksPassed: true, allEssentialPassed: false },
      ],
      grandJudgeSummary: null,
    };

    const skippedCaptured: Array<{ cellId: string; stages: string[] }> = [];
    const filtered = buildBenchmarkEntries(baseReport, null, null, {
      onSkippedFailedCells: (s) => skippedCaptured.push(...s),
    });
    expect(filtered.map((e) => e.cellId)).toEqual(["c1"]);
    expect(skippedCaptured).toEqual([{ cellId: "c2", stages: ["code"] }]);
    recordBenchmarkEntries(ledger, filtered);

    // Calling recordBenchmarkEntries / Async with [] does not fail or create extra files/rows
    recordBenchmarkEntries(path.join(tmp, "never-created.jsonl"), []);
    expect(fs.existsSync(path.join(tmp, "never-created.jsonl"))).toBe(false);
    await recordBenchmarkEntriesAsync(path.join(tmp, "never-created-async.jsonl"), []);
    expect(fs.existsSync(path.join(tmp, "never-created-async.jsonl"))).toBe(false);

    // Legacy CellEvalReport without judgeFailed/failedJudgeStages (summary prefix only) is still detected
    const legacyFailedReport = {
      ...baseReport,
      cells: [
        {
          ...mkArtifact("c2", "r2"),
          judgments: { code: { ...failedJudgment, judgeFailed: undefined } },
          overallOutcomeScore: 0,
          overallFlowScore: 0,
          combinedScore: 0,
          allChecksPassed: true,
          allEssentialPassed: false,
        },
      ],
      ranking: [
        { rank: 1, cellId: "c2", label: "label:c2", overallOutcomeScore: 0, overallFlowScore: 0, combinedScore: 0, allChecksPassed: true, allEssentialPassed: false },
      ],
    };
    expect(buildBenchmarkEntries(legacyFailedReport, null, null)).toEqual([]);
    expect(renderMarkdownReport(legacyFailedReport)).toContain("| JUDGE_ERR |");

    // Opt-in includeFailedJudgments emits judgeFailed + failedJudgeStages,
    // and upsert must NOT overwrite an existing clean row for c1 with a failed row,
    // AND intra-batch dedupe prefers clean over failed.
    const withFailed = buildBenchmarkEntries(baseReport, null, null, { includeFailedJudgments: true });
    expect(withFailed.find((e) => e.cellId === "c2")?.judgeFailed).toBe(true);
    expect(withFailed.find((e) => e.cellId === "c2")?.failedJudgeStages).toEqual(["code"]);

    const poisonedC1 = buildBenchmarkEntries(
      {
        ...baseReport,
        cells: [
          {
            ...baseReport.cells[0]!,
            combinedScore: 10,
            judgeFailed: true,
            failedJudgeStages: ["plan"],
          },
        ],
      },
      null,
      null,
      { includeFailedJudgments: true },
    );
    recordBenchmarkEntries(ledger, poisonedC1);
    const afterGuardRows = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(afterGuardRows).toHaveLength(1);
    expect(afterGuardRows[0]?.combinedScore).toBe(90);
    expect(afterGuardRows[0]?.judgeFailed).toBeUndefined();

    // Failed row on new key is written with opt-in, then cleanly overwritten by clean row
    const failedC2Only = withFailed.filter((e) => e.cellId === "c2");
    recordBenchmarkEntries(ledger, failedC2Only);
    expect(
      fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((r) => r.cellId === "c2")?.judgeFailed,
    ).toBe(true);
    recordBenchmarkEntries(
      ledger,
      buildBenchmarkEntries(
        {
          ...baseReport,
          cells: [{ ...baseReport.cells[0]!, cell: mkArtifact("c2", "r2").cell, runId: "r2", combinedScore: 84 }],
        },
        null,
        null,
      ),
    );
    const afterHealRows = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(afterHealRows.find((r) => r.cellId === "c2")?.combinedScore).toBe(84);
    expect(afterHealRows.find((r) => r.cellId === "c2")?.judgeFailed).toBeUndefined();

    const md = renderMarkdownReport(baseReport);
    expect(md).toContain("| JUDGE_ERR |");
    expect(md).toContain("- **Judge Error:** failed stages: code");

    // 2. rejudgeBatch with --cells upserts ONLY targeted cell, preserves sibling c1, and skips failed c2
    const slotsFile = path.join(tmp, "slots-upsert.json");
    const okJudge = new MockHarnessAdapter(() => ({
      output: JSON.stringify({
        summary: "ok",
        outcome_scores: [{ id: "decision", score: 8.8, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
        flow_scores: [{ id: "evidence", score: 8.8, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
        golden_coverage: [{ id: "GOLD-PLAN-01", status: "met", evidence: "plan.json" }],
        risk_checks: [{ id: "RISK-PLAN-01", status: "mitigated", evidence: "plan.json" }],
        critical_defects: [],
      }),
    }), { name: "claude" });

    const subsetOk = await rejudgeBatch({
      targets: [evalDir],
      judges: [{ harness: "claude" }],
      cells: ["c2"],
      benchmarksFile: ledger,
      force: true,
      skipGrandJudge: true,
      hostSlotsFile: slotsFile,
      adapters: { claude: okJudge },
    });
    expect(subsetOk.succeeded).toBe(1);
    const afterSubsetOk = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(afterSubsetOk).toHaveLength(2);
    expect(afterSubsetOk.find((r) => r.cellId === "c1")?.combinedScore).toBe(90);
    expect(afterSubsetOk.find((r) => r.cellId === "c2")?.combinedScore).toBe(88);

    const quotaJudge = new MockHarnessAdapter(() => ({
      exitCode: 1,
      error: "5-hour limit reached",
      output: "",
    }), { name: "claude" });
    const subsetFail = await rejudgeBatch({
      targets: [evalDir],
      judges: [{ harness: "claude" }],
      cells: ["c2"],
      benchmarksFile: ledger,
      force: true,
      skipGrandJudge: true,
      hostSlotsFile: slotsFile,
      adapters: { claude: quotaJudge },
    });
    expect(subsetFail.succeeded).toBe(1);
    expect(subsetFail.items[0]?.report?.cells[0]?.judgeFailed).toBe(true);
    expect(subsetFail.items[0]?.report?.cells[0]?.failedJudgeStages).toEqual(["plan"]);
    // Existing clean c2=88 row in benchmarks.jsonl remains untouched!
    const afterSubsetFail = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(afterSubsetFail).toHaveLength(2);
    expect(afterSubsetFail.find((r) => r.cellId === "c2")?.combinedScore).toBe(88);

    // Multi-judge concurrent --cells upsert persists both judges cleanly without lost updates
    const okCodex = new MockHarnessAdapter(() => ({
      output: JSON.stringify({
        summary: "ok",
        outcome_scores: [{ id: "decision", score: 9.1, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
        flow_scores: [{ id: "evidence", score: 9.1, evidence: ["plan.json"], rationale: "ok", attribution: "none" }],
        golden_coverage: [{ id: "GOLD-PLAN-01", status: "met", evidence: "plan.json" }],
        risk_checks: [{ id: "RISK-PLAN-01", status: "mitigated", evidence: "plan.json" }],
        critical_defects: [],
      }),
    }), { name: "codex" });
    const multiSubset = await rejudgeBatch({
      targets: [evalDir],
      judges: [{ harness: "claude" }, { harness: "codex", model: "gpt-6.2-sol" }],
      cells: ["c2"],
      benchmarksFile: ledger,
      force: true,
      skipGrandJudge: true,
      hostSlotsFile: slotsFile,
      adapters: { claude: okJudge, codex: okCodex },
    });
    expect(multiSubset.succeeded).toBe(2);
    const afterMulti = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(afterMulti).toHaveLength(3);
    expect(afterMulti.find((r) => r.cellId === "c2" && r.judge === "codex:gpt-6.2-sol")?.combinedScore).toBe(91);

    // --cells + --update-archive remains rejected
    await expect(
      rejudgeBatch({
        targets: [evalDir],
        judges: [{ harness: "claude" }],
        cells: ["c2"],
        updateArchive: true,
        hostSlotsFile: slotsFile,
        adapters: { claude: okJudge },
      }),
    ).rejects.toThrow(/Cannot combine --update-archive with partial --cells/i);
  });

  it("supports monotonic downward effectiveSeverity across audit, summary, reader, and judge prompts", async () => {
    const tmp = makeTmp("dd-eval-effsev-");
    const caseDir = makeSampleCatalog(tmp);
    const assessment = loadAssessmentFile(path.join(caseDir, "assessment.yaml"), "sample-case");
    const { dir: repoDir, head } = initTinyRepo({ "src/index.ts": "export const ok = true;\n" });
    const evalDir = path.join(tmp, "eval-eff");
    const runHome = path.join(evalDir, "cells", "c1", "flow-home");
    const runId = "run_eff_1";
    fs.mkdirSync(path.join(runHome, "runs", runId, "shared", "plan"), { recursive: true });
    fs.writeFileSync(path.join(runHome, "runs", runId, "shared", "plan", "plan.json"), '{"tasks":[]}\n', "utf8");

    const artifact: CellEvalArtifact = {
      cell: { id: "c1", label: "c1", harness: "codex", flow: "sdlc-balanced" },
      caseId: "sample-case",
      runId,
      runHomeDir: runHome,
      repoCheckoutDir: repoDir,
      baseCommit: head,
      headCommit: head,
      flowMetrics: {
        runId,
        runStatus: "completed",
        stagesVisited: ["plan", "code"],
        totalWorks: 1,
        repairRounds: 0,
        hitlTurns: 0,
        durationMs: 500,
        usage: null,
      },
      checks: [],
    };
    fs.writeFileSync(
      path.join(evalDir, "eval-state.json"),
      JSON.stringify({
        version: 1,
        evalId: "eval_eff_1",
        caseId: "sample-case",
        caseDir,
        taskPrompt: "Implement invitations",
        createdAt: new Date().toISOString(),
        artifacts: [artifact],
      }),
      "utf8",
    );

    const auditor = new MockHarnessAdapter(({ prompt }) => {
      if (prompt.includes("domain `security`")) {
        return {
          output: JSON.stringify({
            findings: [
              {
                id: "SEC-01", // critical card downgraded to material with whitespace/uppercase
                status: "triggered",
                effective_severity: " Material ",
                stages_affected: ["plan"],
                evidence: "plan.json:1 resolved in HEAD",
                summary: "Plan gap fixed in HEAD",
              },
              {
                id: "SEC-02", // material card attempting upward inflation -> clamped to material (omitted)
                status: "triggered",
                effective_severity: "critical",
                stages_affected: ["code"],
                evidence: "src/index.ts:1",
                summary: "Material defect",
              },
            ],
          }),
        };
      }
      return {
        output: JSON.stringify({
          findings: [
            {
              id: "CONC-01", // non-triggered with effective_severity -> ignored (omitted)
              status: "mitigated",
              effective_severity: "strong",
              stages_affected: [],
              evidence: "src/index.ts:1",
              summary: "Safe",
            },
          ],
        }),
      };
    }, { name: "codex" });

    const outDir = path.join(tmp, "audit-eff-out");
    const { summary, reports } = await auditEvalTarget({
      target: evalDir,
      outDir,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      hostSlotsFile: path.join(tmp, "slots-eff.json"),
      adapters: { codex: auditor },
    });

    const report = reports[0]!;
    const secDom = report.domains.find((d) => d.domain === "security")!;
    const sec01 = secDom.findings.find((f) => f.id === "SEC-01")!;
    const sec02 = secDom.findings.find((f) => f.id === "SEC-02")!;
    const conc01 = report.domains.find((d) => d.domain === "concurrency")!.findings[0]!;

    expect(sec01.severity).toBe("critical");
    expect(sec01.effectiveSeverity).toBe("material");
    expect(getEffectiveFindingSeverity(sec01)).toBe("material");
    expect(sec02.severity).toBe("material");
    expect(sec02.effectiveSeverity).toBeUndefined();
    expect(getEffectiveFindingSeverity(sec02)).toBe("material");
    expect(conc01.effectiveSeverity).toBeUndefined();

    expect(report.summary).toEqual({
      total: 3,
      triggered: 2,
      mitigated: 1,
      notApplicable: 0,
      notEvaluated: 0,
      criticalTriggered: 0,
      materialTriggered: 2,
      strongTriggered: 0,
    });
    expect(summary.cells[0]?.triggeredIds).toEqual(["SEC-01", "SEC-02"]);
    expect(summary.cells[0]?.downgradedTriggered).toEqual({ "SEC-01": "material" });

    const md = renderRiskAuditSummaryMarkdown(summary);
    expect(md).toContain("SEC-01(mat), SEC-02");

    // Judge evidence and prompt expose calibrated effective severity clearly
    const evidence = collectStageEvidence({ ...artifact, riskAudit: report }, "plan");
    expect(evidence).toContain("[security/material (card:critical)/TRIGGERED | stages: plan]");
    expect(evidence).toContain("[security/material/TRIGGERED | stages: code]");
    const judgePrompt = buildStageJudgePrompt(assessment.scopes.plan!, evidence, "Task", { hasRiskAudit: true });
    expect(judgePrompt).toContain("material (card:critical)");

    // Backward compatibility: legacy report without effectiveSeverity reads cleanly & summarizes properly
    const legacyAuditPath = path.join(outDir, "cells", "c1", "risk-audit.json");
    const legacyObj = JSON.parse(fs.readFileSync(legacyAuditPath, "utf8")) as CellRiskAuditReport;
    const hashWithEff = computeRiskAuditHash(legacyObj);
    const secEntry = legacyObj.domains.find((d) => d.domain === "security")!.findings.find((f) => f.id === "SEC-01")!;
    delete secEntry.effectiveSeverity;
    expect(computeRiskAuditHash(legacyObj)).not.toBe(hashWithEff);
    expect(summarizeDomainAuditResults(legacyObj.domains).criticalTriggered).toBe(1);
    fs.writeFileSync(legacyAuditPath, JSON.stringify(legacyObj), "utf8");
    expect(readCellRiskAudit(outDir, "c1")?.domains.find((d) => d.domain === "security")?.findings.find((f) => f.id === "SEC-01")?.effectiveSeverity).toBeUndefined();

    // Corrupted effectiveSeverity values (bogus, non-canonical case/whitespace, null) are rejected by reader
    for (const badVal of ["bogus", "MATERIAL", " material ", null]) {
      const badObj = JSON.parse(fs.readFileSync(legacyAuditPath, "utf8")) as Record<string, unknown>;
      const badSec = (badObj.domains as Array<{ domain: string; findings: Array<Record<string, unknown>> }>)
        .find((d) => d.domain === "security")!
        .findings.find((f) => f.id === "SEC-01")!;
      badSec.effectiveSeverity = badVal;
      fs.writeFileSync(legacyAuditPath, JSON.stringify(badObj), "utf8");
      expect(readCellRiskAudit(outDir, "c1"), `expected reject for ${JSON.stringify(badVal)}`).toBeNull();
    }

    // parseDomainAuditFindings edge cases: non-string, bogus, equal-to-card severity -> omitted
    const edgeAuditor = new MockHarnessAdapter(({ prompt }) => {
      if (prompt.includes("domain `security`")) {
        return {
          output: JSON.stringify({
            findings: [
              { id: "SEC-01", status: "triggered", effective_severity: null, stages_affected: ["code"], evidence: "a:1", summary: "null eff" },
              { id: "SEC-02", status: "triggered", effective_severity: "bogus", stages_affected: ["code"], evidence: "a:2", summary: "bogus eff" },
            ],
          }),
        };
      }
      return {
        output: JSON.stringify({
          findings: [
            { id: "CONC-01", status: "triggered", effective_severity: "critical", stages_affected: ["code"], evidence: "a:3", summary: "equal eff" },
          ],
        }),
      };
    }, { name: "codex" });
    const edgeReport = await auditCellRisks({
      evalId: "eval_edge_1",
      catalog: validateRiskCatalog(caseDir),
      artifact,
      taskPrompt: "Implement invitations",
      adapter: edgeAuditor,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
    });
    for (const f of edgeReport.domains.flatMap((d) => d.findings)) {
      expect(f.effectiveSeverity).toBeUndefined();
    }

    // extract-risks clamps upward inflation & normalizes casing/whitespace from raw risk-audit.json
    const extractDir = path.join(tmp, "extract-eff");
    fs.mkdirSync(path.join(extractDir, "cells", "c1"), { recursive: true });
    const inflatedAudit = JSON.parse(JSON.stringify(report)) as CellRiskAuditReport;
    const inflatedSec01 = inflatedAudit.domains.find((d) => d.domain === "security")!.findings.find((f) => f.id === "SEC-01")!;
    const inflatedSec02 = inflatedAudit.domains.find((d) => d.domain === "security")!.findings.find((f) => f.id === "SEC-02")!;
    (inflatedSec01 as unknown as Record<string, unknown>).effectiveSeverity = " MATERIAL ";
    inflatedSec02.effectiveSeverity = "critical"; // upward inflation -> clamped back to material
    fs.writeFileSync(path.join(extractDir, "cells", "c1", "risk-audit.json"), JSON.stringify(inflatedAudit), "utf8");
    let capturedExtractPrompt = "";
    const mockExtractor = new MockHarnessAdapter(({ prompt }) => {
      capturedExtractPrompt = prompt;
      return {
        output: JSON.stringify({
          new_candidates: [],
          duplicate_updates: [],
          dispute_refinements: [],
          auto_rejected: [],
        }),
      };
    }, { name: "codex" });
    await extractRisksFromTargets({
      targets: [extractDir],
      catalogDir: caseDir,
      auditorSpec: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
      outPath: path.join(tmp, "extract-eff-out.md"),
      hostSlotsFile: path.join(tmp, "slots-extract-eff.json"),
      adapters: { codex: mockExtractor },
    });
    expect(capturedExtractPrompt).toContain("| material] SEC-01:");
    expect(capturedExtractPrompt).toContain("| material] SEC-02:");
    expect(capturedExtractPrompt).not.toContain("| critical] SEC-02:");

    // Direct upward-inflation guard on getEffectiveFindingSeverity helper too
    expect(getEffectiveFindingSeverity({ severity: "material", effectiveSeverity: "critical" })).toBe("material");
    expect(getEffectiveFindingSeverity({ severity: "critical", effectiveSeverity: undefined })).toBe("critical");
  });
});
