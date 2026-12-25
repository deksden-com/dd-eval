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
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface RawEventRow {
  work_id: string | null;
  payload_json: string;
}

/**
 * Reads per-stage and per-work breakdown from `coordinator.sqlite` strictly in read-only mode
 * (never instantiates `LocalCoordinator`, which runs write migrations).
 */
export function readCellStageBreakdown(dbPath: string): {
  runId: string | null;
  stages: StageBreakdown[];
} {
  if (!fs.existsSync(dbPath)) {
    return { runId: null, stages: [] };
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const run = db
      .prepare("SELECT run_id FROM runs ORDER BY created_at DESC LIMIT 1")
      .get() as { run_id?: string } | undefined;
    if (!run?.run_id) {
      return { runId: null, stages: [] };
    }
    const runId = String(run.run_id);

    const workCols = new Set(
      (db.prepare("PRAGMA table_info(works)").all() as Array<{ name?: string }>)
        .map((c) => c.name)
        .filter((n): n is string => Boolean(n)),
    );
    const effortExpr = workCols.has("effort") ? "effort" : "NULL AS effort";
    const works = db
      .prepare(
        `SELECT work_id, seq, slug, stage_id, stage_seq, parent_work_id, status, outcome, repair_round,
                harness, model, ${effortExpr}, error, created_at, updated_at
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
    const events = tables.has("events")
      ? (db
          .prepare("SELECT work_id, payload_json FROM events WHERE run_id = ? AND type = 'work.agent_turn'")
          .all(runId) as unknown as RawEventRow[])
      : [];

    const workById = new Map(works.map((w) => [w.work_id, w]));
    const usagesByWork = new Map<string, UsageSnapshot[]>();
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
      const rawUsage = parsed?.usage;
      const list = usagesByWork.get(ev.work_id) ?? [];
      if (rawUsage && typeof rawUsage === "object" && !Array.isArray(rawUsage)) {
        const turnHarness =
          typeof parsed?.harness === "string"
            ? parsed.harness
            : (workById.get(ev.work_id)?.harness ?? null);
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
      const endMs = parseTimestampMs(w.updated_at);
      const durationMs =
        startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : 0;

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
        harness: w.harness ?? null,
        model: w.model ?? null,
        effort: w.effort ?? null,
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
      if (w.harness) bucket.harnesses.add(w.harness);
      if (w.model) bucket.models.add(w.model);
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

    return { runId, stages };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}
