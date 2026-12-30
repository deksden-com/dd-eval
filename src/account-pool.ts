import path from "node:path";
import {
  QuotaStore,
  classifyHarnessTurnQuota,
  getAccountAdapter,
  loadAccounts,
  selectAccountFromPool,
  type AccountConfig,
  type HarnessAdapter,
  type HarnessProfile,
  type HarnessTurnRequest,
  type HarnessTurnResult,
} from "@deksden-com/dd-harness";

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
