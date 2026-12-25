import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ExplorerError } from "./types.js";

const DEFAULT_MAX_UNPACKED = 20;
const READY_MARKER = ".ready";
const ACCESS_MARKER = ".last-access";

export const ALLOWED_ARTIFACT_EXTS = new Set([
  ".md",
  ".json",
  ".yaml",
  ".yml",
  ".txt",
  ".patch",
  ".diff",
  ".log",
]);

const inflightExtractions = new Map<string, Promise<string>>();

export function defaultUiCacheDir(): string {
  const env = process.env.DD_EVAL_UI_CACHE_DIR?.trim();
  return env ? path.resolve(env) : path.join(os.homedir(), ".dd-eval", "ui-cache");
}

function touchAccessMarker(dir: string): void {
  const marker = path.join(dir, ACCESS_MARKER);
  const now = new Date();
  try {
    fs.writeFileSync(marker, now.toISOString(), "utf8");
    fs.utimesSync(marker, now, now);
  } catch {
    // non-fatal LRU touch
  }
}

function readAccessTime(dir: string): number {
  for (const name of [ACCESS_MARKER, READY_MARKER]) {
    try {
      return fs.statSync(path.join(dir, name)).mtimeMs;
    } catch {
      // try next
    }
  }
  try {
    return fs.statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

function pruneUnpackedCache(unpackedRoot: string, maxEntries: number, protectedKeys: Set<string>): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(unpackedRoot, { withFileTypes: true });
  } catch {
    return;
  }
  const candidates = entries
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !protectedKeys.has(d.name))
    .map((d) => ({
      name: d.name,
      fullPath: path.join(unpackedRoot, d.name),
      atime: readAccessTime(path.join(unpackedRoot, d.name)),
    }))
    .sort((a, b) => a.atime - b.atime);

  const excess = candidates.length - Math.max(1, maxEntries);
  for (let i = 0; i < excess; i++) {
    const target = candidates[i]!;
    try {
      fs.rmSync(target.fullPath, { recursive: true, force: true });
    } catch {
      // ignore concurrent cleanup
    }
  }
}

function assertSafeTarEntries(tarOrArchivePath: string, isGzip: boolean): void {
  const verboseArgs = isGzip ? ["-tvzf", tarOrArchivePath] : ["-tvf", tarOrArchivePath];
  const verboseListing = execFileSync("tar", verboseArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  }).toString("utf8");
  for (const rawLine of verboseListing.split(/\r?\n/)) {
    if (!rawLine) continue;
    const typeChar = rawLine[0];
    if (typeChar !== "-" && typeChar !== "d") {
      throw new ExplorerError(`Refusing archive with non-file/non-dir entry (type=${typeChar}): ${rawLine.slice(0, 120)}`, 403);
    }
  }

  const nameArgs = isGzip ? ["-tzf", tarOrArchivePath] : ["-tf", tarOrArchivePath];
  const nameListing = execFileSync("tar", nameArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  }).toString("utf8");
  for (const line of nameListing.split(/\r?\n/)) {
    if (!line) continue;
    if (path.isAbsolute(line) || line.startsWith("/") || line.includes("\0") || line.includes("\\")) {
      throw new ExplorerError(`Refusing archive with absolute/invalid entry path: ${line}`, 403);
    }
    const parts = line.split("/");
    if (parts.some((p) => p === "..")) {
      throw new ExplorerError(`Refusing archive with path traversal entry: ${line}`, 403);
    }
  }
}

