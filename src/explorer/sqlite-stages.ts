import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { UsageSnapshot } from "@deksden-com/dd-harness";
import { aggregateRunUsage, normalizeTurnUsage } from "../scoring.js";
import type { StageBreakdown, WorkStageDetail } from "./types.js";

const UNMEASURED_USAGE: UsageSnapshot = {
  inputTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  cacheReadTokens: null,
  totalTokens: null,
  costUsd: null,
  completeness: "partial",
};

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function computeUncached(usage: UsageSnapshot | null): number | null {
  if (!usage || typeof usage.inputTokens !== "number") return null;
  if (typeof usage.cacheReadTokens === "number") {
    return Math.max(0, usage.inputTokens - usage.cacheReadTokens);
  }
  return usage.inputTokens;
}

function computeCacheHitPct(inputTokens: number | null, cachedTokens: number | null): number | null {
  if (typeof inputTokens !== "number" || inputTokens <= 0 || typeof cachedTokens !== "number") {
    return null;
  }
  return Math.round((cachedTokens / inputTokens) * 1000) / 10;
}

interface RawWorkRow {
  work_id: string;
  seq: number;
  slug: string;
  stage_id: string;
  stage_seq: number;
  parent_work_id: string | null;
  status: string;
  outcome: string | null;
  repair_round: number;
  harness: string | null;
  model: string | null;
  effort: string | null;
  session_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface RawSessionInfo {
  harness: string | null;
  model: string | null;
  effort: string | null;
}

interface RawEventRow {
  work_id: string | null;
  payload_json: string;
}

function nonEmptyStr(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function lastOf(list: string[] | undefined): string | null {
  if (!list || list.length === 0) return null;
  return list[list.length - 1] ?? null;
}

function lastSessionField(
  sessionIds: string[],
  sessionsById: Map<string, RawSessionInfo>,
  field: keyof RawSessionInfo,
): string | null {
  for (let i = sessionIds.length - 1; i >= 0; i -= 1) {
    const ses = sessionsById.get(sessionIds[i]!);
    if (ses?.[field]) return ses[field];
  }
  return null;
}

/**
 * Reads per-stage and per-work breakdown from `coordinator.sqlite` strictly in read-only mode
 * (never instantiates `LocalCoordinator`, which runs write migrations).
 */
export function readCellStageBreakdown(
  dbPath: string,
  opts?: { liveNowMs?: number },
): {
  runId: string | null;
  stages: StageBreakdown[];
  resolvedModels: string[];
} {
  if (!fs.existsSync(dbPath)) {
    return { runId: null, stages: [], resolvedModels: [] };
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 2000;");
    } catch {
      // ignore if pragma unavailable
    }
    const run = db
      .prepare("SELECT run_id FROM runs ORDER BY created_at DESC LIMIT 1")
      .get() as { run_id?: string } | undefined;
    if (!run?.run_id) {
      return { runId: null, stages: [], resolvedModels: [] };
    }
    const runId = String(run.run_id);

    const workCols = new Set(
      (db.prepare("PRAGMA table_info(works)").all() as Array<{ name?: string }>)
        .map((c) => c.name)
        .filter((n): n is string => Boolean(n)),
    );
    const effortExpr = workCols.has("effort") ? "effort" : "NULL AS effort";
    const sessionIdExpr = workCols.has("session_id") ? "session_id" : "NULL AS session_id";
    const works = db
      .prepare(
        `SELECT work_id, seq, slug, stage_id, stage_seq, parent_work_id, status, outcome, repair_round,
                harness, model, ${effortExpr}, ${sessionIdExpr}, error, created_at, updated_at
         FROM works
         WHERE run_id = ?
         ORDER BY stage_seq ASC, seq ASC`,
      )
      .all(runId) as unknown as RawWorkRow[];

    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name?: string }>)
        .map((r) => r.name)
        .filter((n): n is string => Boolean(n)),
    );

    const sessionsById = new Map<string, RawSessionInfo>();
    if (tables.has("sessions")) {
      const sesCols = new Set(
        (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name?: string }>)
          .map((c) => c.name)
          .filter((n): n is string => Boolean(n)),
      );
      if (sesCols.has("id")) {
        const sHarnessExpr = sesCols.has("harness") ? "harness" : "NULL AS harness";
        const sModelExpr = sesCols.has("model") ? "model" : "NULL AS model";
        const sEffortExpr = sesCols.has("effort") ? "effort" : "NULL AS effort";
        const sesRows = sesCols.has("run_id")
          ? (db
              .prepare(`SELECT id, ${sHarnessExpr}, ${sModelExpr}, ${sEffortExpr} FROM sessions WHERE run_id = ?`)
              .all(runId) as unknown as Array<{
              id: string;
              harness: string | null;
              model: string | null;
              effort: string | null;
            }>)
          : (db
              .prepare(`SELECT id, ${sHarnessExpr}, ${sModelExpr}, ${sEffortExpr} FROM sessions`)
              .all() as unknown as Array<{
              id: string;
              harness: string | null;
              model: string | null;
              effort: string | null;
            }>);
        for (const sr of sesRows) {
          const sid = nonEmptyStr(sr.id);
          if (!sid) continue;
          sessionsById.set(sid, {
            harness: nonEmptyStr(sr.harness),
            model: nonEmptyStr(sr.model),
            effort: nonEmptyStr(sr.effort),
          });
        }
      }
    }

    const events = tables.has("events")
      ? (db
          .prepare(
            "SELECT work_id, payload_json FROM events WHERE run_id = ? AND type = 'work.agent_turn' ORDER BY rowid ASC",
          )
          .all(runId) as unknown as RawEventRow[])
      : [];

    const workById = new Map(works.map((w) => [w.work_id, w]));
    const usagesByWork = new Map<string, UsageSnapshot[]>();
    const turnSessionIdsByWork = new Map<string, string[]>();
    const turnHarnessesByWork = new Map<string, string[]>();
    const turnModelsByWork = new Map<string, string[]>();
    const turnResolvedModelsByWork = new Map<string, string[]>();
    const resolvedModelByWorkSession = new Map<string, string>();
    const turnEntriesByWork = new Map<
      string,
      Array<{ sessionId: string | null; resolvedModel: string | null; fallbackModel: string | null }>
    >();
    const runResolvedModels = new Set<string>();

    for (const ev of events) {
      if (!ev.work_id) continue;
      let parsed: Record<string, unknown> | null = null;
      try {
        const obj = JSON.parse(ev.payload_json) as unknown;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }

      const turnSessionId = nonEmptyStr(parsed?.sessionId);
      if (turnSessionId) {
        const sids = turnSessionIdsByWork.get(ev.work_id) ?? [];
        sids.push(turnSessionId);
        turnSessionIdsByWork.set(ev.work_id, sids);
      }
      const turnHarnessRaw = nonEmptyStr(parsed?.harness);
      if (turnHarnessRaw) {
        const hs = turnHarnessesByWork.get(ev.work_id) ?? [];
        hs.push(turnHarnessRaw);
        turnHarnessesByWork.set(ev.work_id, hs);
      }
      const turnModelRaw = nonEmptyStr(parsed?.model);
      if (turnModelRaw) {
        const ms = turnModelsByWork.get(ev.work_id) ?? [];
        ms.push(turnModelRaw);
        turnModelsByWork.set(ev.work_id, ms);
      }
      const turnResolvedModelRaw = nonEmptyStr(parsed?.resolvedModel);
      if (turnResolvedModelRaw) {
        runResolvedModels.add(turnResolvedModelRaw);
        const rms = turnResolvedModelsByWork.get(ev.work_id) ?? [];
        rms.push(turnResolvedModelRaw);
        turnResolvedModelsByWork.set(ev.work_id, rms);
        if (turnSessionId) {
          resolvedModelByWorkSession.set(`${ev.work_id}::${turnSessionId}`, turnResolvedModelRaw);
        }
      }
      const turnSessionModel = turnSessionId ? (sessionsById.get(turnSessionId)?.model ?? null) : null;
      const entries = turnEntriesByWork.get(ev.work_id) ?? [];
      entries.push({
        sessionId: turnSessionId,
        resolvedModel: turnResolvedModelRaw,
        fallbackModel: turnSessionModel ?? turnModelRaw,
      });
      turnEntriesByWork.set(ev.work_id, entries);

      const rawUsage = parsed?.usage;
      const list = usagesByWork.get(ev.work_id) ?? [];
      if (rawUsage && typeof rawUsage === "object" && !Array.isArray(rawUsage)) {
        const workRow = workById.get(ev.work_id);
        const workSesId = nonEmptyStr(workRow?.session_id);
        const turnHarness =
          turnHarnessRaw ??
          (turnSessionId ? (sessionsById.get(turnSessionId)?.harness ?? null) : null) ??
          nonEmptyStr(workRow?.harness) ??
          (workSesId ? (sessionsById.get(workSesId)?.harness ?? null) : null) ??
          null;
        list.push(normalizeTurnUsage(rawUsage as UsageSnapshot, turnHarness));
      } else {
        list.push(UNMEASURED_USAGE);
      }
      usagesByWork.set(ev.work_id, list);
    }

    const stageMap = new Map<
      string,
      {
        stageId: string;
        stageSeqs: Set<number>;
        visitIntervals: Map<number, { minStart: number; maxEnd: number }>;
        works: WorkStageDetail[];
        usages: UsageSnapshot[];
        harnesses: Set<string>;
        models: Set<string>;
        worksDone: number;
        worksFailed: number;
        repairRounds: number;
      }
    >();

    for (const w of works) {
      const startMs = parseTimestampMs(w.created_at);
      const rawEndMs = parseTimestampMs(w.updated_at);
      const isLiveRunning =
        opts?.liveNowMs !== undefined &&
        (w.status === "running" || w.status === "waiting_children");
      const endMs =
        startMs !== null
          ? isLiveRunning
            ? Math.max(rawEndMs ?? startMs, opts.liveNowMs!)
            : rawEndMs
          : rawEndMs;
      const durationMs =
        startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : 0;

      const workSesId = nonEmptyStr(w.session_id);
      const workSession = workSesId ? sessionsById.get(workSesId) : undefined;
      const turnSids = turnSessionIdsByWork.get(w.work_id) ?? [];
      const turnHarnesses = turnHarnessesByWork.get(w.work_id) ?? [];
      const turnModels = turnModelsByWork.get(w.work_id) ?? [];
      const turnResolvedModels = turnResolvedModelsByWork.get(w.work_id) ?? [];
      const turnEntries = turnEntriesByWork.get(w.work_id) ?? [];
      const workSessionResolved = workSesId ? (resolvedModelByWorkSession.get(`${w.work_id}::${workSesId}`) ?? null) : null;
      let lastTurnSesResolved: string | null = null;
      if (!workSesId) {
        for (let i = turnSids.length - 1; i >= 0; i -= 1) {
          const rm = resolvedModelByWorkSession.get(`${w.work_id}::${turnSids[i]!}`);
          if (rm) {
            lastTurnSesResolved = rm;
            break;
          }
        }
      }

      const workHarness =
        nonEmptyStr(w.harness) ??
        workSession?.harness ??
        lastSessionField(turnSids, sessionsById, "harness") ??
        lastOf(turnHarnesses) ??
        null;
      const workModel =
        workSessionResolved ??
        lastTurnSesResolved ??
        (!workSesId ? lastOf(turnResolvedModels) : null) ??
        nonEmptyStr(w.model) ??
        workSession?.model ??
        lastSessionField(turnSids, sessionsById, "model") ??
        lastOf(turnModels) ??
        null;
      const workEffort =
        nonEmptyStr(w.effort) ??
        workSession?.effort ??
        lastSessionField(turnSids, sessionsById, "effort") ??
        null;

      const workUsages = usagesByWork.get(w.work_id) ?? [];
      const workAgg = aggregateRunUsage(workUsages);
      const detail: WorkStageDetail = {
        workId: w.work_id,
        seq: Number(w.seq ?? 0),
        slug: w.slug,
        stageId: w.stage_id,
        stageSeq: Number(w.stage_seq ?? 0),
        parentWorkId: w.parent_work_id ?? null,
        status: w.status,
        outcome: w.outcome ?? null,
        repairRound: Number(w.repair_round ?? 0),
        harness: workHarness,
        model: workModel,
        effort: workEffort,
        durationMs,
        tokensTotal: workAgg?.totalTokens ?? null,
        tokensInput: workAgg?.inputTokens ?? null,
        tokensCached: workAgg?.cacheReadTokens ?? null,
        tokensUncached: computeUncached(workAgg),
        tokensOutput: workAgg?.outputTokens ?? null,
        error: w.error ?? null,
      };

      let bucket = stageMap.get(w.stage_id);
      if (!bucket) {
        bucket = {
          stageId: w.stage_id,
          stageSeqs: new Set<number>(),
          visitIntervals: new Map(),
          works: [],
          usages: [],
          harnesses: new Set<string>(),
          models: new Set<string>(),
          worksDone: 0,
          worksFailed: 0,
          repairRounds: 0,
        };
        stageMap.set(w.stage_id, bucket);
      }

      const seqNum = Number(w.stage_seq ?? 0);
      bucket.stageSeqs.add(seqNum);
      if (startMs !== null && endMs !== null) {
        const clampedEnd = Math.max(startMs, endMs);
        const prev = bucket.visitIntervals.get(seqNum);
        if (!prev) {
          bucket.visitIntervals.set(seqNum, { minStart: startMs, maxEnd: clampedEnd });
        } else {
          prev.minStart = Math.min(prev.minStart, startMs);
          prev.maxEnd = Math.max(prev.maxEnd, clampedEnd);
        }
      }
      bucket.works.push(detail);
      if (workUsages.length > 0) {
        bucket.usages.push(...workUsages);
      }
      if (workHarness) bucket.harnesses.add(workHarness);
      if (workSesId) {
        const ses = sessionsById.get(workSesId);
        if (ses?.harness) bucket.harnesses.add(ses.harness);
      }
      for (const sid of turnSids) {
        const ses = sessionsById.get(sid);
        if (ses?.harness) bucket.harnesses.add(ses.harness);
      }
      for (const th of turnHarnesses) bucket.harnesses.add(th);
      if (turnEntries.length > 0) {
        for (const entry of turnEntries) {
          const sesResolved = entry.sessionId
            ? (resolvedModelByWorkSession.get(`${w.work_id}::${entry.sessionId}`) ?? null)
            : null;
          const m = entry.resolvedModel ?? sesResolved ?? entry.fallbackModel;
          if (m) bucket.models.add(m);
        }
      } else {
        if (workModel) bucket.models.add(workModel);
        if (workSesId) {
          const ses = sessionsById.get(workSesId);
          if (ses?.model) bucket.models.add(ses.model);
        }
      }
      if (w.status === "done") bucket.worksDone += 1;
      else if (w.status === "failed") bucket.worksFailed += 1;
      bucket.repairRounds += Number(w.repair_round ?? 0);
    }

    const stages: StageBreakdown[] = [];
    for (const b of stageMap.values()) {
      const stageSeqs = Array.from(b.stageSeqs).sort((x, y) => x - y);
      let wallDurationMs = 0;
      for (const iv of b.visitIntervals.values()) {
        wallDurationMs += Math.max(0, iv.maxEnd - iv.minStart);
      }
      const agg = aggregateRunUsage(b.usages);
      const tokensInput = agg?.inputTokens ?? null;
      const tokensCached = agg?.cacheReadTokens ?? null;
      stages.push({
        stageId: b.stageId,
        visits: stageSeqs.length,
        stageSeqs,
        durationMs: wallDurationMs,
        workCount: b.works.length,
        worksDone: b.worksDone,
        worksFailed: b.worksFailed,
        repairRounds: b.repairRounds,
        harnesses: Array.from(b.harnesses).sort(),
        models: Array.from(b.models).sort(),
        tokensTotal: agg?.totalTokens ?? null,
        tokensInput,
        tokensCached,
        tokensUncached: computeUncached(agg),
        tokensOutput: agg?.outputTokens ?? null,
        cacheHitPct: computeCacheHitPct(tokensInput, tokensCached),
        works: b.works,
      });
    }

    return { runId, stages, resolvedModels: Array.from(runResolvedModels).sort() };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}
