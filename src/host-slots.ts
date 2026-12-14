import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withFileLock, withFileLockSync } from "./file-lock.js";
import { atomicWriteJsonFile, isPidAlive } from "./fs-utils.js";

export interface HostSlotEntry {
  slotId: string;
  pid: number;
  evalId: string;
  evalDir: string;
  kind: "cell" | "judge";
  provider?: string;
  cellId?: string;
  label?: string;
  acquiredAt: string;
  heartbeatAt: string;
}

interface HostSlotRegistryFile {
  version: 1;
  updatedAt: string;
  slots: HostSlotEntry[];
}

export interface ProviderConcurrencyConfig {
  defaultLimit: number;
  overrides: Record<string, number>;
}

export interface HostSlotHolderSummary {
  pid: number;
  evalId: string;
  evalDir: string;
  cellSlots: number;
  judgeSlotsByProvider: Record<string, number>;
}

export interface HostSlotSnapshot {
  slotsFile: string;
  activeCellSlots: number;
  activeJudgeSlots: number;
  activeJudgeSlotsByProvider: Record<string, number>;
  holders: HostSlotHolderSummary[];
  entries: HostSlotEntry[];
}

export class HostConcurrencyError extends Error {
  readonly code = "HOST_CONCURRENCY_LIMIT";
  readonly snapshot?: HostSlotSnapshot;

  constructor(message: string, snapshot?: HostSlotSnapshot) {
    super(message);
    this.name = "HostConcurrencyError";
    this.snapshot = snapshot;
  }
}

export function defaultHostSlotsFile(): string {
  const override = process.env.DD_EVAL_SLOTS_FILE?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), ".dd-eval", "host-slots.json");
}

export function defaultHostMaxConcurrency(): number {
  const raw = process.env.DD_EVAL_HOST_MAX_CONCURRENCY?.trim();
  if (!raw) return 4;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`Invalid DD_EVAL_HOST_MAX_CONCURRENCY "${raw}": must be a positive integer`);
  }
  return Number(raw);
}

/**
 * Parses `--provider-concurrency` supporting either a uniform positive integer (`"1"`, `"2"`)
 * or per-provider limits (`"claude:2,codex:1,agy:1"`, optionally with `default:N`).
 */
