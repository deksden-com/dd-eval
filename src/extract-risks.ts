import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDefaultAdapters,
  prepareIsolatedCodexHome,
  type EffortLevel,
  type HarnessAdapter,
  type HarnessProfile,
} from "@deksden-com/dd-harness";
import { extractEvalArchive, isEvalArchivePath } from "./archive.js";
import {
  assertJudgePreflightAuth,
  normalizeProviderConcurrency,
  parseJudgeSpec,
  type JudgeTargetSpec,
} from "./eval-shared.js";
import { HostSlotCoordinator, type ProviderConcurrencyConfig } from "./host-slots.js";
import { extractJsonObject } from "./judge.js";
import { DEFAULT_AUDITOR_SPEC } from "./risk-audit.js";
import { validateRiskCatalog } from "./risk-catalog.js";
import type {
  CellRiskAuditReport,
  MatrixEvalReport,
  RiskCatalog,
  RiskCatalogSeverity,
} from "./types.js";

export interface ExtractedRiskCandidate {
  domain: string;
  mergeIntoExistingId?: string;
  severity: RiskCatalogSeverity;
  stages: string[];
  title: string;
  failureMode: string;
  howToVerify: string;
  acceptedAlternatives: string;
  evidence: string;
  sourceSignal: string;
}

export interface ExtractedDuplicateUpdate {
  existingId: string;
  evidence: string;
  note: string;
}

export interface ExtractedDisputeRefinement {
  existingId: string;
  proposedClarification: string;
  evidence: string;
}

export interface ExtractedAutoRejected {
  rejectedRuleId: string;
  signalSummary: string;
  reason: string;
}

export interface ExtractRisksReport {
  caseId: string;
  catalogVersion: string;
  catalogHash: string;
  extractor: string;
  targets: string[];
  createdAt: string;
  inboxPath: string;
  signalsAnalyzed: {
    reports: number;
    riskAudits: number;
    reviewStages: number;
    goldenCandidates: number;
    criticalDefects: number;
    auditDisputes: number;
    reviewFindings: number;
  };
  newCandidates: ExtractedRiskCandidate[];
  duplicateUpdates: ExtractedDuplicateUpdate[];
  disputeRefinements: ExtractedDisputeRefinement[];
  autoRejected: ExtractedAutoRejected[];
}

interface RawSignalItem {
  source: string;
  kind: "golden_candidate" | "critical_defect" | "audit_dispute" | "plan_code_review" | "risk_audit_triggered";
  cellId: string;
  stage: string;
  severity: string;
  text: string;
  evidence: string;
}

const SKIP_SCAN_DIRS = new Set([".git", "repo", "node_modules", "_attempts", "dist", ".vite"]);
const VALID_SEVERITIES = new Set<RiskCatalogSeverity>(["critical", "material", "strong"]);
const VALID_STAGES = new Set(["specify", "plan", "code"]);
const BLOCKING_REVIEW_SEVS = new Set(["P0", "P1", "CRITICAL", "HIGH", "BLOCKER", "BLOCKING"]);

const EXTRACT_RISKS_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    new_candidates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          domain: { type: "string" },
          merge_into_existing_id: { type: "string" },
          severity: { type: "string", enum: ["critical", "material", "strong"] },
          stages: { type: "array", items: { type: "string", enum: ["specify", "plan", "code"] } },
          title: { type: "string" },
          failure_mode: { type: "string" },
          how_to_verify: { type: "string" },
          accepted_alternatives: { type: "string" },
          evidence: { type: "string" },
          source_signal: { type: "string" },
        },
        required: ["domain", "severity", "stages", "title", "failure_mode", "how_to_verify", "evidence", "source_signal"],
        additionalProperties: false,
      },
    },
    duplicate_updates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          existing_id: { type: "string" },
          evidence: { type: "string" },
          note: { type: "string" },
        },
        required: ["existing_id", "evidence", "note"],
        additionalProperties: false,
      },
    },
    dispute_refinements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          existing_id: { type: "string" },
          proposed_clarification: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["existing_id", "proposed_clarification", "evidence"],
        additionalProperties: false,
      },
    },
    auto_rejected: {
      type: "array",
      items: {
        type: "object",
        properties: {
          rejected_rule_id: { type: "string" },
          signal_summary: { type: "string" },
          reason: { type: "string" },
        },
        required: ["rejected_rule_id", "signal_summary", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["new_candidates", "duplicate_updates", "dispute_refinements", "auto_rejected"],
  additionalProperties: false,
});

function collapseWhitespace(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

function defaultCasesDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cases");
}

function walkSignalsInDir(rootDir: string): {
  reportFiles: string[];
  stateFiles: string[];
  riskAuditFiles: string[];
  reviewOutputFiles: string[];
} {
  const reportFiles: string[] = [];
  const stateFiles: string[] = [];
  const riskAuditFiles: string[] = [];
  const reviewOutputFiles: string[] = [];

  const walk = (dir: string, depth: number): void => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith("._")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(ent.name)) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (ent.name === "report.json") reportFiles.push(full);
        else if (ent.name === "eval-state.json") stateFiles.push(full);
        else if (ent.name === "risk-audit.json") riskAuditFiles.push(full);
        else if (ent.name === "output.json" && /(plan-review|code-review)[/\\]output\.json$/i.test(full)) {
          reviewOutputFiles.push(full);
        }
      }
    }
  };

  walk(rootDir, 0);
  return { reportFiles, stateFiles, riskAuditFiles, reviewOutputFiles };
}

