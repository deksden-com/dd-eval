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
import {
  assertDistinctBenchmarkJudgeKeys,
  type BatchRejudgeItemResult,
  type BatchRejudgeResult,
  type JudgeTargetSpec,
  parseJudgeSpec,
  parseJudgesSpec,
  rejudgeBatch,
  runMatrixEval,
} from "./matrix-runner.js";
import { renderMarkdownReport } from "./report.js";
import type { MatrixEvalReport } from "./types.js";

const EFFORT_LEVELS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
const BOOLEAN_FLAGS = new Set(["json", "help", "skip-grand-judge", "prune-repos", "update-archive"]);
const VALUE_FLAGS = new Set([
  "matrix",
  "judge",
  "judges",
  "effort",
  "until",
  "out",
  "library-dir",
  "concurrency",
  "judge-concurrency",
  "provider-concurrency",
  "assessment",
  "archive-dir",
  "benchmarks-file",
  "profiles",
  "targets-dir",
]);

const ALLOWED_FLAGS_BY_CMD: Record<string, Set<string>> = {
  list: new Set(["json"]),
  validate: new Set(["json"]),
  run: new Set([
    "matrix",
    "profiles",
    "judge",
    "judges",
    "effort",
    "until",
    "out",
    "archive-dir",
    "prune-repos",
    "benchmarks-file",
    "library-dir",
    "concurrency",
    "judge-concurrency",
    "skip-grand-judge",
    "json",
  ]),
  archive: new Set(["out", "prune-repos", "json"]),
  rejudge: new Set([
    "targets-dir",
    "out",
    "assessment",
    "judge",
    "judges",
    "effort",
    "concurrency",
    "provider-concurrency",
    "update-archive",
    "benchmarks-file",
    "skip-grand-judge",
    "json",
  ]),
  report: new Set([]),
};

export function validateCommandFlags(cmd: string | undefined, flags: Record<string, string | boolean>): void {
  if (!cmd) return;
  const allowed = ALLOWED_FLAGS_BY_CMD[cmd];
  if (!allowed) return;
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      throw new Error(`Flag --${key} is not supported for command "${cmd}"`);
    }
  }
}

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
        if (!BOOLEAN_FLAGS.has(key) && !VALUE_FLAGS.has(key)) {
          throw new Error(`Unknown flag: --${key}`);
        }
        if (VALUE_FLAGS.has(key) && !val.trim()) {
          throw new Error(`Flag --${key} requires a non-empty value`);
        }
        flags[key] = BOOLEAN_FLAGS.has(key) ? val !== "false" : val;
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

function resolveCliJudges(flags: Record<string, string | boolean>, fallbackEffort?: EffortLevel): JudgeTargetSpec[] {
  const single = strFlag(flags, "judge");
  const multi = strFlag(flags, "judges");
  if (single !== undefined && multi !== undefined) {
    throw new Error("Cannot pass both --judge and --judges simultaneously");
  }
  if (multi !== undefined) {
    return parseJudgesSpec(multi, fallbackEffort);
  }
  return [parseJudgeSpec(single ?? "claude", fallbackEffort)];
}

export function resolveRejudgeTargets(positionalTargets: string[], targetsDir?: string): string[] {
  const seen = new Set<string>();
  const resolved: string[] = [];
  const addUnique = (p: string): void => {
    const abs = path.resolve(p);
    if (!seen.has(abs)) {
      seen.add(abs);
      resolved.push(abs);
    }
  };

  for (const raw of positionalTargets) {
    if (raw.trim()) addUnique(raw);
  }

  if (targetsDir !== undefined) {
    const dirAbs = path.resolve(targetsDir);
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
      throw new Error(`Targets directory not found: ${dirAbs}`);
    }
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dirAbs, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isFile() && isEvalArchivePath(fullPath)) {
        addUnique(fullPath);
      } else if (stat.isDirectory() && fs.existsSync(path.join(fullPath, "eval-state.json"))) {
        addUnique(fullPath);
      }
    }
  }

  return resolved;
}

