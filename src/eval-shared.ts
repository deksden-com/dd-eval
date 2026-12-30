import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { EffortLevel, HarnessAdapter, HarnessProfile } from "@deksden-com/dd-harness";
import { parse as parseYaml } from "yaml";
import { loadEvalCase } from "./case-loader.js";
import type { HostSlotCoordinator, ProviderConcurrencyConfig } from "./host-slots.js";
import type { CellEvalArtifact, MatrixCellSpec } from "./types.js";

export interface FlowProvenance {
  flowVersion: string | null;
  flowCommit: string | null;
  flowHash: string | null;
}

const SKIP_FLOW_HASH_DIRS = new Set([".git", "node_modules"]);
const SKIP_FLOW_HASH_FILES = new Set([".DS_Store"]);

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function collectFlowFiles(rootDir: string, currentDir: string, prefix: string, out: string[]): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (ent.name.startsWith("._") || SKIP_FLOW_HASH_FILES.has(ent.name)) continue;
    const full = path.join(currentDir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_FLOW_HASH_DIRS.has(ent.name)) continue;
      collectFlowFiles(rootDir, full, prefix, out);
    } else if (ent.isFile()) {
      if (/\.test\./i.test(ent.name)) continue;
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      out.push(`${prefix}${rel}`);
    }
  }
}

/**
 * Resolves flow semantic version (`flow_version`), git short commit (+ `-dirty`),
 * and a 12-hex SHA-256 hash over the flow directory (and sibling `flows/_lib/` if present).
 */