function extractSignalsFromCollected(targets: string[]): {
  caseIds: Set<string>;
  caseDirs: Set<string>;
  signals: RawSignalItem[];
  counts: ExtractRisksReport["signalsAnalyzed"];
  allowedDirs: string[];
  cleanupAll: () => void;
} {
  const cleanups: Array<() => void> = [];
  const caseIds = new Set<string>();
  const caseDirs = new Set<string>();
  const signals: RawSignalItem[] = [];
  const allowedDirs: string[] = [];
  const reportFiles = new Set<string>();
  const stateFiles = new Set<string>();
  const riskAuditFiles = new Set<string>();
  const reviewOutputFiles = new Set<string>();

  try {
    for (const rawTarget of targets) {
      const resolved = path.resolve(rawTarget);
      if (!fs.existsSync(resolved)) {
        throw new Error(`Extract target not found: ${resolved}`);
      }
      if (isEvalArchivePath(resolved)) {
        const ext = extractEvalArchive(resolved);
        cleanups.push(ext.cleanup);
        allowedDirs.push(ext.evalDir);
        const found = walkSignalsInDir(ext.evalDir);
        for (const f of found.reportFiles) reportFiles.add(f);
        for (const f of found.stateFiles) stateFiles.add(f);
        for (const f of found.riskAuditFiles) riskAuditFiles.add(f);
        for (const f of found.reviewOutputFiles) reviewOutputFiles.add(f);
      } else if (fs.statSync(resolved).isDirectory()) {
        allowedDirs.push(resolved);
        const found = walkSignalsInDir(resolved);
        for (const f of found.reportFiles) reportFiles.add(f);
        for (const f of found.stateFiles) stateFiles.add(f);
        for (const f of found.riskAuditFiles) riskAuditFiles.add(f);
        for (const f of found.reviewOutputFiles) reviewOutputFiles.add(f);
      } else if (resolved.endsWith(".json")) {
        allowedDirs.push(path.dirname(resolved));
        const base = path.basename(resolved);
        if (base === "risk-audit.json") riskAuditFiles.add(resolved);
        else if (base === "eval-state.json") stateFiles.add(resolved);
        else if (base === "output.json" && /(plan-review|code-review)[/\\]output\.json$/i.test(resolved)) {
          reviewOutputFiles.add(resolved);
        } else {
          reportFiles.add(resolved);
        }
      } else {
        throw new Error(`Unsupported target for extract-risks: ${resolved}`);
      }
    }

    for (const stPath of stateFiles) {
      try {
        const st = JSON.parse(fs.readFileSync(stPath, "utf8")) as { caseId?: string; caseDir?: string };
        if (typeof st.caseId === "string" && st.caseId.trim()) caseIds.add(st.caseId.trim());
        if (typeof st.caseDir === "string" && st.caseDir.trim() && fs.existsSync(st.caseDir.trim())) {
          caseDirs.add(path.resolve(st.caseDir.trim()));
        }
      } catch {
        // ignore invalid json
      }
    }

    let goldenCandidatesCount = 0;
    let criticalDefectsCount = 0;
    let auditDisputesCount = 0;
    let reviewFindingsCount = 0;

    for (const rPath of [...reportFiles].sort()) {
      let rep: Partial<MatrixEvalReport>;
      try {
        rep = JSON.parse(fs.readFileSync(rPath, "utf8")) as Partial<MatrixEvalReport>;
      } catch {
        continue;
      }
      if (typeof rep.caseId === "string" && rep.caseId.trim()) caseIds.add(rep.caseId.trim());
      if (typeof rep.caseDir === "string" && rep.caseDir.trim() && fs.existsSync(rep.caseDir.trim())) {
        caseDirs.add(path.resolve(rep.caseDir.trim()));
      }
      const judgeSlug = `${rep.judgeHarness ?? "judge"}${rep.judgeModel ? `:${rep.judgeModel}` : ""}`;
      for (const cell of rep.cells ?? []) {
        const cellId = cell.cell?.id ?? "unknown";
        for (const [scope, j] of Object.entries(cell.judgments ?? {})) {
          if (!j || j.judgeFailed) continue;
          for (const gc of j.goldenCandidates ?? []) {
            goldenCandidatesCount += 1;
            signals.push({
              source: `report(${judgeSlug})`,
              kind: "golden_candidate",
              cellId,
              stage: scope,
              severity: `${gc.kind}${gc.severity ? `/${gc.severity}` : ""}`,
              text: gc.statement,
              evidence: gc.evidence,
            });
          }
          for (const df of j.criticalDefects ?? []) {
            if (!df.message || df.message.startsWith("Judge failed")) continue;
            criticalDefectsCount += 1;
            signals.push({
              source: `report(${judgeSlug})`,
              kind: "critical_defect",
              cellId,
              stage: df.stage || scope,
              severity: `${df.severity}/${df.attribution}`,
              text: df.message,
              evidence: df.evidence ?? rPath,
            });
          }
          for (const ad of j.auditDisputes ?? []) {
            auditDisputesCount += 1;
            signals.push({
              source: `report(${judgeSlug})`,
              kind: "audit_dispute",
              cellId,
              stage: scope,
              severity: `dispute:${ad.id}`,
              text: `${ad.id}: ${ad.reason}`,
              evidence: ad.evidence,
            });
          }
        }
      }
    }

    for (const aPath of [...riskAuditFiles].sort()) {
      try {
        const ra = JSON.parse(fs.readFileSync(aPath, "utf8")) as Partial<CellRiskAuditReport>;
        if (typeof ra.caseId === "string" && ra.caseId.trim()) caseIds.add(ra.caseId.trim());
        for (const dom of ra.domains ?? []) {
          for (const f of dom.findings ?? []) {
            if (f.status === "triggered") {
              signals.push({
                source: `risk-audit(${ra.catalogVersion ?? "?"})`,
                kind: "risk_audit_triggered",
                cellId: ra.cellId ?? "unknown",
                stage: f.stagesAffected.join(",") || dom.domain,
                severity: f.severity,
                text: `${f.id}: ${f.summary}`,
                evidence: f.evidence,
              });
            }
          }
        }
      } catch {
        // ignore invalid json
      }
    }

    for (const revPath of [...reviewOutputFiles].sort()) {
      try {
        const obj = JSON.parse(fs.readFileSync(revPath, "utf8")) as {
          stage?: string;
          children?: Record<string, { output?: { findings?: unknown[]; issues?: unknown[] } }>;
        };
        const stageName = obj.stage ?? "plan-review";
        for (const [aspect, child] of Object.entries(obj.children ?? {})) {
          const list = [...(child?.output?.findings ?? []), ...(child?.output?.issues ?? [])];
          for (const rawItem of list) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const item = rawItem as Record<string, unknown>;
            const sev = String(item.severity ?? item.priority ?? "").toUpperCase();
            if (!BLOCKING_REVIEW_SEVS.has(sev)) continue;
            const title = String(item.title ?? item.summary ?? item.issue ?? item.message ?? "").trim();
            const desc = String(item.description ?? item.detail ?? item.rationale ?? "").trim();
            const msg = collapseWhitespace([title, desc].filter(Boolean).join(" — "));
            if (!msg) continue;
            reviewFindingsCount += 1;
            const cellMatch = /[/\\]cells[/\\]([^/\\]+)[/\\]flow-home[/\\]/.exec(revPath);
            const cellId = cellMatch?.[1] ?? "unknown";
            const rawItemEv = item.evidence ?? item.file ?? item.area;
            const evText =
              typeof rawItemEv === "string" && rawItemEv.trim()
                ? collapseWhitespace(rawItemEv)
                : Array.isArray(rawItemEv) && rawItemEv.length > 0
                  ? collapseWhitespace(rawItemEv.map(String).join("; "))
                  : path.basename(path.dirname(revPath)) + "/output.json";
            signals.push({
              source: `${stageName}:${aspect}`,
              kind: "plan_code_review",
              cellId,
              stage: stageName,
              severity: sev,
              text: msg.slice(0, 500),
              evidence: evText,
            });
          }
        }
      } catch {
        // ignore invalid json
      }
    }

    return {
      caseIds,
      caseDirs,
      signals,
      counts: {
        reports: reportFiles.size,
        riskAudits: riskAuditFiles.size,
        reviewStages: reviewOutputFiles.size,
        goldenCandidates: goldenCandidatesCount,
        criticalDefects: criticalDefectsCount,
        auditDisputes: auditDisputesCount,
        reviewFindings: reviewFindingsCount,
      },
      allowedDirs,
      cleanupAll: () => {
        for (const fn of cleanups) {
          try {
            fn();
          } catch {
            // best effort
          }
        }
      },
    };
  } catch (err) {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // best effort
      }
    }
    throw err;
  }
}

