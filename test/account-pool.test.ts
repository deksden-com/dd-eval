import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MockHarnessAdapter, saveAccounts } from "@deksden-com/dd-harness";
import { executeWithAccountPool } from "../src/account-pool.js";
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
});
