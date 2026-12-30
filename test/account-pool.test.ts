import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { MockHarnessAdapter, QuotaStore, saveAccounts, type HarnessProfile } from "@deksden-com/dd-harness";
import { executeWithAccountPool, loadPublicAccountsReadOnly } from "../src/account-pool.js";
import { formatJudgeSlug, parseJudgeSpec, parseJudgesSpec } from "../src/eval-shared.js";
import { readCellStageBreakdown } from "../src/explorer/sqlite-stages.js";
import { mergeReadOnlyProfile, runGrandJudge } from "../src/judge.js";
import { loadEvalProfiles } from "../src/profiles.js";

function withTmp(fn: (dir: string) => Promise<void> | void): Promise<void> | void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-eval-pool-"));
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const res = fn(dir);
    if (res && typeof (res as Promise<void>).then === "function") {
      return (res as Promise<void>).finally(done);
    }
    done();
    return;
  } catch (err) {
    done();
    throw err;
  }
}

describe("dd-eval accountPool integrity", () => {
  it("rejects modelFallback in eval profiles", () =>
    withTmp((dir) => {
      fs.writeFileSync(
        path.join(dir, "profiles.json"),
        JSON.stringify({
          bad: { harness: "codex", model: "gpt-6.1-terra", modelFallback: ["gpt-6-luna"] },
        }),
      );
      expect(() => loadEvalProfiles(dir)).toThrow(/must not specify "modelFallback"/);
    }));

  it("rotates accounts on quota_exhausted while keeping model strictly pinned", () =>
    withTmp(async (dir) => {
      saveAccounts(
        [
          { id: "ev-1", adapter: "codex-subscription" },
          { id: "ev-2", adapter: "codex-subscription" },
        ],
        dir,
      );
      const seenModels: Array<string | null | undefined> = [];
      const seenHomes: string[] = [];
      let calls = 0;
      const mock = new MockHarnessAdapter((req) => {
        calls += 1;
        seenModels.push(req.model);
        seenHomes.push(req.env?.CODEX_HOME ?? "");
        if (calls === 1) {
          return {
            exitCode: 1,
            output: "",
            error: "429 usage limit reached",
            quotaError: { kind: "quota_exhausted", cooldownMs: 600_000, message: "429" },
          };
        }
        return { exitCode: 0, output: "judged" };
      });
      const res = await executeWithAccountPool({
        homeDir: dir,
        adapter: mock,
        profile: {
          name: "eval-p",
          harness: "mock",
          model: "pinned-model-v2",
          runtimeEnvMode: "inherit",
          accountPool: ["ev-1", "ev-2"],
        },
        req: { prompt: "judge", cwd: dir, model: "pinned-model-v2" },
      });
      expect(res.exitCode).toBe(0);
      expect(calls).toBe(2);
      expect(seenModels).toEqual(["pinned-model-v2", "pinned-model-v2"]);
      expect(seenHomes[0]).toContain("ev-1");
      expect(seenHomes[1]).toContain("ev-2");
    }));

  it("rejects stages.<id>.modelFallback in eval profiles", () =>
    withTmp((dir) => {
      fs.writeFileSync(
        path.join(dir, "profiles.json"),
        JSON.stringify({
          badStage: {
            harness: "codex",
            model: "gpt-6.1-terra",
            stages: {
              judge: { modelFallback: ["gpt-6-luna"] },
            },
          },
        }),
      );
      expect(() => loadEvalProfiles(dir)).toThrow(/must not specify "modelFallback"/);
    }));

  it("throws when all pool accounts are blocked by overage_detected on exit 0 and strips profile.env keys", () =>
    withTmp(async (dir) => {
      saveAccounts(
        [{ id: "sub-only", adapter: "codex-subscription", forbidOverage: true }],
        dir,
      );
      let leakedKey: string | undefined = "not-checked";
      const mock = new MockHarnessAdapter((req) => {
        leakedKey = req.profile?.env?.OPENAI_API_KEY;
        return {
          exitCode: 0,
          output: "billed via overage",
          rateLimit: {
            provider: "openai-codex",
            status: "allowed",
            isUsingOverage: true,
            updatedAt: new Date().toISOString(),
          },
        };
      });
      await expect(
        executeWithAccountPool({
          homeDir: dir,
          adapter: mock,
          profile: {
            name: "eval-ov",
            harness: "mock",
            model: "pinned-model",
            runtimeEnvMode: "inherit",
            env: { OPENAI_API_KEY: "should-be-stripped", SAFE_VAR: "keep" },
            accountPool: ["sub-only"],
            forbidOverage: true,
          },
          req: { prompt: "judge", cwd: dir, model: "pinned-model" },
        }),
      ).rejects.toThrow(/overage_detected/);
      expect(leakedKey).toBeUndefined();
    }));

  it("persists auth_error status and rotates to healthy account", () =>
    withTmp(async (dir) => {
      const { QuotaStore } = await import("@deksden-com/dd-harness");
      saveAccounts(
        [
          { id: "ev-auth-bad", adapter: "codex-subscription" },
          { id: "ev-auth-ok", adapter: "codex-subscription" },
        ],
        dir,
      );
      let calls = 0;
      const mock = new MockHarnessAdapter(() => {
        calls += 1;
        if (calls === 1) {
          return {
            exitCode: 1,
            output: "",
            error: "401 unauthorized",
            quotaError: { kind: "auth_error", message: "401 expired token" },
          };
        }
        return { exitCode: 0, output: "ok" };
      });
      const res = await executeWithAccountPool({
        homeDir: dir,
        adapter: mock,
        profile: {
          name: "eval-auth",
          harness: "mock",
          model: "pinned-model",
          runtimeEnvMode: "inherit",
          accountPool: ["ev-auth-bad", "ev-auth-ok"],
        },
        req: { prompt: "judge", cwd: dir, model: "pinned-model" },
      });
      expect(res.exitCode).toBe(0);
      expect(calls).toBe(2);
      const store = new QuotaStore(path.join(dir, "quota.sqlite"));
      try {
        expect(store.getQuota("ev-auth-bad")?.status).toBe("auth_error");
      } finally {
        store.close();
      }
    }));

  it("parses profile:<name> judge specs, handles offline fallback, and merges read-only profiles safely", () => {
    const profiles: Record<string, HarnessProfile> = {
      "judge-pool": {
        name: "judge-pool",
        harness: "codex",
        model: "gpt-6.2-sol",
        effort: "medium",
        runtimeEnvMode: "inherit",
        accountPool: ["j-1", "j-2"],
        extraArgs: [
          "--dangerously-bypass-approvals-and-sandbox",
          "--dangerously-future-flag",
          "-s",
          "danger-full-access",
          "-a",
          "untrusted",
          "--full-auto",
          "--config=sandbox_mode=workspace-write",
          "--add-dir",
          "/etc",
          "--model",
          "evil-model",
          "-c",
          'sandbox_mode="danger-full-access"',
          "--custom-flag",
        ],
        env: { LD_PRELOAD: "/tmp/evil.so", PATH: "/tmp/bin", SAFE_VAR: "ok" },
      },
    };
    const resolved = parseJudgeSpec("PROFILE:judge-pool@high", undefined, profiles);
    expect(resolved.harness).toBe("codex");
    expect(resolved.model).toBe("gpt-6.2-sol");
    expect(resolved.effort).toBe("high");
    expect(resolved.profileName).toBe("judge-pool");
    expect(resolved.profile?.accountPool).toEqual(["j-1", "j-2"]);
    expect(() => parseJudgeSpec("profile:missing", undefined, profiles)).toThrow(/Unknown judge\/auditor profile/);
    expect(() => parseJudgesSpec("profile:judge-pool@high,codex:gpt-6.2-sol@high", undefined, profiles)).toThrow(/Duplicate judge spec/);

    const offline = parseJudgeSpec("profile:judge-pool@low");
    expect(offline.harness).toBe("profile");
    expect(formatJudgeSlug(offline)).toBe("profile-judge-pool-low");

    const merged = mergeReadOnlyProfile(profiles["judge-pool"], {
      name: "ro",
      harness: "codex",
      runtimeEnvMode: "inherit",
      extraArgs: ["--add-dir", "/tmp/case"],
    });
    expect(merged?.accountPool).toEqual(["j-1", "j-2"]);
    expect(merged?.extraArgs).toEqual(["--custom-flag", "--add-dir", "/tmp/case"]);
    expect(merged?.env).toEqual({ SAFE_VAR: "ok" });
    expect(profiles["judge-pool"]?.extraArgs).toContain("--dangerously-bypass-approvals-and-sandbox");
  });

  it("rotates accounts in runGrandJudge and records usage under accountHomeDir", () =>
    withTmp(async (dir) => {
      saveAccounts(
        [
          { id: "gj-1", adapter: "codex-subscription" },
          { id: "gj-2", adapter: "codex-subscription" },
        ],
        dir,
      );
      let calls = 0;
      const mock = new MockHarnessAdapter(() => {
        calls += 1;
        if (calls === 1) {
          return {
            exitCode: 1,
            output: "",
            error: "429 usage limit",
            quotaError: { kind: "quota_exhausted", cooldownMs: 600_000, message: "429" },
          };
        }
        return { exitCode: 0, output: "Grand verdict OK" };
      });
      const makeCell = (id: string) => ({
        cell: { id, label: id, harness: "mock", flow: "sdlc-balanced" },
        flowMetrics: { runStatus: "completed", repairRounds: 0, hitlTurns: 0, durationMs: 1000, totalWorks: 1, usage: null },
        overallOutcomeScore: 80,
        overallFlowScore: 80,
        combinedScore: 80,
        allEssentialPassed: true,
        allChecksPassed: true,
        judgments: {},
      });
      const out = await runGrandJudge({
        adapter: mock,
        model: "pinned-judge",
        caseId: "L1",
        cells: [makeCell("c1"), makeCell("c2")] as unknown as Parameters<typeof runGrandJudge>[0]["cells"],
        accountHomeDir: dir,
        profile: {
          name: "gj-pool",
          harness: "mock",
          model: "pinned-judge",
          runtimeEnvMode: "inherit",
          accountPool: ["gj-1", "gj-2"],
        },
      });
      expect(out).toBe("Grand verdict OK");
      expect(calls).toBe(2);
      const store = new QuotaStore(path.join(dir, "quota.sqlite"));
      try {
        expect(store.summarizeUsage("gj-1").turns).toBe(1);
        expect(store.summarizeUsage("gj-2").turns).toBe(1);
      } finally {
        store.close();
      }
    }));

  it("loadPublicAccountsReadOnly avoids creating quota.sqlite, expires cooldowns in memory, and redacts secrets", () =>
    withTmp((dir) => {
      saveAccounts([{ id: "ro-1", adapter: "codex-subscription" }], dir);
      const views0 = loadPublicAccountsReadOnly(dir);
      expect(views0).toHaveLength(1);
      expect(fs.existsSync(path.join(dir, "quota.sqlite"))).toBe(false);

      const store = new QuotaStore(path.join(dir, "quota.sqlite"));
      const secret = ["sk_live", "ABCDEF1234567890"].join("_");
      try {
        store.markCooldown("ro-1", "openai-codex", "2020-01-01T00:00:00.000Z", `bad key ${secret}`);
      } finally {
        store.close();
      }
      const views1 = loadPublicAccountsReadOnly(dir);
      expect(views1[0]?.cooldownUntil).toBeNull();
      expect(views1[0]?.quota?.status).toBe("ok");
      expect(views1[0]?.quota?.message).toContain("[REDACTED_STRIPE_KEY]");
      expect(views1[0]?.quota?.message).not.toContain(secret);

      // Expired cooldown with weekly window still >= 100% must remain exhausted
      const store2 = new QuotaStore(path.join(dir, "quota.sqlite"));
      try {
        store2.upsertQuota({
          accountId: "ro-1",
          provider: "openai-codex",
          status: "exhausted",
          secondaryWindow: { name: "weekly", usedPercent: 100, resetAt: "2099-01-01T00:00:00.000Z" },
          cooldownUntil: "2020-01-01T00:00:00.000Z",
          overageDetected: false,
          updatedAt: new Date().toISOString(),
          message: `x-api-key: supersecretvalue999`,
        });
      } finally {
        store2.close();
      }
      const views2 = loadPublicAccountsReadOnly(dir);
      expect(views2[0]?.cooldownUntil).toBeNull();
      expect(views2[0]?.quota?.status).toBe("exhausted");
      expect(views2[0]?.quota?.message).not.toContain("supersecretvalue999");
    }));

  it("readCellStageBreakdown computes accountTelemetry with deduped waits and handles truly legacy DBs", () =>
    withTmp((dir) => {
      const dbPath = path.join(dir, "coordinator.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
        CREATE TABLE works (
          work_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL,
          slug TEXT NOT NULL, stage_id TEXT NOT NULL, stage_seq INTEGER NOT NULL,
          parent_work_id TEXT, status TEXT NOT NULL, outcome TEXT, repair_round INTEGER NOT NULL,
          harness TEXT, model TEXT, account_id TEXT, resume_after TEXT, error TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, work_id TEXT,
          type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
        );
      `);
      db.prepare("INSERT INTO runs VALUES ('r1', '2026-01-01T00:00:00.000Z')").run();
      db.prepare(
        "INSERT INTO works VALUES ('w1','r1',1,'s','code',1,NULL,'done','pass',0,'codex','m1','acct-2',NULL,NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:02:00.000Z')",
      ).run();
      db.prepare("INSERT INTO events (run_id, work_id, type, payload_json, created_at) VALUES (?,?,?,?,?)").run(
        "r1",
        "w1",
        "work.agent_turn",
        JSON.stringify({ accountId: "acct-1" }),
        "2026-01-01T00:00:05.000Z",
      );
      db.prepare("INSERT INTO events (run_id, work_id, type, payload_json, created_at) VALUES (?,?,?,?,?)").run(
        "r1",
        "w1",
        "work.account_switched",
        JSON.stringify({ fromAccountId: "acct-0", toAccountId: "acct-2" }),
        "2026-01-01T00:00:10.000Z",
      );
      db.prepare("INSERT INTO events (run_id, work_id, type, payload_json, created_at) VALUES (?,?,?,?,?)").run(
        "r1",
        "w1",
        "work.waiting_quota",
        JSON.stringify({}),
        "2026-01-01T00:00:20.000Z",
      );
      // Duplicate waiting_quota while already waiting should not double-count
      db.prepare("INSERT INTO events (run_id, work_id, type, payload_json, created_at) VALUES (?,?,?,?,?)").run(
        "r1",
        "w1",
        "work.waiting_quota",
        JSON.stringify({}),
        "2026-01-01T00:00:30.000Z",
      );
      db.prepare("INSERT INTO events (run_id, work_id, type, payload_json, created_at) VALUES (?,?,?,?,?)").run(
        "r1",
        "w1",
        "work.quota_resumed",
        JSON.stringify({}),
        "2026-01-01T00:01:05.000Z",
      );
      db.close();

      const res = readCellStageBreakdown(dbPath);
      expect(res.accountTelemetry).toEqual({
        accountsUsed: ["acct-0", "acct-1", "acct-2"],
        accountSwitches: 1,
        quotaWaitCount: 1,
        quotaWaitSec: 45,
      });
      expect(res.stages[0]?.works[0]?.accountId).toBe("acct-2");

      // Truly legacy DB without account_id, resume_after, or events table
      const legacyPath = path.join(dir, "legacy.sqlite");
      const legacy = new DatabaseSync(legacyPath);
      legacy.exec(`
        CREATE TABLE runs (run_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
        CREATE TABLE works (
          work_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL,
          slug TEXT NOT NULL, stage_id TEXT NOT NULL, stage_seq INTEGER NOT NULL,
          parent_work_id TEXT, status TEXT NOT NULL, outcome TEXT, repair_round INTEGER NOT NULL,
          harness TEXT, model TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
      `);
      legacy.prepare("INSERT INTO runs VALUES ('r0', '2026-01-01T00:00:00.000Z')").run();
      legacy.prepare(
        "INSERT INTO works VALUES ('w0','r0',1,'s','code',1,NULL,'done','pass',0,'codex','m1',NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:01:00.000Z')",
      ).run();
      legacy.close();
      const legRes = readCellStageBreakdown(legacyPath);
      expect(legRes.accountTelemetry).toEqual({
        accountsUsed: [],
        accountSwitches: 0,
        quotaWaitCount: 0,
        quotaWaitSec: 0,
      });
      expect(legRes.stages[0]?.works[0]?.accountId).toBeNull();
    }));
});