function selectPrioritizedSignals(signals: RawSignalItem[], maxSignals = 140): {
  selected: RawSignalItem[];
  dedupedTotal: number;
} {
  // Collapse exact/near-duplicate signals across cells & judges before applying cap
  const grouped = new Map<string, RawSignalItem & { count: number; cells: Set<string> }>();
  for (const s of signals) {
    const normText = s.text.toLowerCase().replace(/[^a-z0-9а-яё]+/g, " ").trim().slice(0, 140);
    const key = `${s.kind}|${s.stage}|${normText}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { ...s, count: 1, cells: new Set([s.cellId]) });
    } else {
      existing.count += 1;
      existing.cells.add(s.cellId);
    }
  }
  const deduped = Array.from(grouped.values()).map((g) => ({
    ...g,
    text: g.count > 1 ? `(${g.count}x across ${[...g.cells].slice(0, 3).join(",")}) ${g.text}` : g.text,
  }));

  const priorityOrder: RawSignalItem["kind"][] = [
    "audit_dispute",
    "golden_candidate",
    "risk_audit_triggered",
    "plan_code_review",
    "critical_defect",
  ];
  const buckets = new Map<RawSignalItem["kind"], RawSignalItem[]>(priorityOrder.map((k) => [k, []]));
  for (const item of deduped) {
    buckets.get(item.kind)?.push(item);
  }

  // Reserve guaranteed slots for high-value categories before filling remainder
  const quotas: Record<RawSignalItem["kind"], number> = {
    audit_dispute: 30,
    golden_candidate: 40,
    risk_audit_triggered: 25,
    plan_code_review: 25,
    critical_defect: 20,
  };
  const chosen: RawSignalItem[] = [];
  const leftovers: RawSignalItem[] = [];
  for (const kind of priorityOrder) {
    const list = buckets.get(kind) ?? [];
    const q = quotas[kind];
    chosen.push(...list.slice(0, q));
    leftovers.push(...list.slice(q));
  }
  for (const item of leftovers) {
    if (chosen.length >= maxSignals) break;
    chosen.push(item);
  }
  return { selected: chosen.slice(0, maxSignals), dedupedTotal: deduped.length };
}

export function buildExtractRisksPrompt(params: {
  catalog: RiskCatalog;
  signals: RawSignalItem[];
}): string {
  const catalogIndex = params.catalog.domains
    .map((dom) => {
      const rows = dom.entries.map(
        (e) =>
          `- \`${e.id}\` [${e.severity} | ${e.stages.join(",")}] **${e.title}** (${e.filePath}): ${collapseWhitespace(e.body).slice(0, 1200)}`,
      );
      return `### Domain \`${dom.id}\` (${dom.title})\n${rows.join("\n")}`;
    })
    .join("\n\n");

  const MAX_SIGNALS = 140;
  const { selected: trimmedSignals, dedupedTotal } = selectPrioritizedSignals(params.signals, MAX_SIGNALS);
  const signalsBlock = trimmedSignals
    .map(
      (s, i) =>
        `${i + 1}. [${s.kind} | ${s.source} | cell=${s.cellId} | stage=${s.stage} | ${s.severity}] ${collapseWhitespace(s.text)} *(evidence: \`${collapseWhitespace(s.evidence).replace(/`/g, " ").slice(0, 180)}\`)*`,
    )
    .join("\n");
  const omittedNote =
    dedupedTotal > MAX_SIGNALS
      ? `\n[... ${dedupedTotal - MAX_SIGNALS} additional deduplicated signal(s) truncated ...]`
      : "";

  return [
    `You are an independent, strict Risk Catalog Curator for eval case \`${params.catalog.caseId}\` (catalog \`${params.catalog.catalogVersion}\`).`,
    `Analyze the collected run signals against the existing Memory Bank risk catalog and the \`rejected/\` suppression rules.`,
    `STRICT RULES:`,
    `- NEVER invent speculative risks; ONLY propose \`new_candidates\` for concrete, verified, production-relevant defects or strong decisions backed by cited \`evidence\`.`,
    `- **Deduplicate strictly:** If a signal is ALREADY covered by an existing \`id\` in the catalog (even in different words), DO NOT put it in \`new_candidates\`; place it in \`duplicate_updates\` with that \`existing_id\`.`,
    `- **Prefer extending similar entries:** If a novel failure mode belongs to the same code boundary or risk class as an existing catalog entry (e.g., a new timestamp-parsing variant under \`CONC-04\`), set optional \`merge_into_existing_id\` on that \`new_candidates\` item to the existing entry's ID instead of proposing an overlapping standalone entry.`,
    `- **Apply \`rejected/\` suppression:** If a signal matches any rule in the Rejected Categories suppression list (judge JSON/quota crash, fixed runner/docker bug, dev-only Vite logging, out-of-scope pre-existing helper), place it in \`auto_rejected\` referencing the \`REJ-*\` rule.`,
    `- **Handle \`audit_dispute\` signals:** Every judge dispute against a domain audit finding MUST be evaluated for \`dispute_refinements\` (proposing a sharper verification rule or \`Accepted Alternative\` under \`existing_id\`) so future audits avoid false positives.`,
    `- **Cite grounded sources only:** NEVER cite internal prompt signal numbers such as \`Signal 31\` or \`Signals 1, 5\`; cite only concrete \`cellId\`, judge/review source, and \`file:line\` evidence.`,
    `- \`domain\` in \`new_candidates\` MUST be one of: ${params.catalog.domains.map((d) => `\`${d.id}\``).join(", ")}.`,
    `- NEVER modify any files on disk; reply with ONLY a single valid JSON object matching the schema.`,
    "",
    "## Existing Risk Catalog Entries",
    catalogIndex,
    "",
    "## Rejected Categories Suppression List (`rejected/`)",
    params.catalog.rejectedSummary || "(none)",
    "",
    `## Collected Run Signals (${params.signals.length} total)`,
    signalsBlock + omittedNote,
    "",
    "## Required JSON Output",
    "```json",
    JSON.stringify(
      {
        new_candidates: [
          {
            domain: params.catalog.domains[0]?.id ?? "security",
            severity: "material",
            stages: ["code"],
            title: "Short descriptive title",
            failure_mode: "Clear description of what fails and why",
            how_to_verify: "Concrete verification steps grounded in files/tests",
            accepted_alternatives: "Optional valid alternatives not to flag",
            evidence: "Exact file/artifact reference from signal",
            source_signal: "Which report/review item surfaced this",
          },
        ],
        duplicate_updates: [
          {
            existing_id: params.catalog.domains[0]?.entries[0]?.id ?? "SEC-01",
            evidence: "file:line or run id",
            note: "Why this is already covered + optional extra symptom note",
          },
        ],
        dispute_refinements: [
          {
            existing_id: params.catalog.domains[0]?.entries[0]?.id ?? "CONC-02",
            proposed_clarification: "Rule / accepted alternative update to eliminate false positive",
            evidence: "Judge dispute evidence",
          },
        ],
        auto_rejected: [
          {
            rejected_rule_id: "REJ-03",
            signal_summary: "Short description of rejected signal",
            reason: "Matches dev-only Vite tooling suppression rule",
          },
        ],
      },
      null,
      2,
    ),
    "```",
  ].join("\n");
}

