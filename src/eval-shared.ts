import fs from "node:fs";
import path from "node:path";
import type { EffortLevel, HarnessAdapter } from "@deksden-com/dd-harness";
import { loadEvalCase } from "./case-loader.js";
import type { HostSlotCoordinator, ProviderConcurrencyConfig } from "./host-slots.js";
import type { CellEvalArtifact, MatrixCellSpec } from "./types.js";

export interface JudgeTargetSpec {
  harness: string;
  model?: string;
  effort?: EffortLevel;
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

export function parseJudgeSpec(raw: string, fallbackEffort?: EffortLevel): JudgeTargetSpec {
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

export function parseJudgesSpec(raw: string, fallbackEffort?: EffortLevel): JudgeTargetSpec[] {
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
    const spec = parseJudgeSpec(part, fallbackEffort);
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
