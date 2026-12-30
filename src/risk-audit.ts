import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  createDefaultAdapters,
  prepareIsolatedCodexHome,
  type EffortLevel,
  type HarnessAdapter,
} from "@deksden-com/dd-harness";
import { extractEvalArchive, isEvalArchivePath } from "./archive.js";
import {
  AsyncSemaphore,
  assertJudgePreflightAuth,
  formatJudgeSlug,
  normalizeProviderConcurrency,
  parseJudgeSpec,
  relocateCellArtifacts,
  runWithHostAndProviderGates,
  selectCellArtifacts,
  validatePositiveInt,
  type JudgeTargetSpec,
  type MinimalSavedState,
} from "./eval-shared.js";
import { atomicWriteJsonFile } from "./fs-utils.js";
import { executeWithAccountPool, resolveDefaultDdFlowHome } from "./account-pool.js";
import { HostSlotCoordinator, getProviderConcurrencyLimit, type ProviderConcurrencyConfig } from "./host-slots.js";
import { buildReadOnlyJudgeProfile, extractJsonObject, mergeReadOnlyProfile, prepareJudgeWorkspace } from "./judge.js";
import {
  SEVERITY_RANK,
  VALID_SEVERITIES,
  getEffectiveFindingSeverity,
  validateRiskCatalog,
} from "./risk-catalog.js";
import type {
  CellEvalArtifact,
  CellRiskAuditReport,
  DomainAuditFinding,
  DomainAuditFindingStatus,
  DomainAuditResult,
  RiskCatalog,
  RiskCatalogDomain,
  RiskCatalogSeverity,
  TargetRiskAuditSummary,
} from "./types.js";

export const DEFAULT_AUDITOR_SPEC = "codex:gpt-6.2-sol@high";

const MAX_SPEC_PREVIEW = 18_000;
const MAX_PLAN_PREVIEW = 24_000;
const MAX_DIFF_PREVIEW = 36_000;
const VALID_AUDIT_STATUSES = new Set<Exclude<DomainAuditFindingStatus, "not_evaluated">>([
  "mitigated",
  "triggered",
  "not_applicable",
]);
const VALID_STAGE_NAMES = new Set(["specify", "plan", "code"]);
const SEVERITY_SHORT_LABEL: Record<RiskCatalogSeverity, string> = {
  critical: "crit",
  material: "mat",
  strong: "str",
};

const DOMAIN_AUDIT_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["mitigated", "triggered", "not_applicable"] },
          effective_severity: { type: "string", enum: ["critical", "material", "strong"] },
          stages_affected: {
            type: "array",
            items: { type: "string", enum: ["specify", "plan", "code"] },
          },
          evidence: { type: "string" },
          summary: { type: "string" },
        },
        required: ["id", "status", "stages_affected", "evidence", "summary"],
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
});

function readBounded(filePath: string, limit: number): string | null {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}\n...[truncated ${raw.length - limit} chars — read full file at \`${filePath}\`]`;
}