export function extractIntoDir(archivePath: string, targetDir: string): void {
  const isZst = /\.(tar\.zst|tzst)$/i.test(archivePath);
  const safeExtractFlags = ["--no-same-owner", "--no-same-permissions"];
  if (isZst) {
    const tmpTarDir = fs.mkdtempSync(path.join(path.dirname(targetDir), ".untar-"));
    const tmpTar = path.join(tmpTarDir, "archive.tar");
    try {
      execFileSync("zstd", ["-d", "-q", "-f", archivePath, "-o", tmpTar], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      assertSafeTarEntries(tmpTar, false);
      execFileSync("tar", [...safeExtractFlags, "-xf", tmpTar, "-C", targetDir], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } finally {
      fs.rmSync(tmpTarDir, { recursive: true, force: true });
    }
  } else {
    assertSafeTarEntries(archivePath, true);
    execFileSync("tar", [...safeExtractFlags, "-xzf", archivePath, "-C", targetDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
}

/**
 * Lazily extracts an archive into `<cacheDir>/unpacked/<sha256-16>` using same-FS atomic rename,
 * deduplicating concurrent unpacks and pruning LRU entries beyond `maxEntries`.
 */
export async function ensureUnpackedArchive(
  archivePathInput: string,
  cacheDir = defaultUiCacheDir(),
  maxEntries = DEFAULT_MAX_UNPACKED,
): Promise<string> {
  const archivePath = path.resolve(archivePathInput);
  if (!fs.existsSync(archivePath)) {
    throw new ExplorerError(`Archive not found: ${archivePath}`, 404);
  }
  const realArchive = fs.realpathSync(archivePath);
  const stat = fs.statSync(realArchive);
  if (!stat.isFile()) {
    throw new ExplorerError(`Archive path is not a file: ${archivePath}`, 400);
  }

  const key = crypto
    .createHash("sha256")
    .update(`${realArchive}:${stat.mtimeMs}:${stat.size}`)
    .digest("hex")
    .slice(0, 16);

  const unpackedRoot = path.join(path.resolve(cacheDir), "unpacked");
  const finalDir = path.join(unpackedRoot, key);
  if (fs.existsSync(path.join(finalDir, READY_MARKER))) {
    touchAccessMarker(finalDir);
    return finalDir;
  }

  const flightKey = `${unpackedRoot}::${key}`;
  const existing = inflightExtractions.get(flightKey);
  if (existing) {
    return existing;
  }

  const work = (async () => {
    fs.mkdirSync(unpackedRoot, { recursive: true });
    if (fs.existsSync(path.join(finalDir, READY_MARKER))) {
      touchAccessMarker(finalDir);
      return finalDir;
    }

    const tmpDir = path.join(
      unpackedRoot,
      `.tmp-${key}-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
    );
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      extractIntoDir(realArchive, tmpDir);
      fs.writeFileSync(path.join(tmpDir, READY_MARKER), new Date().toISOString(), "utf8");
      touchAccessMarker(tmpDir);
      try {
        fs.renameSync(tmpDir, finalDir);
      } catch (err) {
        if (fs.existsSync(path.join(finalDir, READY_MARKER))) {
          touchAccessMarker(finalDir);
          return finalDir;
        }
        // Fallback when an incomplete directory exists from an interrupted run
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOTEMPTY" || code === "EEXIST") {
          fs.rmSync(finalDir, { recursive: true, force: true });
          fs.renameSync(tmpDir, finalDir);
        } else {
          throw err;
        }
      }
      const activeKeys = new Set<string>([key]);
      for (const k of inflightExtractions.keys()) {
        if (k.startsWith(`${unpackedRoot}::`)) {
          activeKeys.add(k.slice(unpackedRoot.length + 2));
        }
      }
      pruneUnpackedCache(unpackedRoot, maxEntries, activeKeys);
      return finalDir;
    } finally {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  })();

  inflightExtractions.set(flightKey, work);
  try {
    return await work;
  } finally {
    inflightExtractions.delete(flightKey);
  }
}

export function normalizeSafeRelativePath(relPath: string): string {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw new ExplorerError("Artifact path must be non-empty", 400);
  }
  if (relPath.includes("\0") || relPath.includes("\\")) {
    throw new ExplorerError("Invalid characters in artifact path", 403);
  }
  if (path.isAbsolute(relPath) || relPath.startsWith("/")) {
    throw new ExplorerError("Artifact path must be relative", 403);
  }
  const normalized = path.posix.normalize(relPath).replace(/^\.\//, "");
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new ExplorerError("Artifact path escapes allowed root", 403);
  }
  if (normalized.split("/").some((seg) => seg === ".." || !seg)) {
    throw new ExplorerError("Artifact path contains disallowed segment", 403);
  }
  return normalized;
}

/**
 * Strictly reads a UTF-8 text artifact contained inside `rootDir` with symlink-escape protection
 * (`realpathSync` containment + `O_NOFOLLOW`), extension whitelist, binary rejection, and byte cap.
 */
export function readContainedTextFile(
  rootDir: string,
  relPathInput: string,
  maxBytes = 256 * 1024,
): { relPath: string; sizeBytes: number; truncated: boolean; content: string } {
  const relPath = normalizeSafeRelativePath(relPathInput);
  const ext = path.posix.extname(relPath).toLowerCase();
  if (!ALLOWED_ARTIFACT_EXTS.has(ext)) {
    throw new ExplorerError(`Artifact extension "${ext || "(none)"}" is not permitted`, 403);
  }
  if (!fs.existsSync(rootDir)) {
    throw new ExplorerError(`Root directory not found`, 404);
  }

  const realRoot = fs.realpathSync(rootDir);
  const candidate = path.resolve(realRoot, relPath);
  const relCandidate = path.relative(realRoot, candidate);
  if (!relCandidate || relCandidate.startsWith("..") || path.isAbsolute(relCandidate)) {
    throw new ExplorerError("Artifact path escapes root directory", 403);
  }

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(candidate);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new ExplorerError(`Artifact not found: ${relPath}`, 404);
    }
    throw err;
  }
  if (lstat.isSymbolicLink()) {
    throw new ExplorerError("Refusing to read symlink artifact", 403);
  }

  const realTarget = fs.realpathSync(candidate);
  const relReal = path.relative(realRoot, realTarget);
  if (!relReal || relReal.startsWith("..") || path.isAbsolute(relReal)) {
    throw new ExplorerError("Artifact symlink escapes root directory", 403);
  }

  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(candidate, openFlags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      throw new ExplorerError("Refusing to follow symlink artifact", 403);
    }
    if (code === "ENOENT") {
      throw new ExplorerError(`Artifact not found: ${relPath}`, 404);
    }
    throw err;
  }

  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      throw new ExplorerError("Artifact path is not a regular file", 403);
    }
    const readLen = Math.min(fstat.size, maxBytes + 1);
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = fs.readSync(fd, buf, totalRead, readLen - totalRead, totalRead);
      if (n === 0) break;
      totalRead += n;
    }
    const slice = buf.subarray(0, totalRead);
    if (slice.includes(0)) {
      throw new ExplorerError("Artifact appears to be binary", 403);
    }
    const truncated = fstat.size > maxBytes;
    const contentBuf = truncated ? slice.subarray(0, maxBytes) : slice;
    return {
      relPath,
      sizeBytes: fstat.size,
      truncated,
      content: contentBuf.toString("utf8"),
    };
  } finally {
    fs.closeSync(fd);
  }
}
