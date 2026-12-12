import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FileLockOptions {
  /** Maximum lifetime of a lock lease before other contenders may recover it (default: 15000 ms). */
  leaseMs?: number;
  /** Maximum total wait time to acquire the lock before throwing (default: 30000 ms). */
  timeoutMs?: number;
  /** Base retry delay during contention (default: 25 ms). */
  retryBaseMs?: number;
  /** Maximum retry delay cap during exponential backoff (default: 250 ms). */
  retryMaxMs?: number;
}

export interface FileLockMetadata {
  pid: number;
  hostname: string;
  token: string;
  acquiredAtMs: number;
  leaseMs: number;
  expiresAtMs: number;
}

interface NormalizedLockOptions {
  leaseMs: number;
  timeoutMs: number;
  retryBaseMs: number;
  retryMaxMs: number;
}

type ExistingLockState =
  | { kind: "missing" }
  | { kind: "corrupt"; mtimeMs: number }
  | { kind: "valid"; meta: FileLockMetadata; mtimeMs: number };

const RECOVER_STALE_MS = 5_000;
const SLEEP_INT32 = new Int32Array(new SharedArrayBuffer(4));

function validatePositiveNumber(raw: number | undefined, fallback: number, label: string): number {
  const val = raw ?? fallback;
  if (!Number.isFinite(val) || val <= 0) {
    throw new RangeError(`Invalid ${label} "${val}": must be a positive number`);
  }
  return val;
}

function normalizeLockOptions(opts?: FileLockOptions): NormalizedLockOptions {
  const retryBaseMs = validatePositiveNumber(opts?.retryBaseMs, 25, "lock retryBaseMs");
  const retryMaxMs = Math.max(retryBaseMs, validatePositiveNumber(opts?.retryMaxMs, 250, "lock retryMaxMs"));
  return {
    leaseMs: validatePositiveNumber(opts?.leaseMs, 15_000, "lock leaseMs"),
    timeoutMs: validatePositiveNumber(opts?.timeoutMs, 30_000, "lock timeoutMs"),
    retryBaseMs,
    retryMaxMs,
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but belongs to another user; ESRCH means no such process
    return code === "EPERM";
  }
}

function isValidLockMetadata(raw: unknown): raw is FileLockMetadata {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.pid === "number" &&
    typeof obj.hostname === "string" &&
    typeof obj.token === "string" &&
    obj.token.length > 0 &&
    typeof obj.acquiredAtMs === "number" &&
    typeof obj.leaseMs === "number" &&
    typeof obj.expiresAtMs === "number"
  );
}

function readExistingLock(lockPath: string): ExistingLockState {
  let stat: fs.Stats;
  let text: string;
  try {
    stat = fs.statSync(lockPath);
    text = fs.readFileSync(lockPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { kind: "missing" };
    return { kind: "corrupt", mtimeMs: Date.now() };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isValidLockMetadata(parsed)) {
      return { kind: "valid", meta: parsed, mtimeMs: stat.mtimeMs };
    }
  } catch {
    // partial or corrupt write
  }
  return { kind: "corrupt", mtimeMs: stat.mtimeMs };
}

function isLockStale(state: ExistingLockState, nowMs: number, fallbackLeaseMs: number, localHost: string): boolean {
  if (state.kind === "missing") return false;
  if (state.kind === "corrupt") {
    return nowMs - state.mtimeMs >= Math.min(fallbackLeaseMs, RECOVER_STALE_MS);
  }
  if (nowMs > state.meta.expiresAtMs) return true;
  if (state.meta.hostname === localHost && !isPidAlive(state.meta.pid)) return true;
  return false;
}

