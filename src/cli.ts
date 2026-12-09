#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EffortLevel } from "@deksden-com/dd-flow-cli";
import { loadEvalCase, parseMatrixSpec } from "./case-loader.js";
import { rejudgeMatrixEval, runMatrixEval } from "./matrix-runner.js";
import { renderMarkdownReport } from "./report.js";
import type { MatrixEvalReport } from "./types.js";

const EFFORT_LEVELS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
const BOOLEAN_FLAGS = new Set(["json", "help", "skip-grand-judge"]);
const VALUE_FLAGS = new Set(["matrix", "judge", "effort", "until", "out", "library-dir", "concurrency", "assessment"]);

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        const key = a.slice(2, eq);
        const val = a.slice(eq + 1);
        if (VALUE_FLAGS.has(key) && !val.trim()) {
          throw new Error(`Flag --${key} requires a non-empty value`);
        }
        flags[key] = val;
        continue;
      }
      const key = a.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      if (VALUE_FLAGS.has(key)) {
        const next = args[i + 1];
        if (!next || next.startsWith("--")) {
          throw new Error(`Flag --${key} requires a value`);
        }
        flags[key] = next;
        i += 1;
        continue;
      }
      throw new Error(`Unknown flag: --${key}`);
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function parsePositiveIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(raw.trim())) {
    throw new Error(`Invalid --${name} "${raw}": must be a positive integer`);
  }
  return Number(raw.trim());
}

function parseJudgeFlag(raw: string | undefined): { harness: string; model?: string } {
  const val = (raw ?? "claude").trim();
  const idx = val.indexOf(":");
  if (idx === -1) return { harness: val };
  return { harness: val.slice(0, idx).trim(), model: val.slice(idx + 1).trim() || undefined };
}

function defaultLibraryDir(): string {
  if (process.env.DD_MEMORYBANK) return path.resolve(process.env.DD_MEMORYBANK);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dd-memorybank");
}

function usage(): string {
  return [
    "dd-eval (v3) — orthogonal 2-axis golden-standard evaluation harness over dd-flow-cli",
    "",
    "Commands:",
    "  dd-eval validate <caseDir> [--json]",
    "  dd-eval run <caseDir> --matrix <spec> [--judge <harness[:model]>] [--effort <low|medium|high|xhigh|max>] [--until <stage>] [--out <dir>] [--library-dir <dir>] [--concurrency <n>] [--skip-grand-judge] [--json]",
    "  dd-eval rejudge <evalDir> [--assessment <file>] [--judge <harness[:model]>] [--skip-grand-judge] [--json]",
    "  dd-eval report <evalDir>",
  ].join("\n");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(usage());
    return;
  }

  const { positional, flags } = parseFlags(argv);
  const asJson = flags.json === true;
  const cmd = positional[0];

  if (cmd === "validate") {
    const caseDir = positional[1];
    if (!caseDir) throw new Error("Usage: dd-eval validate <caseDir>");
    const c = loadEvalCase(caseDir);
    const summary = {
      ok: true,
      id: c.id,
      repo: c.repo,
      baseRef: c.baseRef,
      flow: c.flow,
      stopAfterStage: c.stopAfterStage ?? null,
      checks: c.checks.length,
      hitlRules: c.hitl.rules.length,
      scopes: Object.keys(c.assessment.scopes),
    };
    console.log(asJson ? JSON.stringify(summary, null, 2) : `VALID case "${c.id}" (scopes: ${summary.scopes.join(", ")})`);
    return;
  }

  if (cmd === "run") {
    const caseDir = positional[1];
    const matrixRaw = strFlag(flags, "matrix");
    if (!caseDir || !matrixRaw) {
      throw new Error("Usage: dd-eval run <caseDir> --matrix <codex,claude,...> [--judge <harness[:model]>] [--out <dir>]");
    }
    const evalCase = loadEvalCase(caseDir);
    const cells = parseMatrixSpec(matrixRaw);
    const judge = parseJudgeFlag(strFlag(flags, "judge"));
    const effortRaw = strFlag(flags, "effort");
    if (effortRaw !== undefined && !EFFORT_LEVELS.has(effortRaw as EffortLevel)) {
      throw new Error(`Invalid --effort "${effortRaw}": expected low | medium | high | xhigh | max`);
    }
    const effort = effortRaw as EffortLevel | undefined;
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const outDir = path.resolve(strFlag(flags, "out") ?? path.join(process.cwd(), "results", `${evalCase.id}-${ts}`));
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");

    const report = await runMatrixEval({
      evalCase,
      cells,
      outDir,
      libraryDir: strFlag(flags, "library-dir") ?? defaultLibraryDir(),
      judgeHarness: judge.harness,
      judgeModel: judge.model,
      effort,
      concurrency,
      stopAfterStage: strFlag(flags, "until"),
      skipGrandJudge: flags["skip-grand-judge"] === true,
    });

    if (asJson) {
      console.log(JSON.stringify({ outDir, report }, null, 2));
    } else {
      console.log(renderMarkdownReport(report));
      console.log(`Saved report to ${path.join(outDir, "report.md")} and ${path.join(outDir, "report.json")}`);
    }
    if (report.cells.length > 0 && report.cells.every((c) => Boolean(c.error))) {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "rejudge") {
    const evalDir = positional[1];
    if (!evalDir) throw new Error("Usage: dd-eval rejudge <evalDir> [--assessment <file>] [--judge <harness[:model]>]");
    const judge = parseJudgeFlag(strFlag(flags, "judge"));
    const report = await rejudgeMatrixEval({
      evalDir,
      assessmentPath: strFlag(flags, "assessment"),
      judgeHarness: judge.harness,
      judgeModel: judge.model,
      skipGrandJudge: flags["skip-grand-judge"] === true,
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(renderMarkdownReport(report));
    }
    return;
  }

  if (cmd === "report") {
    const evalDir = positional[1];
    if (!evalDir) throw new Error("Usage: dd-eval report <evalDir>");
    const reportPath = path.join(path.resolve(evalDir), "report.json");
    if (!fs.existsSync(reportPath)) throw new Error(`Missing report.json in ${evalDir}`);
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as MatrixEvalReport;
    console.log(renderMarkdownReport(report));
    return;
  }

  throw new Error(`Unknown command: ${positional.join(" ")}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