export function parseProviderConcurrencySpec(raw: string): ProviderConcurrencyConfig {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Flag --provider-concurrency cannot be empty");
  }
  if (/^[1-9]\d*$/.test(trimmed)) {
    return { defaultLimit: Number(trimmed), overrides: {} };
  }
  if (/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid --provider-concurrency "${raw}": limit must be a positive integer`);
  }

  let defaultLimit = 1;
  const overrides: Record<string, number> = {};
  const seen = new Set<string>();

  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim();
    if (!part) {
      throw new Error(`Invalid --provider-concurrency "${raw}": empty entry`);
    }
    const colonIdx = part.indexOf(":");
    if (colonIdx === -1) {
      throw new Error(
        `Invalid --provider-concurrency entry "${part}": expected positive integer or "<provider>:<limit>" (e.g. "claude:2,codex:1")`,
      );
    }
    const provider = part.slice(0, colonIdx).trim();
    const limitRaw = part.slice(colonIdx + 1).trim();
    if (!provider) {
      throw new Error(`Invalid --provider-concurrency entry "${part}": missing provider name`);
    }
    if (!/^[1-9]\d*$/.test(limitRaw)) {
      throw new Error(`Invalid --provider-concurrency limit "${limitRaw}" for "${provider}": must be a positive integer`);
    }
    if (seen.has(provider)) {
      throw new Error(`Duplicate provider "${provider}" in --provider-concurrency "${raw}"`);
    }
    seen.add(provider);
    const limit = Number(limitRaw);
    if (provider === "default") {
      defaultLimit = limit;
    } else {
      overrides[provider] = limit;
    }
  }

  return { defaultLimit, overrides };
}

export function getProviderConcurrencyLimit(config: ProviderConcurrencyConfig, provider: string): number {
  return config.overrides[provider] ?? config.defaultLimit;
}

export function serializeProviderConcurrencySpec(config: ProviderConcurrencyConfig): string {
  const parts: string[] = [];
  if (Object.keys(config.overrides).length === 0) {
    return String(config.defaultLimit);
  }
  if (config.defaultLimit !== 1) {
    parts.push(`default:${config.defaultLimit}`);
  }
  for (const [k, v] of Object.entries(config.overrides)) {
    parts.push(`${k}:${v}`);
  }
  return parts.join(",");
}

function readRegistryUnlocked(slotsFile: string): HostSlotEntry[] {
  if (!fs.existsSync(slotsFile)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(slotsFile, "utf8")) as Partial<HostSlotRegistryFile>;
    if (!Array.isArray(raw.slots)) return [];
    return raw.slots.filter((s): s is HostSlotEntry => Boolean(s && typeof s.slotId === "string" && isPidAlive(s.pid)));
  } catch {
    return [];
  }
}

function writeRegistryUnlocked(slotsFile: string, slots: HostSlotEntry[]): void {
  const payload: HostSlotRegistryFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    slots,
  };
  atomicWriteJsonFile(slotsFile, payload);
}

function summarizeSlots(slotsFile: string, entries: HostSlotEntry[]): HostSlotSnapshot {
  const holderMap = new Map<string, HostSlotHolderSummary>();
  const activeJudgeSlotsByProvider: Record<string, number> = {};
  let activeCellSlots = 0;
  let activeJudgeSlots = 0;

  for (const e of entries) {
    if (e.kind === "cell") {
      activeCellSlots += 1;
    } else {
      activeJudgeSlots += 1;
      const prov = e.provider ?? "unknown";
      activeJudgeSlotsByProvider[prov] = (activeJudgeSlotsByProvider[prov] ?? 0) + 1;
    }
    const key = `${e.pid}::${e.evalId}`;
    let holder = holderMap.get(key);
    if (!holder) {
      holder = {
        pid: e.pid,
        evalId: e.evalId,
        evalDir: e.evalDir,
        cellSlots: 0,
        judgeSlotsByProvider: {},
      };
      holderMap.set(key, holder);
    }
    if (e.kind === "cell") {
      holder.cellSlots += 1;
    } else {
      const prov = e.provider ?? "unknown";
      holder.judgeSlotsByProvider[prov] = (holder.judgeSlotsByProvider[prov] ?? 0) + 1;
    }
  }

  return {
    slotsFile,
    activeCellSlots,
    activeJudgeSlots,
    activeJudgeSlotsByProvider,
    holders: Array.from(holderMap.values()),
    entries,
  };
}

export function formatSlotHolders(snapshot: HostSlotSnapshot): string {
  if (snapshot.holders.length === 0) return "(none)";
  return snapshot.holders
    .map((h) => {
      const judges = Object.entries(h.judgeSlotsByProvider)
        .map(([p, c]) => `${p}:${c}`)
        .join(",");
      return `pid=${h.pid} eval=${h.evalId} dir=${h.evalDir} (cells=${h.cellSlots}${judges ? `, judges=[${judges}]` : ""})`;
    })
    .join("; ");
}

export function inspectHostSlots(slotsFile = defaultHostSlotsFile()): HostSlotSnapshot {
  const resolved = path.resolve(slotsFile);
  return summarizeSlots(resolved, readRegistryUnlocked(resolved));
}

export interface HostSlotCoordinatorOptions {
  evalId: string;
  evalDir: string;
  hostMaxConcurrency?: number;
  providerLimits?: ProviderConcurrencyConfig;
  noWaitHost?: boolean;
  hostWaitTimeoutMs?: number;
  slotsFile?: string;
  pollIntervalMs?: number;
  onWaitLog?: (message: string) => void;
}

export interface AcquiredSlotHandle {
  slotId: string;
  release: () => Promise<void>;
}

/**
 * Coordinates cross-process subject cell slots (`--host-max-concurrency`) and per-provider
 * judge slots (`--provider-concurrency`) on this host via a lease-locked JSON registry.
 */
export class HostSlotCoordinator {
  readonly evalId: string;
  readonly evalDir: string;
  readonly hostMaxConcurrency: number;
  readonly providerLimits: ProviderConcurrencyConfig;
  readonly noWaitHost: boolean;
  readonly hostWaitTimeoutMs: number;
  readonly slotsFile: string;
  private readonly pollIntervalMs: number;
  private readonly onWaitLog: (message: string) => void;
  private readonly ownedSlotIds = new Set<string>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private readonly sigintHandler: () => void;
  private readonly sigtermHandler: () => void;

  constructor(opts: HostSlotCoordinatorOptions) {
    this.evalId = opts.evalId;
    this.evalDir = path.resolve(opts.evalDir);
    this.hostMaxConcurrency = opts.hostMaxConcurrency ?? defaultHostMaxConcurrency();
    if (!Number.isInteger(this.hostMaxConcurrency) || this.hostMaxConcurrency < 1) {
      throw new RangeError(`Invalid hostMaxConcurrency "${this.hostMaxConcurrency}": must be a positive integer`);
    }
    this.providerLimits = opts.providerLimits ?? { defaultLimit: 1, overrides: {} };
    this.noWaitHost = opts.noWaitHost === true;
    this.hostWaitTimeoutMs = opts.hostWaitTimeoutMs ?? 0;
    if (!Number.isInteger(this.hostWaitTimeoutMs) || this.hostWaitTimeoutMs < 0) {
      throw new RangeError(`Invalid hostWaitTimeoutMs "${this.hostWaitTimeoutMs}": must be >= 0`);
    }
    this.slotsFile = path.resolve(opts.slotsFile ?? defaultHostSlotsFile());
    this.pollIntervalMs = opts.pollIntervalMs ?? 400;
    this.onWaitLog = opts.onWaitLog ?? ((msg) => console.error(msg));

    const cleanupOnSignal = (signal: NodeJS.Signals) => {
      try {
        this.releaseOwnedSync();
      } finally {
        process.removeListener("SIGINT", this.sigintHandler);
        process.removeListener("SIGTERM", this.sigtermHandler);
        if (process.listenerCount(signal) === 0) {
          process.kill(process.pid, signal);
        }
      }
    };
    this.sigintHandler = () => cleanupOnSignal("SIGINT");
    this.sigtermHandler = () => cleanupOnSignal("SIGTERM");
    process.on("SIGINT", this.sigintHandler);
    process.on("SIGTERM", this.sigtermHandler);
  }

  assertRequestedCellConcurrency(requestedConcurrency: number): void {
    if (requestedConcurrency > this.hostMaxConcurrency) {
      const snap = inspectHostSlots(this.slotsFile);
      throw new HostConcurrencyError(
        `Requested --concurrency (${requestedConcurrency}) exceeds --host-max-concurrency (${this.hostMaxConcurrency}). Lower --concurrency or raise --host-max-concurrency / DD_EVAL_HOST_MAX_CONCURRENCY. Active host holders: ${formatSlotHolders(snap)}`,
        snap,
      );
    }
  }

  async acquireCellSlot(meta: { cellId: string; label?: string; provider?: string }): Promise<AcquiredSlotHandle> {
    return this.acquireSlot({ kind: "cell", ...meta });
  }

  async acquireJudgeSlot(
    provider: string,
    meta: { cellId?: string; label?: string },
  ): Promise<AcquiredSlotHandle> {
    return this.acquireSlot({ kind: "judge", provider, ...meta });
  }

  private async acquireSlot(req: {
    kind: "cell" | "judge";
    provider?: string;
    cellId?: string;
    label?: string;
  }): Promise<AcquiredSlotHandle> {
    const startMs = Date.now();
    let lastLogMs = 0;

    for (;;) {
      if (this.disposed) {
        throw new HostConcurrencyError("HostSlotCoordinator disposed while acquiring slot");
      }

      let acquired: HostSlotEntry | null = null;
      let blockingSnap: HostSlotSnapshot | null = null;
      let rejectedDisposed = false;

      const lockTimeoutMs = this.noWaitHost
        ? 2_000
        : this.hostWaitTimeoutMs > 0
          ? Math.min(30_000, Math.max(500, this.hostWaitTimeoutMs - (Date.now() - startMs)))
          : 30_000;

      await withFileLock(this.slotsFile, { leaseMs: 15_000, timeoutMs: lockTimeoutMs }, () => {
        if (this.disposed) {
          rejectedDisposed = true;
          return;
        }
        const entries = readRegistryUnlocked(this.slotsFile);
        const snap = summarizeSlots(this.slotsFile, entries);

        let canAcquire = false;
        if (req.kind === "cell") {
          canAcquire = snap.activeCellSlots < this.hostMaxConcurrency;
        } else {
          const prov = req.provider ?? "unknown";
          const provLimit = getProviderConcurrencyLimit(this.providerLimits, prov);
          const activeProv = snap.activeJudgeSlotsByProvider[prov] ?? 0;
          canAcquire = activeProv < provLimit;
        }

        if (canAcquire) {
          const now = new Date().toISOString();
          acquired = {
            slotId: `slot_${process.pid}_${crypto.randomBytes(6).toString("hex")}`,
            pid: process.pid,
            evalId: this.evalId,
            evalDir: this.evalDir,
            kind: req.kind,
            ...(req.provider ? { provider: req.provider } : {}),
            ...(req.cellId ? { cellId: req.cellId } : {}),
            ...(req.label ? { label: req.label } : {}),
            acquiredAt: now,
            heartbeatAt: now,
          };
          entries.push(acquired);
          writeRegistryUnlocked(this.slotsFile, entries);
          this.ownedSlotIds.add(acquired.slotId);
          this.ensureHeartbeatRunning();
        } else {
          blockingSnap = snap;
        }
      });

      if (rejectedDisposed || this.disposed) {
        if (acquired) {
          await this.releaseSlot((acquired as HostSlotEntry).slotId);
        }
        throw new HostConcurrencyError("HostSlotCoordinator disposed while acquiring slot");
      }

      if (acquired) {
        const slotId = (acquired as HostSlotEntry).slotId;
        let released = false;
        return {
          slotId,
          release: async () => {
            if (released) return;
            released = true;
            await this.releaseSlot(slotId);
          },
        };
      }

      const snap = blockingSnap ?? inspectHostSlots(this.slotsFile);
      const reason =
        req.kind === "cell"
          ? `Host cell concurrency limit reached (${snap.activeCellSlots}/${this.hostMaxConcurrency})`
          : `Host judge provider "${req.provider}" concurrency limit reached (${snap.activeJudgeSlotsByProvider[req.provider ?? "unknown"] ?? 0}/${getProviderConcurrencyLimit(this.providerLimits, req.provider ?? "unknown")})`;
      const detail = `${reason}. Target: ${req.label ?? req.cellId ?? req.kind}. Active holders: ${formatSlotHolders(snap)}`;

      if (this.noWaitHost) {
        throw new HostConcurrencyError(
          `${detail}. Aborting immediately because --no-wait-host is enabled.`,
          snap,
        );
      }

      if (this.hostWaitTimeoutMs > 0 && Date.now() - startMs >= this.hostWaitTimeoutMs) {
        throw new HostConcurrencyError(
          `${detail}. Timed out waiting after ${(this.hostWaitTimeoutMs / 1000).toFixed(1)}s.`,
          snap,
        );
      }

      const nowMs = Date.now();
      if (nowMs - lastLogMs >= 15_000) {
        lastLogMs = nowMs;
        this.onWaitLog(`[dd-eval] Waiting for host slot: ${detail}`);
      }

      await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    }
  }

  private ensureHeartbeatRunning(): void {
    if (this.heartbeatTimer || this.disposed) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.ownedSlotIds.size === 0 || this.disposed) return;
      void withFileLock(this.slotsFile, { leaseMs: 15_000 }, () => {
        const entries = readRegistryUnlocked(this.slotsFile);
        const now = new Date().toISOString();
        let changed = false;
        for (const e of entries) {
          if (this.ownedSlotIds.has(e.slotId)) {
            e.heartbeatAt = now;
            changed = true;
          }
        }
        if (changed) writeRegistryUnlocked(this.slotsFile, entries);
      }).catch(() => {
        // ignore transient heartbeat lock contention
      });
    }, 10_000);
    this.heartbeatTimer.unref?.();
  }

  private async releaseSlot(slotId: string): Promise<void> {
    await withFileLock(this.slotsFile, { leaseMs: 15_000 }, () => {
      const entries = readRegistryUnlocked(this.slotsFile).filter((e) => e.slotId !== slotId);
      writeRegistryUnlocked(this.slotsFile, entries);
      this.ownedSlotIds.delete(slotId);
    }).catch(() => {
      // Keep slotId in ownedSlotIds so dispose() retries release on shutdown
    });
    if (this.ownedSlotIds.size === 0 && this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private releaseOwnedSync(): void {
    if (this.ownedSlotIds.size === 0) return;
    const toRemove = new Set(this.ownedSlotIds);
    try {
      withFileLockSync(this.slotsFile, { leaseMs: 15_000, timeoutMs: 2_000 }, () => {
        const entries = readRegistryUnlocked(this.slotsFile).filter((e) => !toRemove.has(e.slotId));
        writeRegistryUnlocked(this.slotsFile, entries);
        this.ownedSlotIds.clear();
      });
    } catch {
      // ignore lock timeout during forced signal termination
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    process.removeListener("SIGINT", this.sigintHandler);
    process.removeListener("SIGTERM", this.sigtermHandler);
    if (this.ownedSlotIds.size > 0) {
      const toRemove = new Set(this.ownedSlotIds);
      await withFileLock(this.slotsFile, { leaseMs: 15_000 }, () => {
        const entries = readRegistryUnlocked(this.slotsFile).filter((e) => !toRemove.has(e.slotId));
        writeRegistryUnlocked(this.slotsFile, entries);
        this.ownedSlotIds.clear();
      }).catch(() => {
        // ignore on shutdown
      });
    }
  }
}