function renderBatchRejudgeMarkdown(batch: BatchRejudgeResult): string {
  const lines: string[] = [
    `# Batch Rejudge Summary (${batch.succeeded}/${batch.totalJobs} succeeded, ${batch.failed} failed)`,
    "",
    "| Target | Judge | Eval ID | Top Cell | Status | Out Dir | Time |",
    "|---|---|---|---|---|---|---:|",
  ];
  for (const item of batch.items) {
    const top = item.report?.ranking[0];
    const topTxt = top ? `${top.label} (${top.combinedScore.toFixed(1)})` : "—";
    const statusTxt = item.error ? `FAILED: ${item.error.replace(/\|/g, "/")}` : "OK";
    lines.push(
      `| ${path.basename(item.target)} | ${item.judgeSlug} | ${item.evalId ?? "—"} | ${topTxt} | ${statusTxt} | ${item.outDir ?? "(temp/in-memory)"} | ${(item.durationMs / 1000).toFixed(1)}s |`,
    );
  }
  return `${lines.join("\n")}\n`;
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
    "  dd-eval run <caseDir> --matrix <spec> [--profiles <file>] [--judge <harness[:model][@effort]> | --judges <spec1,spec2,...>] [--effort <low|medium|high|xhigh|max>] [--until <stage>] [--out <dir>] [--archive-dir <dir>] [--prune-repos] [--benchmarks-file <file>] [--library-dir <dir>] [--concurrency <n>] [--judge-concurrency <n>] [--skip-grand-judge] [--json]",
    "  dd-eval archive <evalDir> [--out <file.tar.zst>] [--prune-repos] [--json]",
    "  dd-eval rejudge <target1> [target2 ...] [--targets-dir <dir>] [--out <dir>] [--assessment <file>] [--judge <harness[:model][@effort]> | --judges <spec1,spec2,...>] [--effort <low|medium|high|xhigh|max>] [--concurrency <n>] [--provider-concurrency <n>] [--update-archive] [--benchmarks-file <file>] [--skip-grand-judge] [--json]",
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
  validateCommandFlags(cmd, flags);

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
    const effort = parseEffortFlag(flags);
    // For `run`, --effort controls candidate cells; judges stay at default effort unless explicitly specified via @effort
    const judges = resolveCliJudges(flags, undefined);
    const primaryJudge = judges[0]!;
    const additionalJudges = judges.slice(1);
    const benchmarksFile = strFlag(flags, "benchmarks-file");
    if (benchmarksFile) {
      assertDistinctBenchmarkJudgeKeys(judges);
    }
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const outDir = path.resolve(strFlag(flags, "out") ?? path.join(process.cwd(), "results", `${evalCase.id}-${ts}`));
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const judgeConcurrency = parsePositiveIntFlag(strFlag(flags, "judge-concurrency"), "judge-concurrency");
    const explicitProfiles = strFlag(flags, "profiles");
    const profiles =
      explicitProfiles || cells.some((c) => Boolean(c.profileName))
        ? loadMatrixProfiles(evalCase.caseDir, explicitProfiles)
        : undefined;

    const additionalResults: BatchRejudgeItemResult[] = [];
    const report = await runMatrixEval({
      evalCase,
      cells,
      outDir,
      libraryDir: strFlag(flags, "library-dir") ?? defaultLibraryDir(),
      judgeHarness: primaryJudge.harness,
      judgeModel: primaryJudge.model,
      judgeEffort: primaryJudge.effort,
      additionalJudges,
      onAdditionalJudgeResult: (item) => additionalResults.push(item),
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

    if (benchmarksFile) {
      const allEntries = [
        ...buildBenchmarkEntries(report, evalCase, savedArchivePath),
        ...additionalResults.flatMap((extra) =>
          extra.report ? buildBenchmarkEntries(extra.report, evalCase, savedArchivePath) : [],
        ),
      ];
      recordBenchmarkEntries(benchmarksFile, allEntries);
    }

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            outDir,
            archivePath: savedArchivePath,
            report,
            ...(additionalResults.length > 0
              ? {
                  additionalReports: additionalResults.map((r) => ({
                    judge: r.judgeSlug,
                    outDir: r.outDir,
                    error: r.error,
                    report: r.report,
                  })),
                }
              : {}),
          },
          null,
          2,
        ),
      );
    } else {
      console.log(renderMarkdownReport(report));
      console.log(`Saved report to ${path.join(outDir, "report.md")} and ${path.join(outDir, "report.json")}`);
      for (const extra of additionalResults) {
        if (extra.error) {
          console.error(`Additional judge "${extra.judgeSlug}" failed: ${extra.error}`);
        } else if (extra.outDir) {
          console.log(`Saved additional judge "${extra.judgeSlug}" report to ${extra.outDir}`);
        }
      }
      if (savedArchivePath) {
        console.log(`Archived eval to ${savedArchivePath}`);
      }
    }
    const anyAdditionalFailed = additionalResults.some((r) => r.error !== null);
    if ((report.cells.length > 0 && report.cells.every((c) => Boolean(c.error))) || anyAdditionalFailed) {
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
    const targets = resolveRejudgeTargets(positional.slice(1), strFlag(flags, "targets-dir"));
    if (targets.length === 0) {
      throw new Error(
        "Usage: dd-eval rejudge <target1> [target2 ...] [--targets-dir <dir>] [--out <dir>] [--assessment <file>] [--judge <harness[:model]> | --judges <spec1,spec2,...>] [--effort <low|medium|high|xhigh|max>] [--concurrency <n>] [--provider-concurrency <n>] [--update-archive] [--benchmarks-file <file>] [--skip-grand-judge] [--json]",
      );
    }
    const effort = parseEffortFlag(flags);
    const judges = resolveCliJudges(flags, effort);
    const concurrency = parsePositiveIntFlag(strFlag(flags, "concurrency"), "concurrency");
    const providerConcurrency = parsePositiveIntFlag(strFlag(flags, "provider-concurrency"), "provider-concurrency");

    const batch = await rejudgeBatch({
      targets,
      judges,
      assessmentPath: strFlag(flags, "assessment"),
      outDir: strFlag(flags, "out"),
      updateArchive: flags["update-archive"] === true,
      benchmarksFile: strFlag(flags, "benchmarks-file"),
      concurrency,
      providerConcurrency,
      skipGrandJudge: flags["skip-grand-judge"] === true,
    });

    if (targets.length === 1 && judges.length === 1) {
      const only = batch.items[0]!;
      if (only.error || !only.report) {
        throw new Error(only.error ?? "Rejudge failed");
      }
      if (asJson) {
        console.log(JSON.stringify(only.report, null, 2));
      } else {
        console.log(renderMarkdownReport(only.report));
      }
      return;
    }

    if (asJson) {
      console.log(JSON.stringify(batch, null, 2));
    } else {
      console.log(renderBatchRejudgeMarkdown(batch));
    }
    if (batch.failed > 0) {
      process.exitCode = 1;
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