export function resolveFlowProvenance(libraryDir: string | undefined, flowRef: string): FlowProvenance {
  const empty: FlowProvenance = { flowVersion: null, flowCommit: null, flowHash: null };
  const ref = flowRef.trim();
  if (!ref) return empty;

  let flowDir: string | null = null;
  const directPath = path.resolve(ref);
  if (isRegularFile(directPath) && path.basename(directPath) === "flow.yaml") {
    flowDir = path.dirname(directPath);
  } else if (isRegularFile(path.join(directPath, "flow.yaml"))) {
    flowDir = directPath;
  } else if (libraryDir) {
    const libFlowDir = path.join(path.resolve(libraryDir), "flows", ref);
    if (isRegularFile(path.join(libFlowDir, "flow.yaml"))) {
      flowDir = libFlowDir;
    }
  }
  if (!flowDir) return empty;

  const flowsParent = path.dirname(flowDir);
  const sharedLibDir =
    path.basename(flowsParent) === "flows" && fs.existsSync(path.join(flowsParent, "_lib"))
      ? path.join(flowsParent, "_lib")
      : null;

  let flowVersion: string | null = null;
  try {
    const parsed = parseYaml(fs.readFileSync(path.join(flowDir, "flow.yaml"), "utf8")) as Record<string, unknown> | null;
    const rawVer = parsed && typeof parsed === "object" ? (parsed.flow_version ?? parsed.flowVersion) : undefined;
    if (typeof rawVer === "string" || (typeof rawVer === "number" && Number.isFinite(rawVer))) {
      const cleaned = String(rawVer).trim();
      if (cleaned) flowVersion = cleaned;
    }
  } catch {
    // leave flowVersion null
  }

  let flowCommit: string | null = null;
  try {
    const sha = execFileSync("git", ["-C", flowDir, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (sha) {
      let dirty = false;
      try {
        const statusArgs = sharedLibDir
          ? ["-C", flowDir, "status", "--porcelain", "--", ".", "../_lib"]
          : ["-C", flowDir, "status", "--porcelain", "--", "."];
        const status = execFileSync("git", statusArgs, {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        dirty = status.length > 0;
      } catch {
        // leave dirty false
      }
      flowCommit = dirty ? `${sha}-dirty` : sha;
    }
  } catch {
    // flowDir may not be inside a git repo
  }

  let flowHash: string | null = null;
  try {
    const relEntries: Array<{ key: string; filePath: string }> = [];
    const flowRelFiles: string[] = [];
    collectFlowFiles(flowDir, flowDir, "", flowRelFiles);
    for (const rel of flowRelFiles) {
      relEntries.push({ key: rel, filePath: path.join(flowDir, rel) });
    }
    if (sharedLibDir && fs.statSync(sharedLibDir).isDirectory()) {
      const libRelFiles: string[] = [];
      collectFlowFiles(sharedLibDir, sharedLibDir, "", libRelFiles);
      for (const rel of libRelFiles) {
        relEntries.push({ key: `../_lib/${rel}`, filePath: path.join(sharedLibDir, rel) });
      }
    }
    relEntries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const hasher = crypto.createHash("sha256");
    for (const ent of relEntries) {
      hasher.update(`${ent.key}\0`);
      hasher.update(fs.readFileSync(ent.filePath));
      hasher.update("\0");
    }
    flowHash = hasher.digest("hex").slice(0, 12);
  } catch {
    // leave flowHash null rather than returning a partial hash
  }

  return { flowVersion, flowCommit, flowHash };
}

export interface JudgeTargetSpec {
  harness: string;
  model?: string;
  effort?: EffortLevel;
  profileName?: string;
  profile?: HarnessProfile;
}

export interface MinimalSavedState {
  evalId: string;
  caseId: string;
  caseDir: string;
  taskPrompt?: string;
  expectedCells?: MatrixCellSpec[];
  artifacts: CellEvalArtifact[];
}

const EFFORT_LEVEL_SET = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);

export function validatePositiveInt(raw: number, label: string): number {
  if (!Number.isInteger(raw) || raw < 1) {
    throw new RangeError(`Invalid ${label} "${raw}": must be a positive integer`);
  }
  return raw;
}

export class AsyncSemaphore {
  private readonly max: number;
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(limit: number) {
    this.max = validatePositiveInt(limit, "semaphore limit");
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < this.max) {
      this.active += 1;
    } else {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

export function normalizeProviderConcurrency(
  raw: number | ProviderConcurrencyConfig | undefined,
  defaultLimit = 1,
): ProviderConcurrencyConfig {
  if (raw === undefined) {
    return { defaultLimit: validatePositiveInt(defaultLimit, "provider concurrency"), overrides: {} };
  }
  if (typeof raw === "number") {
    return { defaultLimit: validatePositiveInt(raw, "provider concurrency"), overrides: {} };
  }
  const cleanOverrides: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw.overrides ?? {})) {
    cleanOverrides[k] = validatePositiveInt(v, `provider concurrency override "${k}"`);
  }
  return {
    defaultLimit: validatePositiveInt(raw.defaultLimit, "provider concurrency"),
    overrides: cleanOverrides,
  };
}

export function parseJudgeSpec(
  raw: string,
  fallbackEffort?: EffortLevel,
  profiles?: Record<string, HarnessProfile>,
): JudgeTargetSpec {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Judge spec cannot be empty");
  }
  let base = trimmed;
  let effort = fallbackEffort;
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx !== -1) {
    base = trimmed.slice(0, atIdx).trim();
    const effortRaw = trimmed.slice(atIdx + 1).trim();
    if (!EFFORT_LEVEL_SET.has(effortRaw as EffortLevel)) {
      throw new Error(`Invalid judge effort "${effortRaw}" in "${raw}": expected low | medium | high | xhigh | max`);
    }
    effort = effortRaw as EffortLevel;
  }
  if (base.toLowerCase().startsWith("profile:")) {
    const profileName = base.slice("profile:".length).trim();
    if (!profileName) {
      throw new Error(`Invalid judge spec "${raw}": missing profile name after "profile:"`);
    }
    if (!profiles) {
      return {
        harness: "profile",
        model: profileName,
        ...(effort ? { effort } : {}),
        profileName,
      };
    }
    const prof = profiles[profileName];
    if (!prof) {
      const avail = Object.keys(profiles).sort().join(", ") || "(none)";
      throw new Error(`Unknown judge/auditor profile "${profileName}" in "${raw}". Available: ${avail}`);
    }
    const resolvedEffort = effort ?? prof.effort;
    return {
      harness: prof.harness,
      ...(prof.model ? { model: prof.model } : {}),
      ...(resolvedEffort ? { effort: resolvedEffort } : {}),
      profileName,
      profile: prof,
    };
  }
  const colonIdx = base.indexOf(":");
  if (colonIdx === -1) {
    if (!base) throw new Error(`Invalid judge spec "${raw}": missing harness`);
    return { harness: base, ...(effort ? { effort } : {}) };
  }
  const harness = base.slice(0, colonIdx).trim();
  const model = base.slice(colonIdx + 1).trim();
  if (!harness) {
    throw new Error(`Invalid judge spec "${raw}": missing harness`);
  }
  return {
    harness,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  };
}

export function parseJudgesSpec(
  raw: string,
  fallbackEffort?: EffortLevel,
  profiles?: Record<string, HarnessProfile>,
): JudgeTargetSpec[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Flag --judges requires at least one judge spec");
  }
  const seen = new Set<string>();
  const specs: JudgeTargetSpec[] = [];
  for (const part of trimmed.split(",")) {
    if (!part.trim()) {
      throw new Error(`Empty judge entry in --judges "${raw}"`);
    }
    const spec = parseJudgeSpec(part, fallbackEffort, profiles);
    const key = `${spec.harness}::${spec.model ?? ""}::${spec.effort ?? ""}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate judge spec in --judges: "${part.trim()}"`);
    }
    seen.add(key);
    specs.push(spec);
  }
  return specs;
}

