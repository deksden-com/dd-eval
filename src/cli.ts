#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadHarnessProfiles, type EffortLevel, type HarnessProfile } from "@deksden-com/dd-flow-cli";
import {
  archiveEvalDir,
  buildBenchmarkEntries,
  extractEvalArchive,
  isEvalArchivePath,
  recordBenchmarkEntries,
} from "./archive.js";
import { loadCaseCatalog, loadEvalCase, parseMatrixSpec } from "./case-loader.js";
import { rejudgeMatrixEval, runMatrixEval } from "./matrix-runner.js";
import { renderMarkdownReport } from "./report.js";
import type { MatrixEvalReport } from "./types.js";

const EFFORT_LEVELS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
const BOOLEAN_FLAGS = new Set(["json", "help", "skip-grand-judge", "prune-repos"]);
const VALUE_FLAGS = new Set([
  "matrix",
  "judge",
  "effort",
  "until",
  "out",
  "library-dir",
  "concurrency",
  "judge-concurrency",
  "assessment",
  "archive-dir",
  "benchmarks-file",
  "profiles",
]);

export function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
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

function parseEffortFlag(flags: Record<string, string | boolean>): EffortLevel | undefined {
  const raw = strFlag(flags, "effort")?.trim();
  if (raw !== undefined && !EFFORT_LEVELS.has(raw as EffortLevel)) {
    throw new Error(`Invalid --effort "${raw}": expected low | medium | high | xhigh | max`);
  }
  return raw as EffortLevel | undefined;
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

function defaultCasesDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cases");
}

function defaultProfilesFile(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "profiles", "hybrid-benchmarks.json");
}

