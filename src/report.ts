import { deriveReportJudgingScheme, formatAuditorSpec } from "./archive.js";
import { resolveCellJudgeFailure } from "./judgment-cache.js";
import type { ExecutionSummaryReport, MatrixEvalReport } from "./types.js";

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function fmtTokens(n: number | null | undefined, partial: boolean): string {
  if (typeof n !== "number") return "n/a";
  return `${n.toLocaleString("en-US")}${partial ? "*" : ""}`;
}

function fmtCost(usd: number | null | undefined): string {
  return typeof usd === "number" ? `$${usd.toFixed(4)}` : "n/a";
}

function fmtSec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Renders a crisp, comparable A vs B Markdown report from MatrixEvalReport JSON.
 */
export function renderMarkdownReport(report: MatrixEvalReport): string {
  const judgeSpecStr = `${report.judgeHarness}${report.judgeModel ? `:${report.judgeModel}` : ""}${report.judgeEffort ? `@${report.judgeEffort}` : ""}`;
  const judgingScheme = report.judgeMode === "none" ? "none" : (report.judgingScheme ?? deriveReportJudgingScheme(report.cells));
  const auditors = Array.from(
    new Set(report.cells.map((c) => formatAuditorSpec(c.riskAudit)).filter((a): a is string => Boolean(a))),
  );
  const schemeParts = [
    `\`${escapeCell(judgingScheme)}\``,
    ...(report.judgeMode === "none"
      ? []
      : [
          `assessment=${escapeCell(report.assessmentVersion ?? "unversioned")} (${report.assessmentHash ? report.assessmentHash.slice(0, 12) : "n/a"})`,
        ]),
    ...(auditors.length > 0 ? [`auditor=\`${escapeCell(auditors.join(", "))}\``] : []),
  ];
  const lines: string[] = [
    `# dd-eval Matrix Report: \`${escapeCell(report.caseId)}\``,
    "",
    `- **Eval ID:** \`${escapeCell(report.evalId)}\``,
    `- **Created:** ${report.createdAt}`,
    `- **Judge:** \`${escapeCell(judgeSpecStr)}\``,
    `- **Judging Scheme:** ${schemeParts.join(" | ")}`,
    `- **Cells Evaluated:** ${report.cells.length}`,
    "",
    "## Executive Comparison Matrix",
    "",
    "| Rank | Cell | Run Status | Outcome (60%) | Flow (40%) | Combined | Essential | Checks | Repairs | Tokens | Cost | Time |",
    "|---:|---|---|---:|---:|---:|:---:|:---:|---:|---:|---:|---:|",
  ];

  const byId = new Map(report.cells.map((c) => [c.cell.id, c]));
  let sawPartialUsage = false;
  for (const r of report.ranking) {
    const c = byId.get(r.cellId);
    if (!c) continue;
    const checksTotal = c.checks.length;
    const checksPassed = c.checks.filter((k) => k.ok).length;
    const checksStr = c.error
      ? "ERR"
      : checksTotal === 0
        ? "n/a"
        : `${checksPassed}/${checksTotal}`;
    const isPartial = c.flowMetrics.usage?.completeness === "partial";
    if (isPartial) sawPartialUsage = true;
    const { judgeFailed: hasJudgeFailure } = resolveCellJudgeFailure(c);
    const essStr = hasJudgeFailure ? "JUDGE_ERR" : c.allEssentialPassed ? "PASS" : "FAIL";
    lines.push(
      `| #${r.rank} | \`${escapeCell(c.cell.label)}\` | ${c.error ? "error" : c.flowMetrics.runStatus} | ${c.overallOutcomeScore.toFixed(1)} | ${c.overallFlowScore.toFixed(1)} | **${c.combinedScore.toFixed(1)}** | ${essStr} | ${checksStr} | ${c.flowMetrics.repairRounds} | ${fmtTokens(c.flowMetrics.usage?.totalTokens, isPartial)} | ${fmtCost(c.flowMetrics.usage?.costUsd)} | ${fmtSec(c.flowMetrics.durationMs)} |`,
    );
  }
  if (sawPartialUsage) {
    lines.push("", "_`*` indicates `UsageSnapshot.completeness === \"partial\"` (some token/cost fields unmeasured by harness)._");
  }

  if (report.grandJudgeSummary) {
    lines.push("", "## Grand Judge Comparative Analysis (A vs B)", "", report.grandJudgeSummary);
  }

  lines.push("", "## Per-Cell Stage Breakdown");

  for (const c of report.cells) {
    lines.push("", `### \`${escapeCell(c.cell.label)}\` (run \`${c.runId}\`)`);
    if (c.error) {
      lines.push(`- **Execution Error:** ${c.error}`);
    }
    const cellFailure = resolveCellJudgeFailure(c);
    if (cellFailure.judgeFailed) {
      lines.push(`- **Judge Error:** failed stages: ${cellFailure.failedStages.join(", ") || "unknown"}`);
    }
    const flowLabel = `${c.cell.flow ?? report.caseFlow ?? "sdlc-free"}${c.flowVersion ? `@${c.flowVersion}` : ""}`;
    const flowMeta = [c.flowCommit ? `commit=${c.flowCommit}` : "", c.flowHash ? `hash=${c.flowHash}` : ""]
      .filter(Boolean)
      .join(", ");
    const modelParts = [
      `harness=\`${escapeCell(c.cell.harness)}\``,
      `model=\`${escapeCell(c.cell.model ?? "(default)")}\``,
      ...(c.cell.resolvedModel && c.cell.resolvedModel !== c.cell.model
        ? [`resolved=\`${escapeCell(c.cell.resolvedModel)}\``]
        : []),
      ...(c.cell.modelRevision ? [`rev=\`${escapeCell(c.cell.modelRevision)}\``] : []),
      ...(c.cell.effort ? [`effort=\`${escapeCell(c.cell.effort)}\``] : []),
      ...(c.cell.profileName ? [`profile=\`${escapeCell(c.cell.profileName)}\``] : []),
    ];
    lines.push(
      `- **Model:** ${modelParts.join(" | ")}`,
      `- **Flow:** \`${escapeCell(flowLabel)}\`${flowMeta ? ` (${escapeCell(flowMeta)})` : ""}`,
      `- **Stages Visited:** ${c.flowMetrics.stagesVisited.join(" -> ") || "(none)"}`,
      `- **Works:** ${c.flowMetrics.totalWorks} | **Repairs:** ${c.flowMetrics.repairRounds} | **HITL:** ${c.flowMetrics.hitlTurns}`,
    );
    if (c.riskAudit) {
      const s = c.riskAudit.summary;
      lines.push(
        `- **Domain Risk Audit (\`${c.riskAudit.catalogVersion}\`):** triggered=${s.triggered} (critical=${s.criticalTriggered}, material=${s.materialTriggered}, strong=${s.strongTriggered}), mitigated=${s.mitigated}, n/a=${s.notApplicable}, not_evaluated=${s.notEvaluated}`,
      );
    }

    if (c.checks.length > 0) {
      lines.push("- **Objective Checks:**");
      for (const chk of c.checks) {
        lines.push(`  - \`${escapeCell(chk.name)}\`: ${chk.ok ? "PASS" : `FAIL (exit ${chk.exitCode})`} (${fmtSec(chk.durationMs)})`);
      }
    }

    for (const [stage, j] of Object.entries(c.judgments)) {
      lines.push(
        "",
        `#### Stage \`${stage}\` — Outcome: **${j.outcomeWeighted.toFixed(1)}** | Flow: **${j.flowWeighted.toFixed(1)}** | Essential: ${j.essentialPassed ? "PASS" : "FAIL"}`,
        "",
        j.summary,
        "",
        "| Axis | Criterion | Score | Weight | Essential | Attribution | Rationale |",
        "|---|---|---:|---:|:---:|---|---|",
      );
      for (const s of j.outcomeScores) {
        lines.push(
          `| outcome | \`${escapeCell(s.id)}\` | ${s.score.toFixed(1)}/10 | ${s.weight} | ${s.essential ? (s.passedEssential ? "yes (ok)" : "yes (FAIL)") : "no"} | ${s.attribution ?? "none"} | ${escapeCell(s.rationale)} |`,
        );
      }
      for (const s of j.flowScores) {
        lines.push(
          `| flow | \`${escapeCell(s.id)}\` | ${s.score.toFixed(1)}/10 | ${s.weight} | ${s.essential ? (s.passedEssential ? "yes (ok)" : "yes (FAIL)") : "no"} | ${s.attribution ?? "none"} | ${escapeCell(s.rationale)} |`,
        );
      }

      if (j.goldenCoverage.length > 0) {
        lines.push("", "**Golden Coverage:**");
        for (const g of j.goldenCoverage) {
          lines.push(`- \`${g.id}\` [${g.status.toUpperCase()}]: ${g.evidence}`);
        }
      }

      if (j.riskChecks && j.riskChecks.length > 0) {
        lines.push("", "**Known Risks Audit:**");
        for (const r of j.riskChecks) {
          const safeId = r.id.replace(/[\r\n`]+/g, " ").trim();
          const safeEv = r.evidence.replace(/[\r\n]+/g, " ").trim();
          lines.push(`- \`${safeId}\` [${r.status.toUpperCase()}]: ${safeEv}`);
        }
      }

      if (j.auditDisputes && j.auditDisputes.length > 0) {
        lines.push("", "**Disputed Domain Audit Findings:**");
        for (const ad of j.auditDisputes) {
          const safeId = ad.id.replace(/[\r\n`]+/g, " ").trim();
          const safeReason = ad.reason.replace(/[\r\n]+/g, " ").trim();
          const safeEv = ad.evidence.replace(/[\r\n`]+/g, " ").trim();
          lines.push(`- \`${safeId}\`: ${safeReason} *(evidence: \`${safeEv}\`)*`);
        }
      }

      if (j.criticalDefects.length > 0) {
        lines.push("", "**Critical / High Defects:**");
        for (const d of j.criticalDefects) {
          lines.push(`- **[${d.severity.toUpperCase()}]** (${d.attribution}): ${d.message}`);
        }
      }

      if (j.goldenCandidates && j.goldenCandidates.length > 0) {
        lines.push("", "**Suggested Golden Set Candidates (Advisory — Human Review):**");
        for (const c of j.goldenCandidates) {
          const sevTag = c.severity ? ` / ${c.severity}` : "";
          const safeStatement = c.statement.replace(/\r?\n+/g, " ").trim();
          const safeEvidence = c.evidence.replace(/\r?\n+/g, " ").replace(/`/g, "\\`").trim();
          lines.push(`- **[${c.kind.toUpperCase()}${sevTag}]** ${safeStatement} *(evidence: \`${safeEvidence}\`)*`);
        }
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Renders a concise Markdown execution summary for judge-free runs (`judgeMode: "none"`).
 */
export function renderExecutionSummaryMarkdown(summary: ExecutionSummaryReport): string {
  const lines: string[] = [
    `# dd-eval Execution Summary (No Judge): \`${summary.caseId}\``,
    "",
    `- **Eval ID:** \`${summary.evalId}\``,
    `- **Created:** ${summary.createdAt}`,
    `- **Status:** ${summary.status}`,
    `- **Cells Executed:** ${summary.cells.length}`,
    "",
    "| Cell | Flow | Run Status | Checks | Works | Repairs | HITL | Tokens | Time | Error |",
    "|---|---|---|---:|---:|---:|---:|---:|---:|---|",
  ];
  let sawPartial = false;
  for (const c of summary.cells) {
    const partial = c.usage?.completeness === "partial";
    if (partial) sawPartial = true;
    const chk = c.checksTotal > 0 ? `${c.checksPassed}/${c.checksTotal}` : "n/a";
    const flowCell = `${c.flow}${c.flowVersion ? `@${c.flowVersion}` : ""}${c.flowCommit ? ` (${c.flowCommit})` : ""}`;
    lines.push(
      `| \`${escapeCell(c.label)}\` | \`${escapeCell(flowCell)}\` | ${c.runStatus} | ${chk} | ${c.totalWorks} | ${c.repairRounds} | ${c.hitlTurns} | ${fmtTokens(c.usage?.totalTokens, partial)} | ${fmtSec(c.durationMs)} | ${c.error ? escapeCell(c.error) : "—"} |`,
    );
  }
  if (sawPartial) {
    lines.push("", "_`*` indicates `UsageSnapshot.completeness === \"partial\"`._");
  }
  lines.push(
    "",
    "To judge this run later:",
    "```bash",
    `dd-eval rejudge . --judges claude`,
    "```",
  );
  return `${lines.join("\n")}\n`;
}
