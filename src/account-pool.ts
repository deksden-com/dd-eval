import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  QuotaStore,
  classifyHarnessTurnQuota,
  getAccountAdapter,
  loadAccounts,
  selectAccountFromPool,
  toAccountPublicView,
  type AccountConfig,
  type AccountPublicView,
  type HarnessAdapter,
  type HarnessProfile,
  type HarnessTurnRequest,
  type HarnessTurnResult,
  type QuotaSnapshot,
  type QuotaWindow,
  type UsageSummary,
} from "@deksden-com/dd-harness";

const REDACT_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED_AWS_KEY]"],
  [/\b(?:ghp_|gh[ousr]_|github_pat_)[A-Za-z0-9_]{12,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\b(?:sk_live_|rk_live_|whsec_)[A-Za-z0-9]{12,}\b/g, "[REDACTED_STRIPE_KEY]"],
  [/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[bp]-[0-9A-Za-z-]{10,}|glpat-[0-9A-Za-z_-]{16,}|npm_[0-9A-Za-z]{16,}|hf_[0-9A-Za-z]{16,})\b/g, "[REDACTED_API_KEY]"],
  [/\bddspawn\.[A-Za-z0-9._-]{12,}\b/g, "[REDACTED_SPAWN_TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]"],
  [/\bBearer\s+[A-Za-z0-9._\-+=/]{16,}\b/gi, "Bearer [REDACTED_TOKEN]"],
  [/\bBasic\s+[A-Za-z0-9+/=]{12,}\b/gi, "Basic [REDACTED_TOKEN]"],
  [/\b(Cookie)\s*:\s*[^\r\n]{6,}/gi, "$1: [REDACTED]"],
  [/("(?:[A-Za-z0-9_-]*(?:api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|client[-_]?secret|secret|passw(?:or)?d|private[-_]?key|token)[A-Za-z0-9_-]*)"\s*:\s*")[^"]{4,}(")/gi, "$1[REDACTED]$2"],
  [/\b([A-Za-z0-9_-]*(?:API[-_]?KEY|ACCESS[-_]?TOKEN|REFRESH[-_]?TOKEN|AUTH[-_]?TOKEN|CLIENT[-_]?SECRET|SECRET|PASSW(?:OR)?D|PRIVATE[-_]?KEY|TOKEN)[A-Za-z0-9_-]*)\s*([=:])\s*["']?[^\s"',}]{6,}["']?/gi, "$1$2[REDACTED]"],
];

function redactQuotaText(text: string): string {
  let out = text;
  for (const [re, replacement] of REDACT_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out.length > 240 ? `${out.slice(0, 240)}…` : out;
}

function parseRawWindowsJson(raw: unknown): {
  primary?: QuotaWindow | null;
  secondary?: QuotaWindow | null;
  monthly?: QuotaWindow | null;
  additional?: QuotaWindow[];
  message?: string;
} {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as {
        primary?: QuotaWindow | null;
        secondary?: QuotaWindow | null;
        monthly?: QuotaWindow | null;
        additional?: QuotaWindow[];
        message?: string;
      };
    }
    return {};
  } catch {
    return {};
  }
}

export function resolveDefaultDdFlowHome(homeDir?: string): string {
  const raw = homeDir?.trim() || process.env.DD_FLOW_HOME?.trim() || path.join(os.homedir(), ".dd-flow");
  return path.resolve(raw);
}

/**
 * Strictly read-only public account & quota loader shared by dd-eval Live UIs.
 * Opens quota.sqlite with `{ readOnly: true }`, NEVER creates quota.sqlite or WAL sidecars,
 * NEVER runs migrations or clearExpiredCooldowns(), and redacts secrets.
 */