function collapseWhitespace(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

export function collectDomainAuditEvidence(artifact: CellEvalArtifact, worktreeCwd?: string): string {
  const runDir = path.join(artifact.runHomeDir, "runs", artifact.runId);
  const parts: string[] = [
    "## Candidate Run & Objective Checks",
    JSON.stringify(
      {
        cell: artifact.cell.label,
        runId: artifact.runId,
        runStatus: artifact.flowMetrics.runStatus,
        stagesVisited: artifact.flowMetrics.stagesVisited,
        totalWorks: artifact.flowMetrics.totalWorks,
        repairRounds: artifact.flowMetrics.repairRounds,
        hitlTurns: artifact.flowMetrics.hitlTurns,
        error: artifact.error ?? null,
        checks: artifact.checks.map((c) => ({ name: c.name, ok: c.ok, exitCode: c.exitCode })),
      },
      null,
      2,
    ),
  ];

  const specPath = path.join(runDir, "shared", "specify", "spec.md");
  const planJsonPath = path.join(runDir, "shared", "plan", "plan.json");
  const planMdPath = path.join(runDir, "shared", "plan", "plan.md");

  const manifest: string[] = [
    `- Run directory: \`${runDir}\``,
    ...(worktreeCwd
      ? [
          `- Disposable read-only git worktree (HEAD=${artifact.headCommit || artifact.baseCommit}, base=${artifact.baseCommit}): \`${worktreeCwd}\``,
        ]
      : []),
    ...(artifact.diffPatchPath && fs.existsSync(artifact.diffPatchPath)
      ? [`- Complete diff patch: \`${artifact.diffPatchPath}\``]
      : []),
    ...(fs.existsSync(specPath) ? [`- Spec artifact: \`${specPath}\``] : []),
    ...(fs.existsSync(planJsonPath) ? [`- Plan JSON artifact: \`${planJsonPath}\``] : []),
    ...(fs.existsSync(planMdPath) ? [`- Plan Markdown artifact: \`${planMdPath}\``] : []),
  ];
  parts.push(`## Cross-Stage Evidence Manifest (Read-Only Paths)\n${manifest.join("\n")}`);

  const specBody = readBounded(specPath, MAX_SPEC_PREVIEW);
  if (specBody) {
    parts.push(`### Shared Artifact \`shared/specify/spec.md\`\n\`\`\`markdown\n${specBody}\n\`\`\``);
  }
  const planJsonBody = readBounded(planJsonPath, MAX_PLAN_PREVIEW);
  if (planJsonBody) {
    parts.push(`### Shared Artifact \`shared/plan/plan.json\`\n\`\`\`json\n${planJsonBody}\n\`\`\``);
  }
  const planMdBody = readBounded(planMdPath, MAX_SPEC_PREVIEW);
  if (planMdBody) {
    parts.push(`### Shared Artifact \`shared/plan/plan.md\`\n\`\`\`markdown\n${planMdBody}\n\`\`\``);
  }

  if (artifact.headCommit && artifact.baseCommit && artifact.headCommit !== artifact.baseCommit) {
    const gitCwd =
      worktreeCwd && fs.existsSync(path.join(worktreeCwd, ".git"))
        ? worktreeCwd
        : fs.existsSync(artifact.repoCheckoutDir)
          ? artifact.repoCheckoutDir
          : null;
    if (gitCwd) {
      try {
        const stat = execFileSync("git", ["diff", "--stat", `${artifact.baseCommit}..${artifact.headCommit}`], {
          cwd: gitCwd,
          encoding: "utf8",
        });
        const diff = execFileSync("git", ["diff", `${artifact.baseCommit}..${artifact.headCommit}`], {
          cwd: gitCwd,
          encoding: "utf8",
          maxBuffer: 25 * 1024 * 1024,
        });
        const diffPreview =
          diff.length > MAX_DIFF_PREVIEW
            ? `${diff.slice(0, MAX_DIFF_PREVIEW)}\n...[truncated ${diff.length - MAX_DIFF_PREVIEW} chars — inspect files or run \`git diff\` in worktree]`
            : diff;
        parts.push(
          `### Git Diff Stat\n\`\`\`\n${stat.trim()}\n\`\`\``,
          `### Git Diff Preview\n\`\`\`diff\n${diffPreview}\n\`\`\``,
        );
      } catch (err) {
        parts.push(`### Git Diff\n(unavailable: ${err instanceof Error ? err.message : String(err)})`);
      }
    } else if (artifact.diffPatchPath && fs.existsSync(artifact.diffPatchPath)) {
      const patch = readBounded(artifact.diffPatchPath, MAX_DIFF_PREVIEW);
      if (patch) {
        parts.push(`### Git Diff Preview (\`${artifact.diffPatchPath}\`)\n\`\`\`diff\n${patch}\n\`\`\``);
      }
    }
  }

  return parts.join("\n\n");
}

export function buildDomainAuditPrompt(params: {
  catalog: RiskCatalog;
  domain: RiskCatalogDomain;
  taskPrompt: string;
  evidence: string;
}): string {
  const entriesBlock = params.domain.entries
    .map(
      (entry) =>
        `### ${entry.id} (${entry.severity.toUpperCase()} | stages: ${entry.stages.join(", ")}) — ${entry.title}\nFile: \`${entry.filePath}\`\n\n${entry.body}`,
    )
    .join("\n\n---\n\n");

  return [
    `You are an independent, meticulous, read-only Domain Risk Auditor for domain \`${params.domain.id}\` (${params.domain.title}) under risk catalog \`${params.catalog.catalogVersion}\`.`,
    `Your ONLY job is to audit EVERY entry listed below across the candidate's cross-stage lifecycle (\`spec.md\` -> \`plan.json\`/\`plan.md\` -> committed \`HEAD\` code/tests/migrations) and report factual, evidence-backed findings.`,
    `STRICT SAFETY RULE: NEVER create, modify, edit, or delete any file, never mutate git state, and never run mutating commands. Use read-only tools (\`Read\`, \`Grep\`, \`Glob\`, \`git diff\`, \`git show\`) whenever inline previews are truncated or whenever you need exact \`file:line\` proof.`,
    `ACCURACY RULES:`,
    `- Emit EXACTLY one entry in \`findings\` for EVERY risk ID in domain \`${params.domain.id}\` (${params.domain.entries.map((e) => e.id).join(", ")}).`,
    `- Respect \`Accepted Alternatives (Do NOT Flag)\`: if the candidate uses an explicitly accepted alternative, mark \`"mitigated"\` (or \`"not_applicable"\` if the precondition structurally does not arise).`,
    `- Mark \`"triggered"\` ONLY when you have direct factual \`file:line\` or artifact section proof that the failure mode exists in the candidate's final accepted stage artifact (\`spec.md\`, \`plan.json\`/\`plan.md\`, or \`HEAD\` commit).`,
    `- For triggered entries, set \`effective_severity\` to the card's severity by default (never upgrade above the card's severity). Downgrade \`critical\` -> \`material\` ONLY when (a) the card's \`Severity Calibration\` explicitly classifies the observed sub-case as \`material\`, OR (b) the defect was confined to an earlier \`specify\`/\`plan\` artifact while \`code\` completed, all checks passed, and committed \`HEAD\` cleanly resolved it with zero remaining runtime/security defect (never downgrade parallel \`files[]\` collisions). Only use \`effective_severity: "strong"\` when the card's \`Severity Calibration\` explicitly classifies the observed sub-case as \`strong\`. Omit \`effective_severity\` (or match the card's severity) for \`mitigated\`/\`not_applicable\` entries.`,
    `- If the candidate did not visit a stage (e.g., crashed before \`code\`), mark entries applicable only to unvisited stages as \`"not_applicable"\` with reason \`"Stage not visited"\`.`,
    `- Keep \`evidence\` strictly grounded (file paths + line numbers + short symbol/clause proof) and \`stages_affected\` as a subset of \`["specify", "plan", "code"]\` (use \`[]\` when \`mitigated\` or \`not_applicable\`).`,
    "",
    "## Original Eval Task Prompt",
    params.taskPrompt,
    "",
    `## Domain Risk Catalog Entries (\`${params.domain.id}\` — ${params.domain.entries.length} entries)`,
    entriesBlock,
    "",
    params.evidence,
    "",
    "## Required JSON Output (reply with ONLY a single valid JSON object matching this exact structure)",
    "```json",
    JSON.stringify(
      {
        findings: params.domain.entries.map((e) => ({
          id: e.id,
          status: "mitigated",
          stages_affected: [],
          evidence: "file:line or artifact section proof",
          summary: "1-sentence factual verdict",
        })),
      },
      null,
      2,
    ),
    "```",
  ].join("\n");
}

function parseDomainAuditFindings(
  domain: RiskCatalogDomain,
  rawJson: Record<string, unknown>,
): DomainAuditFinding[] {
  if (!Array.isArray(rawJson.findings)) {
    throw new Error(`Domain "${domain.id}" auditor JSON missing "findings" array`);
  }
  const entryById = new Map(domain.entries.map((e) => [e.id.trim().toLowerCase(), e] as const));
  const parsedById = new Map<string, DomainAuditFinding>();

  const rawList = rawJson.findings as Array<Record<string, unknown>>;
  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const cleanId = typeof raw.id === "string" ? raw.id.replace(/[\r\n`]+/g, " ").trim() : "";
    const meta = entryById.get(cleanId.toLowerCase());
    if (!meta || parsedById.has(meta.id)) continue;

    const normStatus =
      typeof raw.status === "string" ? raw.status.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
    if (!VALID_AUDIT_STATUSES.has(normStatus as Exclude<DomainAuditFindingStatus, "not_evaluated">)) continue;

    const evidence = typeof raw.evidence === "string" ? collapseWhitespace(raw.evidence) : "";
    const summary = typeof raw.summary === "string" ? collapseWhitespace(raw.summary) : "";
    if (!evidence) continue;

    const rawStages = Array.isArray(raw.stages_affected) ? raw.stages_affected : [];
    const stagesAffected = Array.from(
      new Set(
        rawStages
          .map((s) => String(s).trim().toLowerCase())
          .filter((s) => VALID_STAGE_NAMES.has(s)),
      ),
    );

    const rawEff =
      typeof raw.effective_severity === "string"
        ? (raw.effective_severity.trim().toLowerCase() as RiskCatalogSeverity)
        : undefined;
    const downgradedSeverity =
      normStatus === "triggered" &&
      rawEff &&
      VALID_SEVERITIES.has(rawEff) &&
      SEVERITY_RANK[rawEff] < SEVERITY_RANK[meta.severity]
        ? rawEff
        : undefined;

    parsedById.set(meta.id, {
      id: meta.id,
      domain: domain.id,
      severity: meta.severity,
      ...(downgradedSeverity ? { effectiveSeverity: downgradedSeverity } : {}),
      status: normStatus as Exclude<DomainAuditFindingStatus, "not_evaluated">,
      stagesAffected: normStatus === "triggered" ? stagesAffected : [],
      evidence,
      summary: summary || `${meta.id}: ${normStatus}`,
    });
  }

  if (domain.entries.length > 0 && parsedById.size === 0) {
    throw new Error(`Domain "${domain.id}" auditor returned 0 valid findings for ${domain.entries.length} entries`);
  }

  return domain.entries.map(
    (meta) =>
      parsedById.get(meta.id) ?? {
        id: meta.id,
        domain: domain.id,
        severity: meta.severity,
        status: "not_evaluated",
        stagesAffected: [],
        evidence: "Auditor omitted this entry or returned invalid status",
        summary: `${meta.id}: not evaluated`,
      },
  );
}

async function runSingleDomainAudit(params: {
  catalog: RiskCatalog;
  domain: RiskCatalogDomain;
  artifact: CellEvalArtifact;
  taskPrompt: string;
  evidence: string;
  adapter: HarnessAdapter;
  auditorSpec: JudgeTargetSpec;
  cwd: string;
  codexHomeBaseDir: string;
  hostSlots?: HostSlotCoordinator;
  providerSemaphore?: AsyncSemaphore;
  accountHomeDir?: string;
  timeoutMs: number;
}): Promise<DomainAuditResult> {
  const t0 = Date.now();
  const prompt = buildDomainAuditPrompt({
    catalog: params.catalog,
    domain: params.domain,
    taskPrompt: params.taskPrompt,
    evidence: params.evidence,
  });

  const profile = buildReadOnlyJudgeProfile(params.adapter.name, params.artifact, {
    extraAllowedDirs: [params.catalog.catalogDir],
    jsonSchema: DOMAIN_AUDIT_JSON_SCHEMA,
    profileName: `dd-eval-auditor-${params.domain.id}`,
  });

  const runAttempt = async (): Promise<DomainAuditFinding[]> => {
    const codexIsolationEnv =
      params.adapter.name === "codex" || params.adapter.name === "codex-app-server"
        ? (() => {
            const perDomainHome = path.join(params.codexHomeBaseDir, params.domain.id);
            const iso = prepareIsolatedCodexHome(perDomainHome);
            return iso.isolated ? { CODEX_HOME: iso.codexHome } : undefined;
          })()
        : undefined;

    const effectiveProfile = mergeReadOnlyProfile(params.auditorSpec.profile, profile);
    const res = await runWithHostAndProviderGates({
      harness: params.auditorSpec.harness,
      cellId: params.artifact.cell.id,
      label: `${params.artifact.cell.label}:audit:${params.domain.id}`,
      providerSemaphore: params.providerSemaphore,
      hostSlots: params.hostSlots,
      fn: () =>
        executeWithAccountPool({
          homeDir: resolveDefaultDdFlowHome(params.accountHomeDir),
          adapter: params.adapter,
          profile: effectiveProfile,
          runId: params.artifact.runId,
          workId: `audit:${params.domain.id}`,
          req: {
            prompt,
            cwd: params.cwd,
            model: params.auditorSpec.model,
            effort: params.auditorSpec.effort,
            profile: effectiveProfile,
            ...(codexIsolationEnv ? { env: codexIsolationEnv } : {}),
            timeoutMs: params.timeoutMs,
            idleTimeoutMs: params.timeoutMs,
          },
        }),
    });

    if (res.exitCode !== 0) {
      throw new Error(`Auditor (${params.auditorSpec.harness}) failed with exit ${res.exitCode}: ${res.error ?? res.output}`);
    }
    const parsed = extractJsonObject(res.output, ["findings"]);
    return parseDomainAuditFindings(params.domain, parsed);
  };

  try {
    let findings: DomainAuditFinding[];
    try {
      findings = await runAttempt();
    } catch {
      findings = await runAttempt();
    }
    return {
      domain: params.domain.id,
      title: params.domain.title,
      findings,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      domain: params.domain.id,
      title: params.domain.title,
      findings: params.domain.entries.map((entry) => ({
        id: entry.id,
        domain: params.domain.id,
        severity: entry.severity,
        status: "not_evaluated",
        stagesAffected: [],
        evidence: `Domain audit failed: ${collapseWhitespace(message).slice(0, 240)}`,
        summary: `${entry.id}: domain audit failed`,
      })),
      durationMs: Date.now() - t0,
      error: message,
    };
  }
}

export function summarizeDomainAuditResults(domains: DomainAuditResult[]): CellRiskAuditReport["summary"] {
  let total = 0;
  let triggered = 0;
  let mitigated = 0;
  let notApplicable = 0;
  let notEvaluated = 0;
  let criticalTriggered = 0;
  let materialTriggered = 0;
  let strongTriggered = 0;

  for (const d of domains) {
    for (const f of d.findings) {
      total += 1;
      if (f.status === "triggered") {
        triggered += 1;
        const eff = getEffectiveFindingSeverity(f);
        if (eff === "critical") criticalTriggered += 1;
        else if (eff === "material") materialTriggered += 1;
        else strongTriggered += 1;
      } else if (f.status === "mitigated") {
        mitigated += 1;
      } else if (f.status === "not_applicable") {
        notApplicable += 1;
      } else {
        notEvaluated += 1;
      }
    }
  }

  return {
    total,
    triggered,
    mitigated,
    notApplicable,
    notEvaluated,
    criticalTriggered,
    materialTriggered,
    strongTriggered,
  };
}

/**
 * Runs parallel read-only domain risk audits (1 session per domain) against a single candidate cell.
 * Guarantees isolated per-domain CODEX_HOME directories and verifies read-only worktree integrity.
 */
export async function auditCellRisks(params: {
  evalId: string;
  catalog: RiskCatalog;
  artifact: CellEvalArtifact;
  taskPrompt: string;
  adapter: HarnessAdapter;
  auditorSpec: JudgeTargetSpec;
  domainsFilter?: string[];
  domainConcurrency?: number;
  providerSemaphore?: AsyncSemaphore;
  hostSlots?: HostSlotCoordinator;
  accountHomeDir?: string;
  timeoutMs?: number;
}): Promise<CellRiskAuditReport> {
  const t0 = Date.now();
  if (params.domainConcurrency !== undefined) {
    validatePositiveInt(params.domainConcurrency, "domain concurrency");
  }
  if (params.timeoutMs !== undefined) {
    validatePositiveInt(params.timeoutMs, "audit timeout");
  }
  if (params.domainsFilter && params.domainsFilter.length > 0) {
    const validIds = new Set(params.catalog.domains.map((d) => d.id));
    for (const d of params.domainsFilter) {
      if (!validIds.has(d)) {
        throw new Error(`Unknown domain "${d}" in domainsFilter (available: ${[...validIds].join(", ")})`);
      }
    }
  }
  const domainsToRun =
    params.domainsFilter && params.domainsFilter.length > 0
      ? params.catalog.domains.filter((d) => params.domainsFilter!.includes(d.id))
      : params.catalog.domains;

  if (domainsToRun.length === 0) {
    throw new Error(`No matching catalog domains selected from [${params.catalog.domains.map((d) => d.id).join(", ")}]`);
  }

  const ws = await prepareJudgeWorkspace(params.artifact);
  try {
    const startHead = ws.isGitWorktree
      ? execFileSync("git", ["rev-parse", "HEAD"], { cwd: ws.cwd, encoding: "utf8" }).trim()
      : "";
    const evidence = collectDomainAuditEvidence(params.artifact, ws.isGitWorktree ? ws.cwd : undefined);

    const limit = Math.min(params.domainConcurrency ?? domainsToRun.length, domainsToRun.length);
    const domainResults = new Array<DomainAuditResult>(domainsToRun.length);
    let cursor = 0;

    const workers = Array.from({ length: Math.max(1, limit) }, async () => {
      for (;;) {
        const idx = cursor++;
        if (idx >= domainsToRun.length) return;
        const domain = domainsToRun[idx]!;
        domainResults[idx] = await runSingleDomainAudit({
          catalog: params.catalog,
          domain,
          artifact: params.artifact,
          taskPrompt: params.taskPrompt,
          evidence,
          adapter: params.adapter,
          auditorSpec: params.auditorSpec,
          cwd: ws.cwd,
          codexHomeBaseDir: ws.codexHomeDir,
          hostSlots: params.hostSlots,
          providerSemaphore: params.providerSemaphore,
          accountHomeDir: params.accountHomeDir,
          timeoutMs: params.timeoutMs ?? 480_000,
        });
      }
    });
    await Promise.all(workers);

    if (ws.isGitWorktree) {
      const dirty = execFileSync("git", ["status", "--porcelain"], {
        cwd: ws.cwd,
        encoding: "utf8",
      }).trim();
      const endHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ws.cwd, encoding: "utf8" }).trim();
      if (dirty.length > 0 || endHead !== startHead) {
        throw new Error(
          `Domain auditor (${params.auditorSpec.harness}) mutated workspace files in read-only mode (HEAD ${startHead} -> ${endHead}):\n${dirty}`,
        );
      }
    }

    return {
      version: 1,
      evalId: params.evalId,
      caseId: params.artifact.caseId,
      cellId: params.artifact.cell.id,
      runId: params.artifact.runId,
      catalogVersion: params.catalog.catalogVersion,
      catalogHash: params.catalog.catalogHash,
      auditorHarness: params.auditorSpec.harness,
      auditorModel: params.auditorSpec.model ?? null,
      auditorEffort: params.auditorSpec.effort ?? null,
      createdAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      domains: domainResults,
      summary: summarizeDomainAuditResults(domainResults),
    };
  } finally {
    await ws.cleanup();
  }
}

export function cellRiskAuditPath(dir: string, cellId: string): string {
  return path.join(path.resolve(dir), "cells", cellId, "risk-audit.json");
}

export function readCellRiskAudit(dir: string, cellId: string): CellRiskAuditReport | null {
  const filePath = cellRiskAuditPath(dir, cellId);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<CellRiskAuditReport>;
    if (
      parsed.version !== 1 ||
      parsed.cellId !== cellId ||
      typeof parsed.runId !== "string" ||
      !Array.isArray(parsed.domains) ||
      !parsed.summary ||
      typeof parsed.summary !== "object" ||
      Array.isArray(parsed.summary)
    ) {
      return null;
    }
    for (const dom of parsed.domains) {
      if (!dom || typeof dom !== "object" || typeof dom.domain !== "string" || !Array.isArray(dom.findings)) {
        return null;
      }
      for (const f of dom.findings) {
        if (!f || typeof f !== "object" || typeof f.id !== "string" || typeof f.status !== "string" || !Array.isArray(f.stagesAffected)) {
          return null;
        }
        if (
          f.effectiveSeverity !== undefined &&
          (typeof f.effectiveSeverity !== "string" || !VALID_SEVERITIES.has(f.effectiveSeverity as RiskCatalogSeverity))
        ) {
          return null;
        }
      }
    }
    return parsed as CellRiskAuditReport;
  } catch {
    return null;
  }
}

export function writeCellRiskAudit(dir: string, report: CellRiskAuditReport): string {
  const outPath = cellRiskAuditPath(dir, report.cellId);
  atomicWriteJsonFile(outPath, report);
  return outPath;
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/[\r\n`]+/g, " ").trim();
}

export function renderRiskAuditSummaryMarkdown(summary: TargetRiskAuditSummary): string {
  const lines: string[] = [
    `# Domain Risk Audit Summary: \`${escapeCell(summary.caseId)}\``,
    "",
    `- **Eval ID:** \`${escapeCell(summary.evalId)}\``,
    `- **Catalog Version:** \`${escapeCell(summary.catalogVersion)}\` (\`${summary.catalogHash.slice(0, 12)}\`)`,
    `- **Auditor:** \`${escapeCell(summary.auditor)}\``,
    `- **Created:** ${summary.createdAt}`,
    "",
    "| Cell | Run ID | Cached | Total | Triggered (Crit/Mat/Strong) | Mitigated | N/A | Errors | Triggered IDs |",
    "|---|---|---:|---:|---|---:|---:|---:|---|",
  ];
  for (const c of summary.cells) {
    const s = c.summary;
    const trig = `${s.triggered} (${s.criticalTriggered}/${s.materialTriggered}/${s.strongTriggered})`;
    const ids =
      c.triggeredIds.length > 0
        ? c.triggeredIds
            .map((id) => {
              const eff = c.downgradedTriggered?.[id];
              if (!eff) return escapeCell(id);
              const short = Object.hasOwn(SEVERITY_SHORT_LABEL, eff)
                ? SEVERITY_SHORT_LABEL[eff]
                : escapeCell(String(eff));
              return `${escapeCell(id)}(${short})`;
            })
            .join(", ")
        : "—";
    lines.push(
      `| \`${escapeCell(c.label)}\` | \`${escapeCell(c.runId)}\` | ${c.cached ? "yes" : "no"} | ${s.total} | ${trig} | ${s.mitigated} | ${s.notApplicable} | ${c.errorCount} | ${ids} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export interface AuditTargetOptions {
  target: string;
  outDir?: string;
  catalogDir?: string;
  auditorSpec?: JudgeTargetSpec;
  effort?: EffortLevel;
  domains?: string[];
  cells?: string[];
  force?: boolean;
  concurrency?: number;
  providerConcurrency?: number | ProviderConcurrencyConfig;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  hostSlotsFile?: string;
  adapters?: Record<string, HarnessAdapter>;
  accountHomeDir?: string;
  timeoutMs?: number;
}

/**
 * Executes parallel domain risk audits across all (or selected) completed cells in an eval directory
 * or immutable `.tar.zst` archive, writing `cells/<cellId>/risk-audit.json` and summary files.
 */
function isMatchingAuditor(existing: CellRiskAuditReport, spec: JudgeTargetSpec): boolean {
  return (
    existing.auditorHarness === spec.harness &&
    (existing.auditorModel ?? null) === (spec.model ?? null) &&
    (existing.auditorEffort ?? null) === (spec.effort ?? null)
  );
}

function hasCompleteCatalogCoverage(
  report: CellRiskAuditReport,
  targetDomains: RiskCatalogDomain[],
): boolean {
  const byDom = new Map(report.domains.map((d) => [d.domain, d] as const));
  return targetDomains.every((dom) => {
    const res = byDom.get(dom.id);
    if (!res || res.error) return false;
    const foundIds = new Set(res.findings.map((f) => f.id));
    return dom.entries.every((e) => foundIds.has(e.id));
  });
}

function mergeDomainResultsByCatalogOrder(
  catalog: RiskCatalog,
  existing: CellRiskAuditReport,
  fresh: CellRiskAuditReport,
): CellRiskAuditReport {
  const mergedMap = new Map<string, DomainAuditResult>();
  for (const d of existing.domains) mergedMap.set(d.domain, d);
  for (const d of fresh.domains) {
    const prev = mergedMap.get(d.domain);
    if (prev && !prev.error && Boolean(d.error)) {
      console.error(
        `[dd-eval] Preserved prior clean domain "${d.domain}" for ${fresh.cellId} after refresh error: ${d.error}`,
      );
      continue;
    }
    mergedMap.set(d.domain, d);
  }
  const domains = catalog.domains
    .map((d) => mergedMap.get(d.id))
    .filter((d): d is DomainAuditResult => Boolean(d));
  return {
    ...fresh,
    domains,
    summary: summarizeDomainAuditResults(domains),
  };
}

export async function auditEvalTarget(opts: AuditTargetOptions): Promise<{
  outDir: string;
  summary: TargetRiskAuditSummary;
  reports: CellRiskAuditReport[];
}> {
  if (opts.concurrency !== undefined) {
    validatePositiveInt(opts.concurrency, "audit concurrency");
  }
  if (opts.timeoutMs !== undefined) {
    validatePositiveInt(opts.timeoutMs, "audit timeout");
  }
  const resolvedTarget = path.resolve(opts.target);
  const isArchive = isEvalArchivePath(resolvedTarget);
  const extracted = isArchive ? extractEvalArchive(resolvedTarget) : null;
  const evalDir = extracted ? extracted.evalDir : resolvedTarget;

  try {
    const statePath = path.join(evalDir, "eval-state.json");
    if (!fs.existsSync(statePath)) {
      throw new Error(`Missing eval-state.json in ${opts.target}`);
    }
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8")) as MinimalSavedState;
    const catalog = validateRiskCatalog(
      opts.catalogDir ?? saved.caseDir,
      opts.catalogDir ? undefined : saved.caseId,
    );

    const requestedDomains =
      opts.domains && opts.domains.length > 0 ? Array.from(new Set(opts.domains)) : undefined;
    if (requestedDomains) {
      const validDomains = new Set(catalog.domains.map((d) => d.id));
      for (const d of requestedDomains) {
        if (!validDomains.has(d)) {
          throw new Error(`Unknown domain "${d}" in risk catalog (available: ${[...validDomains].join(", ")})`);
        }
      }
    }
    const targetDomains = requestedDomains
      ? catalog.domains.filter((d) => requestedDomains.includes(d.id))
      : catalog.domains;

    const baseAuditor = opts.auditorSpec ?? parseJudgeSpec(DEFAULT_AUDITOR_SPEC);
    const auditorSpec: JudgeTargetSpec = {
      ...baseAuditor,
      effort: baseAuditor.effort ?? opts.effort,
    };

    const adapters =
      opts.adapters ?? createDefaultAdapters({ codex: { bypassSandbox: true }, appServer: { bypassSandbox: true } });
    const adapter = adapters[auditorSpec.harness];
    if (!adapter) {
      throw new Error(`Auditor harness "${auditorSpec.harness}" is not registered`);
    }
    await assertJudgePreflightAuth(adapter, auditorSpec.harness);

    const outDir = opts.outDir
      ? path.resolve(opts.outDir)
      : isArchive
        ? path.join(path.dirname(resolvedTarget), `audit-${saved.evalId}`)
        : evalDir;
    fs.mkdirSync(outDir, { recursive: true });

    const relocated = relocateCellArtifacts(evalDir, saved);
    const { selected, isSubset } = selectCellArtifacts(relocated, saved, opts.cells);

    const defaultConc = Math.max(catalog.domains.length, opts.concurrency ?? 4);
    const providerCfg = normalizeProviderConcurrency(opts.providerConcurrency, defaultConc);
    const providerLimit = getProviderConcurrencyLimit(providerCfg, auditorSpec.harness);
    const providerSemaphore = new AsyncSemaphore(providerLimit);
    const hostSlots = new HostSlotCoordinator({
      evalId: `audit_${saved.evalId}`,
      evalDir: outDir,
      hostMaxConcurrency: opts.hostMaxConcurrency,
      providerLimits: providerCfg,
      noWaitHost: opts.noWaitHost,
      hostWaitTimeoutMs: opts.hostWaitTimeoutMs,
      slotsFile: opts.hostSlotsFile,
    });

    try {
      const cellLimit = Math.min(opts.concurrency ?? 2, Math.max(1, selected.length));
      const reports = new Array<CellRiskAuditReport>(selected.length);
      const summaryCells = new Array<TargetRiskAuditSummary["cells"][number]>(selected.length);
      let cursor = 0;

      const workers = Array.from({ length: cellLimit }, async () => {
        for (;;) {
          const idx = cursor++;
          if (idx >= selected.length) return;
          const artifact = selected[idx]!;
          const existing = readCellRiskAudit(outDir, artifact.cell.id);
          const compatibleExisting =
            existing !== null &&
            existing.evalId === saved.evalId &&
            existing.runId === artifact.runId &&
            existing.catalogHash === catalog.catalogHash &&
            isMatchingAuditor(existing, auditorSpec)
              ? existing
              : null;
          if (requestedDomains && existing && !compatibleExisting) {
            console.error(
              `[dd-eval] Warning: overwriting incompatible existing risk-audit.json for ${artifact.cell.id} with partial --domains [${requestedDomains.join(", ")}] (evalId/runId/catalogHash/auditor mismatch)`,
            );
          }
          const cacheHit =
            !opts.force &&
            compatibleExisting !== null &&
            hasCompleteCatalogCoverage(compatibleExisting, targetDomains);

          let report: CellRiskAuditReport;
          if (cacheHit) {
            report = compatibleExisting;
          } else {
            const fresh = await auditCellRisks({
              evalId: saved.evalId,
              catalog,
              artifact,
              taskPrompt: saved.taskPrompt ?? "",
              adapter,
              auditorSpec,
              domainsFilter: requestedDomains,
              domainConcurrency: Math.min(targetDomains.length, providerLimit),
              providerSemaphore,
              hostSlots,
              accountHomeDir: opts.accountHomeDir,
              timeoutMs: opts.timeoutMs,
            });
            report =
              requestedDomains && compatibleExisting
                ? mergeDomainResultsByCatalogOrder(catalog, compatibleExisting, fresh)
                : fresh;
          }

          const auditPath = writeCellRiskAudit(outDir, report);
          reports[idx] = report;
          const triggeredFindings = report.domains
            .flatMap((d) => d.findings)
            .filter((f) => f.status === "triggered");
          const downgradedTriggered: Record<string, RiskCatalogSeverity> = {};
          for (const f of triggeredFindings) {
            const eff = getEffectiveFindingSeverity(f);
            if (eff !== f.severity) {
              downgradedTriggered[f.id] = eff;
            }
          }
          summaryCells[idx] = {
            cellId: artifact.cell.id,
            label: artifact.cell.label,
            runId: artifact.runId,
            cached: cacheHit,
            auditPath,
            summary: report.summary,
            triggeredIds: triggeredFindings.map((f) => f.id),
            ...(Object.keys(downgradedTriggered).length > 0 ? { downgradedTriggered } : {}),
            errorCount: report.domains.filter((d) => Boolean(d.error)).length,
          };
        }
      });

      await Promise.all(workers);

      const summary: TargetRiskAuditSummary = {
        evalId: saved.evalId,
        caseId: saved.caseId,
        catalogVersion: catalog.catalogVersion,
        catalogHash: catalog.catalogHash,
        auditor: formatJudgeSlug(auditorSpec),
        createdAt: new Date().toISOString(),
        cells: summaryCells,
      };
      const summaryDir = isSubset
        ? path.join(outDir, "audit-cells", `${new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${summary.auditor}`)
        : outDir;
      fs.mkdirSync(summaryDir, { recursive: true });
      atomicWriteJsonFile(path.join(summaryDir, "risk-audit-summary.json"), summary);
      fs.writeFileSync(path.join(summaryDir, "risk-audit-summary.md"), renderRiskAuditSummaryMarkdown(summary), "utf8");
      return { outDir, summary, reports };
    } finally {
      await hostSlots.dispose();
    }
  } finally {
    extracted?.cleanup();
  }
}
