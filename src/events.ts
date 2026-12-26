import fs from "node:fs";
import path from "node:path";

export type EvalEventType =
  | "run.started"
  | "cell.started"
  | "cell.completed"
  | "cell.failed"
  | "run.cells_completed"
  | "judge.cell_started"
  | "judge.cell_cached"
  | "judge.cell_completed"
  | "judge.cell_failed"
  | "judge.completed"
  | "run.completed";

export interface EvalEvent {
  timestamp: string;
  evalId: string;
  type: EvalEventType;
  cellId?: string;
  label?: string;
  judge?: string;
  checksPassed?: number;
  checksTotal?: number;
  durationSec?: number;
  combinedScore?: number;
  error?: string;
  message?: string;
}

export function eventsFilePath(evalDir: string): string {
  return path.join(path.resolve(evalDir), "events.jsonl");
}

export function appendEvalEvent(evalDir: string, event: Omit<EvalEvent, "timestamp">): EvalEvent {
  const full: EvalEvent = {
    timestamp: new Date().toISOString(),
    ...event,
  };
  const p = eventsFilePath(evalDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, `${JSON.stringify(full)}\n`, "utf8");
  return full;
}

export function readRecentEvalEvents(evalDir: string, maxLines = 10): EvalEvent[] {
  const baseDir = path.resolve(evalDir);
  const p = eventsFilePath(baseDir);
  let fd: number | null = null;
  try {
    const lstat = fs.lstatSync(p);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return [];
    const realBase = fs.realpathSync(baseDir);
    const realFile = fs.realpathSync(p);
    const realRel = path.relative(realBase, realFile);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) return [];
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(p, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0) return [];
    const maxBytes = 64 * 1024;
    const offset = Math.max(0, stat.size - maxBytes);
    const len = stat.size - offset;
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, offset);
    const rawLines = buf.toString("utf8").split(/\r?\n/);
    const lines = (offset > 0 ? rawLines.slice(1) : rawLines).map((l) => l.trim()).filter(Boolean);
    const tail = lines.slice(-maxLines);
    const parsed: EvalEvent[] = [];
    for (const line of tail) {
      try {
        parsed.push(JSON.parse(line) as EvalEvent);
      } catch {
        // ignore truncated/corrupt line
      }
    }
    return parsed;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}