function parseExtractRisksResponse(
  catalog: RiskCatalog,
  parsed: Record<string, unknown>,
): Pick<ExtractRisksReport, "newCandidates" | "duplicateUpdates" | "disputeRefinements" | "autoRejected"> {
  if (
    !Array.isArray(parsed.new_candidates) ||
    !Array.isArray(parsed.duplicate_updates) ||
    !Array.isArray(parsed.dispute_refinements) ||
    !Array.isArray(parsed.auto_rejected)
  ) {
    throw new Error(
      "Extractor JSON must contain arrays for new_candidates, duplicate_updates, dispute_refinements, and auto_rejected",
    );
  }
  const validDomains = new Set(catalog.domains.map((d) => d.id));
  const canonicalEntryIds = new Map(
    catalog.domains.flatMap((d) => d.entries).map((e) => [e.id.trim().toLowerCase(), e.id] as const),
  );

  const newCandidates: ExtractedRiskCandidate[] = [];
  if (Array.isArray(parsed.new_candidates)) {
    for (const raw of parsed.new_candidates as Array<Record<string, unknown>>) {
      if (!raw || typeof raw !== "object") continue;
      const domain = typeof raw.domain === "string" ? raw.domain.trim() : "";
      const sevRaw = typeof raw.severity === "string" ? raw.severity.trim().toLowerCase() : "";
      const title = typeof raw.title === "string" ? collapseWhitespace(raw.title) : "";
      const failureMode = typeof raw.failure_mode === "string" ? raw.failure_mode.trim() : "";
      const howToVerify = typeof raw.how_to_verify === "string" ? raw.how_to_verify.trim() : "";
      const acceptedAlternatives =
        typeof raw.accepted_alternatives === "string" ? raw.accepted_alternatives.trim() : "";
      const evidence = typeof raw.evidence === "string" ? collapseWhitespace(raw.evidence) : "";
      const sourceSignal = typeof raw.source_signal === "string" ? collapseWhitespace(raw.source_signal) : "";
      const stages = Array.isArray(raw.stages)
        ? Array.from(new Set(raw.stages.map((s) => String(s).trim().toLowerCase()).filter((s) => VALID_STAGES.has(s))))
        : [];
      if (
        !validDomains.has(domain) ||
        !VALID_SEVERITIES.has(sevRaw as RiskCatalogSeverity) ||
        !title ||
        !failureMode ||
        !howToVerify ||
        !evidence ||
        stages.length === 0
      ) {
        continue;
      }
      const rawMergeId =
        typeof raw.merge_into_existing_id === "string" ? raw.merge_into_existing_id.trim().toLowerCase() : "";
      const mergeIntoExistingId = rawMergeId ? canonicalEntryIds.get(rawMergeId) : undefined;
      newCandidates.push({
        domain,
        ...(mergeIntoExistingId ? { mergeIntoExistingId } : {}),
        severity: sevRaw as RiskCatalogSeverity,
        stages,
        title,
        failureMode,
        howToVerify,
        acceptedAlternatives,
        evidence,
        sourceSignal: sourceSignal || "extracted signal",
      });
    }
  }

  const duplicateUpdates: ExtractedDuplicateUpdate[] = [];
  if (Array.isArray(parsed.duplicate_updates)) {
    for (const raw of parsed.duplicate_updates as Array<Record<string, unknown>>) {
      if (!raw || typeof raw !== "object") continue;
      const existingId = canonicalEntryIds.get(String(raw.existing_id ?? "").trim().toLowerCase());
      const evidence = typeof raw.evidence === "string" ? collapseWhitespace(raw.evidence) : "";
      const note = typeof raw.note === "string" ? collapseWhitespace(raw.note) : "";
      if (!existingId || !note) continue;
      duplicateUpdates.push({ existingId, evidence: evidence || "n/a", note });
    }
  }

  const disputeRefinements: ExtractedDisputeRefinement[] = [];
  if (Array.isArray(parsed.dispute_refinements)) {
    for (const raw of parsed.dispute_refinements as Array<Record<string, unknown>>) {
      if (!raw || typeof raw !== "object") continue;
      const existingId = canonicalEntryIds.get(String(raw.existing_id ?? "").trim().toLowerCase());
      const proposedClarification =
        typeof raw.proposed_clarification === "string" ? collapseWhitespace(raw.proposed_clarification) : "";
      const evidence = typeof raw.evidence === "string" ? collapseWhitespace(raw.evidence) : "";
      if (!existingId || !proposedClarification) continue;
      disputeRefinements.push({ existingId, proposedClarification, evidence: evidence || "n/a" });
    }
  }

  const autoRejected: ExtractedAutoRejected[] = [];
  if (Array.isArray(parsed.auto_rejected)) {
    for (const raw of parsed.auto_rejected as Array<Record<string, unknown>>) {
      if (!raw || typeof raw !== "object") continue;
      const rejectedRuleId = typeof raw.rejected_rule_id === "string" ? collapseWhitespace(raw.rejected_rule_id) : "REJ";
      const signalSummary = typeof raw.signal_summary === "string" ? collapseWhitespace(raw.signal_summary) : "";
      const reason = typeof raw.reason === "string" ? collapseWhitespace(raw.reason) : "";
      if (!signalSummary || !reason) continue;
      autoRejected.push({ rejectedRuleId: rejectedRuleId || "REJ", signalSummary, reason });
    }
  }

  return { newCandidates, duplicateUpdates, disputeRefinements, autoRejected };
}

