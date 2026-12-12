import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { archiveEvalDirAsync, recordBenchmarkEntries, type BenchmarkEntry } from "../src/archive.js";
import { withFileLock, withFileLockSync } from "../src/file-lock.js";

const cleanupDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("withFileLock / lease lock & concurrent recordBenchmarkEntries", () => {
  it("enforces mutual exclusion across concurrent async critical sections", async () => {
    const dir = makeTmp("dd-eval-lock-async-");
    const target = path.join(dir, "shared.txt");
    let active = 0;
    let maxActive = 0;

    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        withFileLock(target, { leaseMs: 5_000, timeoutMs: 10_000, retryBaseMs: 5, retryMaxMs: 20 }, async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 8));
          fs.appendFileSync(target, `${idx}\n`, "utf8");
          active -= 1;
        }),
      ),
    );

    expect(maxActive).toBe(1);
    const lines = fs.readFileSync(target, "utf8").trim().split("\n");
    expect(lines).toHaveLength(12);
    expect(fs.existsSync(`${target}.lock`)).toBe(false);
  });

  it("recovers expired leases and dead local PID locks without losing mutual exclusion", () => {
    const dir = makeTmp("dd-eval-lock-stale-");
    const target = path.join(dir, "resource.json");
    const lockPath = `${target}.lock`;

    // 1. Expired lease from a live PID
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        hostname: os.hostname(),
        token: "stale-expired-token",
        acquiredAtMs: Date.now() - 20_000,
        leaseMs: 1_000,
        expiresAtMs: Date.now() - 10_000,
      }),
      "utf8",
    );

    let executed = false;
    withFileLockSync(target, { leaseMs: 5_000, timeoutMs: 2_000, retryBaseMs: 5 }, () => {
      executed = true;
    });
    expect(executed).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);

    // 2. Unexpired lease held by a dead local PID
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999_999,
        hostname: os.hostname(),
        token: "dead-pid-token",
        acquiredAtMs: Date.now(),
        leaseMs: 60_000,
        expiresAtMs: Date.now() + 60_000,
      }),
      "utf8",
    );

    executed = false;
    withFileLockSync(target, { leaseMs: 5_000, timeoutMs: 2_000, retryBaseMs: 5 }, () => {
      executed = true;
    });
    expect(executed).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it("does not unlink another owner's lockfile on exit if our lease was superseded", () => {
    const dir = makeTmp("dd-eval-lock-token-");
    const target = path.join(dir, "token.dat");
    const lockPath = `${target}.lock`;

    withFileLockSync(target, { leaseMs: 5_000, timeoutMs: 2_000 }, () => {
      // Simulate lease takeover by another worker while our critical section was stalled
      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          pid: process.pid,
          hostname: os.hostname(),
          token: "newer-owner-token",
          acquiredAtMs: Date.now(),
          leaseMs: 30_000,
          expiresAtMs: Date.now() + 30_000,
        }),
        "utf8",
      );
    });

    expect(fs.existsSync(lockPath)).toBe(true);
    const remaining = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { token: string };
    expect(remaining.token).toBe("newer-owner-token");
  });

  it("serializes concurrent recordBenchmarkEntries calls across 8 real OS child processes with zero lost updates", async () => {
    const dir = makeTmp("dd-eval-lock-proc-");
    const bmPath = path.join(dir, "benchmarks.jsonl");
    const distArchiveUrl = pathToFileURL(path.resolve(process.cwd(), "dist", "archive.js")).href;

    const workerScript = path.join(dir, "worker.mjs");
    fs.writeFileSync(
      workerScript,
      `
import { recordBenchmarkEntries } from ${JSON.stringify(distArchiveUrl)};
const bmPath = process.argv[2];
const workerIdx = Number(process.argv[3]);
const entries = [0, 1, 2].map((cellIdx) => ({
  evalId: "eval_stress_1",
  createdAt: new Date().toISOString(),
  caseId: "stress-case",
  tier: "L2",
  complexity: 2,
  cellId: \`cell-\${workerIdx}-\${cellIdx}\`,
  label: \`cell-\${workerIdx}-\${cellIdx}\`,
  harness: "codex",
  model: "mock",
  profileName: null,
  flow: "sdlc-free",
  judge: \`judge-\${workerIdx}\`,
  combinedScore: 90,
  outcomeScore: 90,
  flowScore: 90,
  allChecksPassed: true,
  allEssentialPassed: true,
  totalWorks: 5,
  repairRounds: 0,
  hitlTurns: 0,
  durationSec: 12.3,
  tokensTotal: 1000,
  tokensInput: 900,
  tokensCached: 500,
  tokensUncached: 400,
  tokensOutput: 100,
  archivePath: null
}));
recordBenchmarkEntries(bmPath, entries);
`,
      "utf8",
    );

    const runChild = (workerIdx: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [workerScript, bmPath, String(workerIdx)], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`Worker ${workerIdx} exited ${code}: ${stderr}`));
        });
      });

    // Also run an in-process append sequentially/concurrently? No, launch all 8 child processes at once:
    await Promise.all(Array.from({ length: 8 }, (_, idx) => runChild(idx)));

    const rows = fs
      .readFileSync(bmPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as BenchmarkEntry);
    expect(rows).toHaveLength(24);
    const keys = new Set(rows.map((r) => `${r.evalId}::${r.cellId}::${r.judge}`));
    expect(keys.size).toBe(24);
    expect(fs.existsSync(`${bmPath}.lock`)).toBe(false);

    // Sanity check in-process upsert doesn't duplicate
    recordBenchmarkEntries(bmPath, [rows[0]!]);
    const rowsAfterUpsert = fs
      .readFileSync(bmPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as BenchmarkEntry);
    expect(rowsAfterUpsert).toHaveLength(24);
  }, 30_000);

  it("recovers aged corrupt locks, throws on live contention timeout, and serializes concurrent archiveEvalDirAsync", async () => {
    const dir = makeTmp("dd-eval-lock-edge-");
    const corruptTarget = path.join(dir, "corrupt.dat");
    const corruptLock = `${corruptTarget}.lock`;
    fs.writeFileSync(corruptLock, "{broken json", "utf8");
    const oldTime = new Date(Date.now() - 10_000);
    fs.utimesSync(corruptLock, oldTime, oldTime);

    let recoveredCorrupt = false;
    withFileLockSync(corruptTarget, { leaseMs: 10_000, timeoutMs: 2_000, retryBaseMs: 5 }, () => {
      recoveredCorrupt = true;
    });
    expect(recoveredCorrupt).toBe(true);
    expect(fs.existsSync(corruptLock)).toBe(false);

    // Timeout on active live lock held by our own PID with valid future expiresAtMs
    const busyTarget = path.join(dir, "busy.dat");
    const busyLock = `${busyTarget}.lock`;
    fs.writeFileSync(
      busyLock,
      JSON.stringify({
        pid: process.pid,
        hostname: os.hostname(),
        token: "active-holder",
        acquiredAtMs: Date.now(),
        leaseMs: 30_000,
        expiresAtMs: Date.now() + 30_000,
      }),
      "utf8",
    );
    expect(() =>
      withFileLockSync(busyTarget, { leaseMs: 30_000, timeoutMs: 80, retryBaseMs: 10, retryMaxMs: 25 }, () => {}),
    ).toThrow(/Timed out.*waiting for file lock/);
    fs.rmSync(busyLock, { force: true });

    // Concurrent archiveEvalDirAsync writes targeting the same .tar.zst path finish safely with no leftover .lock
    const evalDir = path.join(dir, "eval-src");
    fs.mkdirSync(evalDir, { recursive: true });
    fs.writeFileSync(path.join(evalDir, "eval-state.json"), JSON.stringify({ evalId: "eval_lock_arch" }));
    fs.writeFileSync(path.join(evalDir, "report.json"), JSON.stringify({ evalId: "eval_lock_arch" }));
    const sharedArch = path.join(dir, "shared.tar.zst");

    const archResults = await Promise.all([
      archiveEvalDirAsync(evalDir, { outPath: sharedArch }),
      archiveEvalDirAsync(evalDir, { outPath: sharedArch }),
      archiveEvalDirAsync(evalDir, { outPath: sharedArch }),
    ]);
    expect(archResults.every((r) => r.archivePath === path.resolve(sharedArch) && r.sizeBytes > 0)).toBe(true);
    expect(fs.existsSync(sharedArch)).toBe(true);
    expect(fs.existsSync(`${sharedArch}.lock`)).toBe(false);
  });
});