export function loadPublicAccountsReadOnly(homeDir?: string): AccountPublicView[] {
  const resolved = resolveDefaultDdFlowHome(homeDir);
  try {
    const accounts = loadAccounts(resolved);
    if (accounts.length === 0) return [];
    const quotaPath = path.join(resolved, "quota.sqlite");
    if (!fs.existsSync(quotaPath)) {
      return accounts.map((acc) => toAccountPublicView(acc, null, null));
    }
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(quotaPath, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 2000;");
      } catch {
        // ignore if pragma unavailable
      }
      const tables = new Set(
        (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name?: string }>)
          .map((r) => r.name)
          .filter((n): n is string => Boolean(n)),
      );
      const hasQuotas = tables.has("account_quotas");
      const hasLedger = tables.has("usage_ledger");
      const nowMs = Date.now();
      return accounts.map((acc) => {
        let quota: QuotaSnapshot | null = null;
        if (hasQuotas) {
          const row = db!
            .prepare(
              `SELECT account_id, provider, status,
                      primary_used_pct, primary_reset_at,
                      secondary_used_pct, secondary_reset_at,
                      monthly_used_pct, monthly_reset_at,
                      cooldown_until, overage_detected, raw_windows_json, updated_at
               FROM account_quotas WHERE account_id = ?`,
            )
            .get(acc.id) as Record<string, unknown> | undefined;
          if (row) {
            const extra = parseRawWindowsJson(row.raw_windows_json);
            const primaryWindow =
              extra.primary ??
              (typeof row.primary_used_pct === "number"
                ? {
                    name: "primary",
                    windowSeconds: 5 * 3600,
                    usedPercent: row.primary_used_pct,
                    resetAt: typeof row.primary_reset_at === "string" ? row.primary_reset_at : null,
                    source: "passive" as const,
                  }
                : null);
            const secondaryWindow =
              extra.secondary ??
              (typeof row.secondary_used_pct === "number"
                ? {
                    name: "weekly",
                    windowSeconds: 7 * 86400,
                    usedPercent: row.secondary_used_pct,
                    resetAt: typeof row.secondary_reset_at === "string" ? row.secondary_reset_at : null,
                    source: "passive" as const,
                  }
                : null);
            const monthlyWindow =
              extra.monthly ??
              (typeof row.monthly_used_pct === "number"
                ? {
                    name: "monthly",
                    windowSeconds: 30 * 86400,
                    usedPercent: row.monthly_used_pct,
                    resetAt: typeof row.monthly_reset_at === "string" ? row.monthly_reset_at : null,
                    source: "passive" as const,
                  }
                : null);
            const additionalWindows = Array.isArray(extra.additional) ? extra.additional : undefined;
            const cooldownUntil = typeof row.cooldown_until === "string" ? row.cooldown_until : null;
            const overageDetected = row.overage_detected === 1 || row.overage_detected === true;
            const rawStatus = (typeof row.status === "string" ? row.status : "unknown") as QuotaSnapshot["status"];
            const cdMs = cooldownUntil ? Date.parse(cooldownUntil) : NaN;
            const expired = Boolean(cooldownUntil) && Number.isFinite(cdMs) && cdMs <= nowMs;
            const activeWins = [primaryWindow, secondaryWindow, monthlyWindow, ...(additionalWindows ?? [])].filter(
              (w): w is QuotaWindow => {
                if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) return false;
                if (!w.resetAt) return true;
                const rMs = Date.parse(w.resetAt);
                return !Number.isFinite(rMs) || rMs > nowMs;
              },
            );
            const hasExhaustedWindow = activeWins.some((w) => w.usedPercent >= 100);
            const effectiveStatus =
              expired && rawStatus === "exhausted" && !overageDetected && !hasExhaustedWindow ? "ok" : rawStatus;
            const rawMsg = typeof extra.message === "string" ? extra.message : undefined;
            quota = {
              accountId: String(row.account_id),
              provider: String(row.provider ?? acc.adapter),
              status: effectiveStatus,
              primaryWindow,
              secondaryWindow,
              monthlyWindow,
              ...(additionalWindows ? { additionalWindows } : {}),
              cooldownUntil: expired ? null : cooldownUntil,
              overageDetected,
              updatedAt: typeof row.updated_at === "string" ? row.updated_at : new Date(nowMs).toISOString(),
              ...(rawMsg ? { message: redactQuotaText(rawMsg) } : {}),
            };
          }
        }
        let usage: UsageSummary | null = null;
        if (hasLedger) {
          const uRow = db!
            .prepare(
              `SELECT COUNT(*) AS turns,
                      COALESCE(SUM(input_tokens), 0) AS input_tokens,
                      COALESCE(SUM(output_tokens), 0) AS output_tokens,
                      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
                      COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
                      COALESCE(SUM(cost_usd), 0) AS cost_usd
               FROM usage_ledger WHERE account_id = ?`,
            )
            .get(acc.id) as Record<string, unknown> | undefined;
          if (uRow) {
            usage = {
              accountId: acc.id,
              turns: Number(uRow.turns ?? 0),
              inputTokens: Number(uRow.input_tokens ?? 0),
              outputTokens: Number(uRow.output_tokens ?? 0),
              reasoningTokens: Number(uRow.reasoning_tokens ?? 0),
              cacheReadTokens: Number(uRow.cache_read_tokens ?? 0),
              costUsd: Number(uRow.cost_usd ?? 0),
            };
          }
        }
        return toAccountPublicView(acc, quota, usage);
      });
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close errors
      }
    }
  } catch {
    return [];
  }
}