function writeLockExclusive(lockPath: string, leaseMs: number, localHost: string): FileLockMetadata | null {
  const token = crypto.randomUUID();
  const acquiredAtMs = Date.now();
  const meta: FileLockMetadata = {
    pid: process.pid,
    hostname: localHost,
    token,
    acquiredAtMs,
    leaseMs,
    expiresAtMs: acquiredAtMs + leaseMs,
  };
  const payload = JSON.stringify(meta);
  const tmpPath = `${lockPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;

  try {
    // Atomic write-then-hardlink eliminates any 0-byte initialization window on POSIX filesystems
    fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      fs.linkSync(tmpPath, lockPath);
      return meta;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") return null;
      if (code !== "EPERM" && code !== "ENOTSUP") throw err;
    }
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }

  // Fallback for filesystems without hard-link support
  let fd: number;
  try {
    fd = fs.openSync(lockPath, "wx", 0o600);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") return null;
    throw err;
  }
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.closeSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    releaseLockByToken(lockPath, token);
    throw err;
  }
  return meta;
}

function releaseLockByToken(lockPath: string, ownToken: string): void {
  const current = readExistingLock(lockPath);
  if (current.kind === "valid" && current.meta.token === ownToken) {
    fs.rmSync(lockPath, { force: true });
  }
}

function tryBreakStaleLock(
  lockPath: string,
  observed: ExistingLockState,
  fallbackLeaseMs: number,
  localHost: string,
): boolean {
  const recoverPath = `${lockPath}.recover`;
  const recoverMeta = writeLockExclusive(recoverPath, RECOVER_STALE_MS, localHost);
  if (!recoverMeta) {
    // Clean truly orphaned recovery guard (> 2x recover window or dead local PID), then force caller to back off
    const existingRecover = readExistingLock(recoverPath);
    if (existingRecover.kind !== "missing") {
      const nowMs = Date.now();
      const recoverOrphaned =
        (existingRecover.kind === "valid" &&
          (nowMs > existingRecover.meta.expiresAtMs + RECOVER_STALE_MS ||
            (existingRecover.meta.hostname === localHost && !isPidAlive(existingRecover.meta.pid)))) ||
        (existingRecover.kind === "corrupt" && nowMs - existingRecover.mtimeMs > RECOVER_STALE_MS * 2);
      if (recoverOrphaned) {
        if (existingRecover.kind === "valid") {
          releaseLockByToken(recoverPath, existingRecover.meta.token);
        } else {
          fs.rmSync(recoverPath, { force: true });
        }
      }
    }
    return false;
  }

  try {
    const current = readExistingLock(lockPath);
    if (current.kind === "missing") return true;
    const nowMs = Date.now();
    // Bail out if recovery itself stalled past half the recover guard window so we never break a new owner's lock
    if (nowMs - recoverMeta.acquiredAtMs >= RECOVER_STALE_MS / 2) {
      return false;
    }
    if (!isLockStale(current, nowMs, fallbackLeaseMs, localHost)) return false;

    if (observed.kind === "valid" && current.kind === "valid" && current.meta.token !== observed.meta.token) {
      return false;
    }
    if (current.kind === "valid") {
      releaseLockByToken(lockPath, current.meta.token);
    } else {
      fs.rmSync(lockPath, { force: true });
    }
    return true;
  } finally {
    releaseLockByToken(recoverPath, recoverMeta.token);
  }
}

function tryAcquireStep(lockPath: string, opts: NormalizedLockOptions, localHost: string): {
  token: string | null;
  retryImmediately: boolean;
} {
  const created = writeLockExclusive(lockPath, opts.leaseMs, localHost);
  if (created) return { token: created.token, retryImmediately: false };

  const existing = readExistingLock(lockPath);
  if (existing.kind === "missing") {
    return { token: null, retryImmediately: true };
  }
  if (isLockStale(existing, Date.now(), opts.leaseMs, localHost)) {
    const broken = tryBreakStaleLock(lockPath, existing, opts.leaseMs, localHost);
    if (broken) return { token: null, retryImmediately: true };
  }
  return { token: null, retryImmediately: false };
}

function computeDelayMs(attempt: number, opts: NormalizedLockOptions, deadlineMs: number): number {
  const remaining = Math.max(1, deadlineMs - Date.now());
  const cap = Math.min(opts.retryMaxMs, opts.retryBaseMs * Math.pow(1.5, Math.min(attempt, 10)));
  const jittered = Math.max(1, Math.floor(cap * (0.5 + Math.random() * 0.5)));
  return Math.min(remaining, jittered);
}

function sleepSync(ms: number): void {
  Atomics.wait(SLEEP_INT32, 0, 0, Math.max(1, Math.floor(ms)));
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.floor(ms))));
}

function prepareLockPath(targetPath: string): string {
  const absTarget = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(absTarget), { recursive: true });
  return `${absTarget}.lock`;
}

/**
 * Synchronously executes `fn` while holding an exclusive cross-process lease lock on `targetPath`.
 * Automatically recovers expired leases or locks held by dead local PIDs without unlinking newer owners.
 */
export function withFileLockSync<T>(targetPath: string, opts: FileLockOptions | undefined, fn: () => T): T {
  const norm = normalizeLockOptions(opts);
  const lockPath = prepareLockPath(targetPath);
  const localHost = os.hostname();
  const deadlineMs = Date.now() + norm.timeoutMs;
  let attempt = 0;

  for (;;) {
    const step = tryAcquireStep(lockPath, norm, localHost);
    if (step.token) {
      try {
        return fn();
      } finally {
        releaseLockByToken(lockPath, step.token);
      }
    }
    if (Date.now() >= deadlineMs) {
      throw new Error(`Timed out after ${norm.timeoutMs}ms waiting for file lock ${lockPath}`);
    }
    if (!step.retryImmediately) {
      sleepSync(computeDelayMs(attempt++, norm, deadlineMs));
    }
  }
}

/**
 * Asynchronously executes `fn` while holding an exclusive cross-process lease lock on `targetPath`.
 * Automatically recovers expired leases or locks held by dead local PIDs without unlinking newer owners.
 */
export async function withFileLock<T>(
  targetPath: string,
  opts: FileLockOptions | undefined,
  fn: () => Promise<T> | T,
): Promise<T> {
  const norm = normalizeLockOptions(opts);
  const lockPath = prepareLockPath(targetPath);
  const localHost = os.hostname();
  const deadlineMs = Date.now() + norm.timeoutMs;
  let attempt = 0;
  let immediateRetries = 0;

  for (;;) {
    const step = tryAcquireStep(lockPath, norm, localHost);
    if (step.token) {
      try {
        return await fn();
      } finally {
        releaseLockByToken(lockPath, step.token);
      }
    }
    if (Date.now() >= deadlineMs) {
      throw new Error(`Timed out after ${norm.timeoutMs}ms waiting for file lock ${lockPath}`);
    }
    if (step.retryImmediately && immediateRetries < 1) {
      immediateRetries += 1;
      continue;
    }
    immediateRetries = 0;
    await sleepAsync(step.retryImmediately ? 1 : computeDelayMs(attempt++, norm, deadlineMs));
  }
}