function loadMatrixProfiles(repoRoot: string, explicitProfilesPath?: string): Record<string, HarnessProfile> | undefined {
  if (explicitProfilesPath) {
    const resolved = path.resolve(explicitProfilesPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Profiles file not found: ${resolved}`);
    }
    return loadHarnessProfiles(path.join(os.homedir(), ".dd-flow"), repoRoot, [defaultProfilesFile(), resolved]);
  }
  const defaults = [defaultProfilesFile()].filter((p) => fs.existsSync(p));
  return loadHarnessProfiles(path.join(os.homedir(), ".dd-flow"), repoRoot, defaults);
}

function usage(): string {
  return [
    "dd-eval (v3) — orthogonal 2-axis golden-standard evaluation harness over dd-flow-cli",
    "",
    "Commands:",
    "  dd-eval list [<casesDir>] [--json]",
    "  dd-eval validate <caseDir> [--json]",
    "  dd-eval run <caseDir> --matrix <spec> [--profiles <file>] [--judge <harness[:model]>] [--effort <low|medium|high|xhigh|max>] [--until <stage>] [--out <dir>] [--archive-dir <dir>] [--prune-repos] [--benchmarks-file <file>] [--library-dir <dir>] [--concurrency <n>] [--judge-concurrency <n>] [--skip-grand-judge] [--json]",
    "  dd-eval archive <evalDir> [--out <file.tar.zst>] [--prune-repos] [--json]",
    "  dd-eval rejudge <evalDir|archive.tar.zst> [--assessment <file>] [--judge <harness[:model]>] [--effort <low|medium|high|xhigh|max>] [--concurrency <n>] [--benchmarks-file <file>] [--skip-grand-judge] [--json]",
    "  dd-eval report <evalDir|archive.tar.zst>",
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

  if (cmd === "list") {
    const casesDir = positional[1] ? path.resolve(positional[1]) : defaultCasesDir();
    const cases = loadCaseCatalog(casesDir);
    if (asJson) {
      console.log(
        JSON.stringify(
          cases.map((c) => ({
            id: c.id,
            title: c.title ?? null,
            tier: c.tier ?? null,
            complexity: c.complexity ?? null,
            tags: c.tags ?? [],
            targetAspects: c.targetAspects ?? [],
            estimatedMinutes: c.estimatedMinutes ?? null,
            checks: c.checks.length,
            scopes: Object.keys(c.assessment.scopes),
          })),
          null,
          2,
        ),
      );
    } else {
      console.log("| Tier | Complexity | Case ID | Title | Est. Min | Tags |");
      console.log("|---|---:|---|---|---:|---|");
      for (const c of cases) {
        console.log(
          `| ${c.tier ?? "-"} | ${c.complexity ?? "-"} | ${c.id} | ${c.title ?? "-"} | ${c.estimatedMinutes ?? "-"} | ${(c.tags ?? []).join(", ")} |`,
        );
      }
    }
    return;
  }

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
    const effort = parseEffortFlag(flags);
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const outDir = path.resolve(strFlag(flags, "out") ?? path.join(process.cwd(), "results", `${evalCase.id}-${ts}`));
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const judgeConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-concurrency"), "judge-concurrency");
    const explicitProfiles = strFlag(flags, "profiles");
    const profiles =
      explicitProfiles || cells.some((c) => Boolean(c.profileName))
        ? loadMatrixProfiles(evalCase.caseDir, explicitProfiles)
        : undefined;

    const report = await runMatrixEval({
      evalCase,
      cells,
      outDir,
      libraryDir: strFlag(flags, "library-dir") ?? defaultLibraryDir(),
      judgeHarness: judge.harness,
      judgeModel: judge.model,
      effort,
      profiles,
      concurrency,
      judgeConcurrency,
      stopAfterStage: strFlag(flags, "until"),
      skipGrandJudge: flags["skip-grand-judge"] === true,
    });

    const archiveDir = strFlag(flags, "archive-dir");
    const pruneRepos = flags["prune-repos"] === true;
    let savedArchivePath: string | null = null;
    if (archiveDir) {
      const arch = archiveEvalDir(outDir, {
        outDir: path.resolve(archiveDir),
        pruneRepos,
      });
      savedArchivePath = arch.archivePath;
    } else if (pruneRepos) {
      const arch = archiveEvalDir(outDir, { pruneRepos: true });
      savedArchivePath = arch.archivePath;
    }

    const benchmarksFile = strFlag(flags, "benchmarks-file");
    if (benchmarksFile) {
      recordBenchmarkEntries(benchmarksFile, buildBenchmarkEntries(report, evalCase, savedArchivePath));
    }

    if (asJson) {
      console.log(JSON.stringify({ outDir, archivePath: savedArchivePath, report }, null, 2));
    } else {
      console.log(renderMarkdownReport(report));
      console.log(`Saved report to ${path.join(outDir, "report.md")} and ${path.join(outDir, "report.json")}`);
      if (savedArchivePath) {
        console.log(`Archived eval to ${savedArchivePath}`);
      }
    }
    if (report.cells.length > 0 && report.cells.every((c) => Boolean(c.error))) {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "archive") {
    const evalDir = positional[1];
    if (!evalDir) throw new Error("Usage: dd-eval archive <evalDir> [--out <file>] [--prune-repos] [--json]");
    const res = archiveEvalDir(evalDir, {
      outPath: strFlag(flags, "out"),
      pruneRepos: flags["prune-repos"] === true,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`Archived ${evalDir} -> ${res.archivePath} (${res.codec}, ${(res.sizeBytes / 1024).toFixed(1)} KB)`);
    }
    return;
  }

  if (cmd === "rejudge") {
    const target = positional[1];
    if (!target) {
      throw new Error(
        "Usage: dd-eval rejudge <evalDir|archive.tar.zst> [--assessment <file>] [--judge <harness[:model]>] [--effort <low|medium|high|xhigh|max>] [--concurrency <n>] [--benchmarks-file <file>] [--skip-grand-judge] [--json]",
      );
    }
    const judge = parseJudgeFlag(strFlag(flags, "judge"));
    const effort = parseEffortFlag(flags);
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const isArchive = isEvalArchivePath(target);
    const extracted = isArchive ? extractEvalArchive(target) : null;
    const evalDir = extracted ? extracted.evalDir : target;
    let report: MatrixEvalReport;
    try {
      report = await rejudgeMatrixEval({
        evalDir,
        assessmentPath: strFlag(flags, "assessment"),
        judgeHarness: judge.harness,
        judgeModel: judge.model,
        effort,
        concurrency,
        skipGrandJudge: flags["skip-grand-judge"] === true,
      });
      if (isArchive) {
        archiveEvalDir(evalDir, { outPath: path.resolve(target) });
      }
    } finally {
      extracted?.cleanup();
    }
    const benchmarksFile = strFlag(flags, "benchmarks-file");
    if (benchmarksFile) {
      let evalCase = null;
      try {
        evalCase = loadEvalCase(report.caseDir);
      } catch {
        // ignore if moved
      }
      recordBenchmarkEntries(
        benchmarksFile,
        buildBenchmarkEntries(report, evalCase, isArchive ? path.resolve(target) : null),
      );
    }
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(renderMarkdownReport(report));
    }
    return;
  }

  if (cmd === "report") {
    const target = positional[1];
    if (!target) throw new Error("Usage: dd-eval report <evalDir|archive.tar.zst>");
    const extracted = isEvalArchivePath(target) ? extractEvalArchive(target) : null;
    const evalDir = extracted ? extracted.evalDir : path.resolve(target);
    try {
      const reportPath = path.join(evalDir, "report.json");
      if (!fs.existsSync(reportPath)) throw new Error(`Missing report.json in ${target}`);
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as MatrixEvalReport;
      console.log(renderMarkdownReport(report));
    } finally {
      extracted?.cleanup();
    }
    return;
  }

  throw new Error(`Unknown command: ${positional.join(" ")}`);
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntrypoint()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