export interface EvalAccountPoolCallOptions {
  homeDir: string;
  adapter: HarnessAdapter;
  profile?: HarnessProfile;
  req: HarnessTurnRequest;
  runId?: string | null;
  workId?: string | null;
}

/**
 * Executes a single pinned-model harness turn with optional `account` / `accountPool` rotation.
 * Strictly NEVER switches or falls back to a different model.
 */
export async function executeWithAccountPool(opts: EvalAccountPoolCallOptions): Promise<HarnessTurnResult> {
  const { homeDir, adapter, profile, req } = opts;
  const candidateIds = profile?.accountPool?.length
    ? profile.accountPool
    : profile?.account
      ? [profile.account]
      : [];

  if (candidateIds.length === 0 || !profile) {
    return adapter.start(req);
  }

  const excluded = new Set<string>();
  let lastResult: HarnessTurnResult | null = null;
  let lastBlocked: { accountId: string; kind: string; message?: string } | null = null;
  const pinnedModel = req.model ?? profile.model ?? null;

  for (let attempt = 0; attempt <= candidateIds.length; attempt++) {
    const accounts = loadAccounts(homeDir);
    const store = new QuotaStore(path.join(homeDir, "quota.sqlite"));
    let selected: AccountConfig;
    try {
      store.clearExpiredCooldowns();
      const sel = selectAccountFromPool(store, {
        candidateIds,
        accounts,
        strategy: profile.poolStrategy,
        softThresholdPct: profile.softThresholdPct,
        forbidOverage: profile.forbidOverage,
        excludeIds: excluded,
      });
      if (sel.exhausted) {
        if (lastBlocked) {
          throw new Error(
            `Eval accountPool exhausted after ${lastBlocked.kind} on "${lastBlocked.accountId}" for profile "${profile.name}": ${lastBlocked.message ?? JSON.stringify(sel.reasons)}`,
          );
        }
        if (lastResult && lastResult.exitCode !== 0) return lastResult;
        throw new Error(
          `Eval accountPool exhausted for profile "${profile.name}": ${JSON.stringify(sel.reasons)}`,
        );
      }
      selected = sel.selected;
    } finally {
      store.close();
    }

    const acctAdapter = getAccountAdapter(selected.adapter);
    const stripKeys = acctAdapter.stripEnvKeys?.(selected) ?? [];
    const extraArgs = [...(profile.extraArgs ?? []), ...(acctAdapter.buildExtraArgs?.(selected) ?? [])];
    const clonedProfileEnv = profile.env ? { ...profile.env } : undefined;
    if (clonedProfileEnv) {
      for (const k of stripKeys) delete clonedProfileEnv[k];
    }
    const turnProfile: HarnessProfile = {
      ...profile,
      ...(clonedProfileEnv ? { env: clonedProfileEnv } : {}),
      ...(pinnedModel ? { model: pinnedModel } : {}),
      stripEnvPrefixes: [...(profile.stripEnvPrefixes ?? []), ...stripKeys],
      ...(extraArgs.length > 0 ? { extraArgs } : {}),
    };
    const turnEnv: Record<string, string> = {
      ...(req.env ?? {}),
      ...acctAdapter.buildEnv(selected, process.env, homeDir),
    };
    for (const k of stripKeys) delete turnEnv[k];

    const res = await adapter.start({
      ...req,
      model: pinnedModel,
      profile: turnProfile,
      env: turnEnv,
    });
    lastResult = res;

    const quotaErr = classifyHarnessTurnQuota(selected.adapter, res);
    const forbidOverage =
      profile.forbidOverage === true ||
      selected.forbidOverage === true ||
      (profile.forbidOverage !== false && selected.forbidOverage !== false);
    const provider = res.rateLimit?.provider ?? selected.adapter;
    const isOverageBlocked =
      (quotaErr.kind === "overage_detected" || res.rateLimit?.isUsingOverage === true) && forbidOverage;

    const postStore = new QuotaStore(path.join(homeDir, "quota.sqlite"));
    try {
      postStore.recordUsage({
        accountId: selected.id,
        provider,
        harness: adapter.name,
        model: res.resolvedModel ?? pinnedModel,
        runId: opts.runId ?? null,
        workId: opts.workId ?? null,
        inputTokens: res.usage?.inputTokens ?? null,
        outputTokens: res.usage?.outputTokens ?? null,
        reasoningTokens: res.usage?.reasoningTokens ?? null,
        cacheReadTokens: res.usage?.cacheReadTokens ?? null,
        costUsd: res.usage?.costUsd ?? null,
        outcome:
          quotaErr.kind !== "none"
            ? quotaErr.kind
            : isOverageBlocked
              ? "overage_detected"
              : res.exitCode === 0
                ? "ok"
                : `exit_${res.exitCode}`,
      });
      if (res.rateLimit) {
        const rl = res.rateLimit;
        const prev = postStore.getQuota(selected.id);
        const overage = Boolean(prev?.overageDetected || rl.isUsingOverage);
        const nowMs = Date.now();
        const activeCd =
          prev?.cooldownUntil && Number.isFinite(Date.parse(prev.cooldownUntil)) && Date.parse(prev.cooldownUntil) > nowMs
            ? prev.cooldownUntil
            : null;
        postStore.upsertQuota({
          accountId: selected.id,
          provider,
          status: overage ? "overage_blocked" : activeCd ? "exhausted" : rl.status === "rejected" ? "exhausted" : "ok",
          primaryWindow: rl.primary ?? prev?.primaryWindow ?? null,
          secondaryWindow: rl.secondary ?? prev?.secondaryWindow ?? null,
          monthlyWindow: rl.monthly ?? prev?.monthlyWindow ?? null,
          additionalWindows: prev?.additionalWindows,
          cooldownUntil: activeCd,
          overageDetected: overage,
          updatedAt: rl.updatedAt,
        });
      }
      if (isOverageBlocked) {
        postStore.markOverage(selected.id, provider, true, quotaErr.message ?? "overage detected");
      } else if (quotaErr.kind === "quota_exhausted") {
        const untilIso =
          quotaErr.resetAt ?? new Date(Date.now() + (quotaErr.cooldownMs ?? 15 * 60_000)).toISOString();
        postStore.markCooldown(selected.id, provider, untilIso, quotaErr.message);
      } else if (quotaErr.kind === "auth_error") {
        const prev = postStore.getQuota(selected.id);
        postStore.upsertQuota({
          accountId: selected.id,
          provider,
          status: "auth_error",
          primaryWindow: prev?.primaryWindow ?? null,
          secondaryWindow: prev?.secondaryWindow ?? null,
          monthlyWindow: prev?.monthlyWindow ?? null,
          additionalWindows: prev?.additionalWindows,
          cooldownUntil: prev?.cooldownUntil ?? null,
          overageDetected: prev?.overageDetected ?? false,
          updatedAt: new Date().toISOString(),
          message: quotaErr.message,
        });
      }
    } finally {
      postStore.close();
    }

    const shouldRotate =
      isOverageBlocked ||
      (res.exitCode !== 0 && (quotaErr.kind === "quota_exhausted" || quotaErr.kind === "auth_error"));

    if (!shouldRotate) {
      return res;
    }
    lastBlocked = {
      accountId: selected.id,
      kind: isOverageBlocked ? "overage_detected" : quotaErr.kind,
      message: quotaErr.message ?? res.error,
    };
    excluded.add(selected.id);
  }

  if (lastBlocked) {
    throw new Error(
      `Eval accountPool exhausted after ${lastBlocked.kind} on "${lastBlocked.accountId}" for profile "${profile.name}": ${lastBlocked.message ?? "all accounts blocked"}`,
    );
  }
  if (lastResult && lastResult.exitCode !== 0) return lastResult;
  throw new Error(`Eval accountPool exhausted for profile "${profile.name}"`);
}