export function formatJudgeSlug(spec: JudgeTargetSpec): string {
  if (spec.profileName && spec.harness === "profile") {
    return ["profile", spec.profileName, spec.effort]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join("-")
      .replace(/[^a-zA-Z0-9._-]+/g, "_");
  }
  return [spec.harness, spec.model, spec.effort]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join("_")
    .replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export async function assertJudgePreflightAuth(judgeAdapter: HarnessAdapter, judgeHarness: string): Promise<void> {
  if (!judgeAdapter.preflightAuth) return;
  const authProbe = await judgeAdapter.preflightAuth();
  if (!authProbe.ok) {
    throw new Error(`Judge "${judgeHarness}" preflight failed: ${authProbe.error ?? "not authenticated"}`);
  }
}

export async function runWithHostAndProviderGates<T>(params: {
  harness: string;
  cellId?: string;
  label?: string;
  globalSemaphore?: AsyncSemaphore;
  providerSemaphore?: AsyncSemaphore;
  hostSlots?: HostSlotCoordinator;
  fn: () => Promise<T>;
}): Promise<T> {
  // Acquire providerSemaphore & hostSlots BEFORE globalSemaphore so waiting on one provider never starves another
  const execHostThenGlobal = async (): Promise<T> => {
    const execGlobal = async (): Promise<T> =>
      params.globalSemaphore ? params.globalSemaphore.run(params.fn) : params.fn();
    if (!params.hostSlots) return execGlobal();
    const slot = await params.hostSlots.acquireJudgeSlot(params.harness, {
      cellId: params.cellId,
      label: params.label,
    });
    try {
      return await execGlobal();
    } finally {
      await slot.release();
    }
  };
  return params.providerSemaphore ? params.providerSemaphore.run(execHostThenGlobal) : execHostThenGlobal();
}

export function loadEvalCaseOptionalRepo(caseDir: string): string | undefined {
  try {
    return loadEvalCase(caseDir).repo;
  } catch {
    return undefined;
  }
}

export function relocateCellArtifacts(evalDir: string, saved: MinimalSavedState): CellEvalArtifact[] {
  const repoFallback = fs.existsSync(saved.caseDir) ? loadEvalCaseOptionalRepo(saved.caseDir) : undefined;
  return saved.artifacts.map((a) => {
    const cellRoot = path.join(evalDir, "cells", a.cell.id);
    const localFlowHome = path.join(cellRoot, "flow-home");
    const localRepo = path.join(cellRoot, "repo");
    const localDiffPatch = path.join(cellRoot, "diff.patch");
    const localResultBundle = path.join(cellRoot, "result.bundle");
    return {
      ...a,
      runHomeDir: fs.existsSync(localFlowHome)
        ? localFlowHome
        : fs.existsSync(a.runHomeDir)
          ? a.runHomeDir
          : localFlowHome,
      repoCheckoutDir: fs.existsSync(localRepo)
        ? localRepo
        : fs.existsSync(a.repoCheckoutDir)
          ? a.repoCheckoutDir
          : localRepo,
      repoSource: a.repoSource ?? repoFallback,
      diffPatchPath: fs.existsSync(localDiffPatch)
        ? localDiffPatch
        : a.diffPatchPath && fs.existsSync(a.diffPatchPath)
          ? a.diffPatchPath
          : undefined,
      resultBundlePath: fs.existsSync(localResultBundle)
        ? localResultBundle
        : a.resultBundlePath && fs.existsSync(a.resultBundlePath)
          ? a.resultBundlePath
          : undefined,
    };
  });
}

export function selectCellArtifacts(
  relocatedArtifacts: CellEvalArtifact[],
  saved: Pick<MinimalSavedState, "expectedCells">,
  requestedCells?: string[],
): { selected: CellEvalArtifact[]; isSubset: boolean } {
  const expectedCount = saved.expectedCells?.length ?? relocatedArtifacts.length;
  if (!requestedCells || requestedCells.length === 0) {
    return {
      selected: relocatedArtifacts,
      isSubset: relocatedArtifacts.length < expectedCount,
    };
  }

  const completedList = relocatedArtifacts.map((a) => `${a.cell.id} (${a.cell.label})`).join(", ") || "(none)";
  const expectedIds = new Set((saved.expectedCells ?? []).flatMap((c) => [c.id, c.label]));
  const chosen: CellEvalArtifact[] = [];
  const seenIds = new Set<string>();

  for (const rawSel of requestedCells) {
    const sel = rawSel.trim();
    if (!sel) continue;
    const match = relocatedArtifacts.find((a) => a.cell.id === sel || a.cell.label === sel);
    if (!match) {
      if (expectedIds.has(sel)) {
        throw new Error(
          `Cell "${sel}" is still running / not completed yet in eval-state.json. Completed cells: ${completedList}`,
        );
      }
      throw new Error(`Cell "${sel}" not found in eval-state.json. Completed cells: ${completedList}`);
    }
    if (!seenIds.has(match.cell.id)) {
      seenIds.add(match.cell.id);
      chosen.push(match);
    }
  }

  if (chosen.length === 0) {
    throw new Error("No valid cell selectors provided in --cells");
  }
  return {
    selected: chosen,
    isSubset: true,
  };
}