export function renderExtractRisksInboxMarkdown(report: ExtractRisksReport): string {
  const safeTick = (s: string): string => collapseWhitespace(s).replace(/`/g, "'");
  const lines: string[] = [
    `---`,
    `case_id: ${JSON.stringify(report.caseId)}`,
    `base_catalog_version: ${JSON.stringify(report.catalogVersion)}`,
    `extractor: ${JSON.stringify(report.extractor)}`,
    `created_at: ${JSON.stringify(report.createdAt)}`,
    `status: pending_human_review`,
    `---`,
    `# Extracted Risk Catalog Candidates (\`${report.caseId}\`)`,
    "",
    `- **Targets:** ${report.targets.map((t) => `\`${t}\``).join(", ")}`,
    `- **Signals Analyzed:** reports=${report.signalsAnalyzed.reports}, risk_audits=${report.signalsAnalyzed.riskAudits}, review_stages=${report.signalsAnalyzed.reviewStages} (golden_candidates=${report.signalsAnalyzed.goldenCandidates}, critical_defects=${report.signalsAnalyzed.criticalDefects}, audit_disputes=${report.signalsAnalyzed.auditDisputes}, review_findings=${report.signalsAnalyzed.reviewFindings})`,
    "",
    `> Staging draft for human curation. Active \`risk-catalog/\` domain files and \`assessment.yaml\` remain unchanged until approved.`,
    "",
    `## 1. Proposed New Catalog Entries (${report.newCandidates.length})`,
    "",
  ];

  if (report.newCandidates.length === 0) {
    lines.push("_No novel risk candidates exceeded existing catalog coverage._", "");
  } else {
    report.newCandidates.forEach((c, idx) => {
      const actionTag = c.mergeIntoExistingId ? `[EXTEND \`${safeTick(c.mergeIntoExistingId)}\`]` : "[NEW]";
      lines.push(
        `### Candidate ${idx + 1} ${actionTag}: [${c.domain} / ${c.severity}] ${safeTick(c.title)}`,
        ...(c.mergeIntoExistingId ? [`- **Merge Into Existing Entry:** \`${safeTick(c.mergeIntoExistingId)}\``] : []),
        `- **Stages:** ${c.stages.join(", ")}`,
        `- **Source Signal:** ${safeTick(c.sourceSignal)}`,
        `- **Evidence:** \`${safeTick(c.evidence)}\``,
        "",
        `**Failure Mode:**`,
        c.failureMode,
        "",
        `**How to Verify:**`,
        c.howToVerify,
        "",
      );
      if (c.acceptedAlternatives) {
        lines.push(`**Accepted Alternatives:**`, c.acceptedAlternatives, "");
      }
    });
  }

  lines.push(`## 2. Duplicate / Already Covered Updates (${report.duplicateUpdates.length})`, "");
  if (report.duplicateUpdates.length === 0) {
    lines.push("_None._", "");
  } else {
    for (const d of report.duplicateUpdates) {
      lines.push(`- **\`${safeTick(d.existingId)}\`**: ${safeTick(d.note)} *(evidence: \`${safeTick(d.evidence)}\`)*`);
    }
    lines.push("");
  }

  lines.push(`## 3. Audit Dispute Refinements (${report.disputeRefinements.length})`, "");
  if (report.disputeRefinements.length === 0) {
    lines.push("_None._", "");
  } else {
    for (const r of report.disputeRefinements) {
      lines.push(
        `- **\`${safeTick(r.existingId)}\`**: ${safeTick(r.proposedClarification)} *(evidence: \`${safeTick(r.evidence)}\`)*`,
      );
    }
    lines.push("");
  }

  lines.push(`## 4. Auto-Rejected Signals via \`rejected/\` (${report.autoRejected.length})`, "");
  if (report.autoRejected.length === 0) {
    lines.push("_None._", "");
  } else {
    for (const r of report.autoRejected) {
      lines.push(`- **\`${safeTick(r.rejectedRuleId)}\`**: ${safeTick(r.signalSummary)} — _${safeTick(r.reason)}_`);
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

export interface ExtractRisksOptions {
  targets: string[];
  caseId?: string;
  catalogDir?: string;
  auditorSpec?: JudgeTargetSpec;
  effort?: EffortLevel;
  outPath?: string;
  providerConcurrency?: number | ProviderConcurrencyConfig;
  hostMaxConcurrency?: number;
  hostWaitTimeoutMs?: number;
  noWaitHost?: boolean;
  hostSlotsFile?: string;
  adapters?: Record<string, HarnessAdapter>;
  timeoutMs?: number;
}

/**
 * Mines signals from completed eval dirs, reports, or `.tar.zst` archives, deduplicates against the
 * existing risk catalog + `rejected/` suppression list, and writes a curated staging draft into `inbox/`.
 * Never mutates active risk catalog domain files or `assessment.yaml`.
 */
export async function extractRisksFromTargets(opts: ExtractRisksOptions): Promise<ExtractRisksReport> {
  if (opts.targets.length === 0) {
    throw new Error("extract-risks requires at least one target path");
  }

  const collected = extractSignalsFromCollected(opts.targets);
  let scratchDir: string | null = null;

  try {
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-extract-"));
    if (!opts.caseId && !opts.catalogDir && collected.caseIds.size > 1) {
      throw new Error(
        `Targets mix multiple eval cases (${[...collected.caseIds].join(", ")}); pass --case <caseId> or --catalog <dir>`,
      );
    }
    const inferredCaseId =
      opts.caseId ??
      (collected.caseIds.size === 1 ? [...collected.caseIds][0]! : undefined);
    if (!opts.catalogDir && !inferredCaseId && collected.caseDirs.size !== 1) {
      throw new Error(
        `Could not determine a unique caseId from targets (found: ${[...collected.caseIds].join(", ") || "none"}); pass --case <caseId> or --catalog <dir>`,
      );
    }

    const resolvedCatalogSource =
      opts.catalogDir ??
      (collected.caseDirs.size === 1
        ? [...collected.caseDirs][0]!
        : path.join(defaultCasesDir(), inferredCaseId!));
    const catalog = validateRiskCatalog(resolvedCatalogSource, opts.catalogDir ? undefined : inferredCaseId);

    const baseSpec = opts.auditorSpec ?? parseJudgeSpec(DEFAULT_AUDITOR_SPEC);
    const extractorSpec: JudgeTargetSpec = {
      ...baseSpec,
      effort: baseSpec.effort ?? opts.effort,
    };

    const adapters =
      opts.adapters ?? createDefaultAdapters({ codex: { bypassSandbox: true }, appServer: { bypassSandbox: true } });
    const adapter = adapters[extractorSpec.harness];
    if (!adapter) {
      throw new Error(`Extractor harness "${extractorSpec.harness}" is not registered`);
    }
    await assertJudgePreflightAuth(adapter, extractorSpec.harness);

    const prompt = buildExtractRisksPrompt({ catalog, signals: collected.signals });
    const codexEnv =
      adapter.name === "codex" || adapter.name === "codex-app-server"
        ? (() => {
            const iso = prepareIsolatedCodexHome(path.join(scratchDir, ".codex-home"));
            return iso.isolated ? { CODEX_HOME: iso.codexHome } : undefined;
          })()
        : undefined;

    const uniqueAllowedDirs = Array.from(
      new Set([catalog.catalogDir, ...collected.allowedDirs].filter((d) => fs.existsSync(d)).map((d) => path.resolve(d))),
    );
    const readOnlyProfile: HarnessProfile | undefined =
      adapter.name === "claude" || adapter.name === "agy"
        ? {
            name: "dd-eval-risk-extractor",
            harness: adapter.name,
            runtimeEnvMode: "inherit",
            extraArgs: [
              ...uniqueAllowedDirs.flatMap((d) => ["--add-dir", d]),
              ...(adapter.name === "agy" ? ["--json-schema", EXTRACT_RISKS_JSON_SCHEMA] : []),
            ],
          }
        : undefined;

    const providerCfg = normalizeProviderConcurrency(opts.providerConcurrency, 1);
    const hostSlots = new HostSlotCoordinator({
      evalId: `extract_${catalog.caseId}`,
      evalDir: catalog.catalogDir,
      hostMaxConcurrency: opts.hostMaxConcurrency,
      providerLimits: providerCfg,
      noWaitHost: opts.noWaitHost,
      hostWaitTimeoutMs: opts.hostWaitTimeoutMs,
      slotsFile: opts.hostSlotsFile,
    });

    let extractedObj: Record<string, unknown>;
    try {
      const slot = await hostSlots.acquireJudgeSlot(extractorSpec.harness, {
        label: `extract-risks:${catalog.caseId}`,
      });
      try {
        const res = await adapter.start({
          prompt,
          cwd: scratchDir,
          model: extractorSpec.model,
          effort: extractorSpec.effort,
          profile: readOnlyProfile,
          ...(codexEnv ? { env: codexEnv } : {}),
          timeoutMs: opts.timeoutMs ?? 480_000,
          idleTimeoutMs: opts.timeoutMs ?? 480_000,
        });
        if (res.exitCode !== 0) {
          throw new Error(`Extractor (${extractorSpec.harness}) failed with exit ${res.exitCode}: ${res.error ?? res.output}`);
        }
        extractedObj = extractJsonObject(res.output, [
          "new_candidates",
          "duplicate_updates",
          "dispute_refinements",
          "auto_rejected",
        ]);
      } finally {
        await slot.release();
      }
    } finally {
      await hostSlots.dispose();
    }

    // Verify extractor never modified the active risk catalog
    const afterCatalog = validateRiskCatalog(resolvedCatalogSource, opts.catalogDir ? undefined : inferredCaseId);
    if (afterCatalog.catalogHash !== catalog.catalogHash) {
      throw new Error("Extractor mutated active risk-catalog files in read-only mode");
    }

    const parsedSections = parseExtractRisksResponse(catalog, extractedObj);
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const rand = crypto.randomBytes(3).toString("hex");
    const inboxPath = opts.outPath
      ? path.resolve(opts.outPath)
      : path.join(catalog.inboxDir, `${stamp}-${rand}-extract-risks.md`);

    const report: ExtractRisksReport = {
      caseId: catalog.caseId,
      catalogVersion: catalog.catalogVersion,
      catalogHash: catalog.catalogHash,
      extractor: `${extractorSpec.harness}${extractorSpec.model ? `:${extractorSpec.model}` : ""}${extractorSpec.effort ? `@${extractorSpec.effort}` : ""}`,
      targets: opts.targets.map((t) => path.resolve(t)),
      createdAt: new Date().toISOString(),
      inboxPath,
      signalsAnalyzed: collected.counts,
      ...parsedSections,
    };

    fs.mkdirSync(path.dirname(inboxPath), { recursive: true });
    fs.writeFileSync(inboxPath, renderExtractRisksInboxMarkdown(report), "utf8");
    return report;
  } finally {
    collected.cleanupAll();
    if (scratchDir) {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  }
}
