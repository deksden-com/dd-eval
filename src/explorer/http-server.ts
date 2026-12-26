import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEvalExplorerService, type EvalExplorerService } from "./service.js";
import { ExplorerError, type ExplorerServiceOptions } from "./types.js";

const DEFAULT_UI_PORT = 4173;
const UI_HOST = "127.0.0.1";

const BROWSER_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function resolveBrowserHtmlPath(): string {
  const envOverride = process.env.DD_EVAL_BROWSER_HTML?.trim();
  if (envOverride) return path.resolve(envOverride);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const builtRelative = path.resolve(__dirname, "..", "ui", "dd-eval-browser.html");
  if (fs.existsSync(builtRelative)) return builtRelative;
  const distFallback = path.resolve(__dirname, "..", "..", "dist", "ui", "dd-eval-browser.html");
  if (fs.existsSync(distFallback)) return distFallback;
  return builtRelative;
}

export function loadBrowserHtml(): string {
  const htmlPath = resolveBrowserHtmlPath();
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Browser UI bundle not found at ${htmlPath}. Run \`pnpm run build\`.`);
  }
  return fs.readFileSync(htmlPath, "utf8");
}

export interface EvalUiServerOptions extends ExplorerServiceOptions {
  explorer?: EvalExplorerService;
  port?: number;
  allowPortFallback?: boolean;
  open?: boolean;
}

export interface EvalUiServerHandle {
  url: string;
  host: string;
  port: number;
  explorer: EvalExplorerService;
  close(): Promise<void>;
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown, isHead = false): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Content-Security-Policy": BROWSER_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(isHead ? undefined : payload);
}

function sendHtml(res: http.ServerResponse, html: string, isHead = false): void {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Content-Security-Policy": BROWSER_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(isHead ? undefined : html);
}

function listenOnce(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        reject(new Error("HTTP server did not bind an address"));
        return;
      }
      resolve(addr.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, UI_HOST);
  });
}

export function openLocalUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" || (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost")) {
    return;
  }
  try {
    if (process.platform === "darwin") {
      const child = spawn("open", [parsed.toString()], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } else if (process.platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", parsed.toString()], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } else {
      const child = spawn("xdg-open", [parsed.toString()], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    }
  } catch {
    // non-fatal if browser launcher is unavailable
  }
}

export async function startEvalUiServer(opts?: EvalUiServerOptions): Promise<EvalUiServerHandle> {
  const explorer = opts?.explorer ?? createEvalExplorerService(opts);
  const explicitPort = opts?.port !== undefined;
  const requestedPort = opts?.port ?? DEFAULT_UI_PORT;
  const allowFallback = opts?.allowPortFallback ?? !explicitPort;

  const server = http.createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const isHead = method === "HEAD";
      if (method !== "GET" && method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        sendJson(res, 405, { error: "Method not allowed" }, isHead);
        return;
      }

      // Guard against DNS rebinding attacks
      const rawHost = (req.headers.host ?? "").toLowerCase();
      const addr = server.address() as AddressInfo | null;
      const boundPortStr = addr ? String(addr.port) : "";
      const allowedHosts = new Set([
        `127.0.0.1:${boundPortStr}`,
        `localhost:${boundPortStr}`,
        `[::1]:${boundPortStr}`,
        "127.0.0.1",
        "localhost",
      ]);
      if (rawHost && !allowedHosts.has(rawHost)) {
        sendJson(res, 403, { error: "Forbidden Host header" }, isHead);
        return;
      }

      const rawUrl = req.url ?? "/";
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl, `http://${UI_HOST}`);
      } catch {
        sendJson(res, 400, { error: "Malformed URL" }, isHead);
        return;
      }
      const pathname = parsedUrl.pathname;

      try {
        if (pathname === "/" || pathname === "/index.html") {
          const html = loadBrowserHtml();
          sendHtml(res, html, isHead);
          return;
        }
        if (pathname === "/favicon.ico") {
          res.writeHead(204, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          res.end();
          return;
        }
        if (pathname === "/api/catalog") {
          const rescan = parsedUrl.searchParams.get("rescan") === "1";
          const riskId = parsedUrl.searchParams.get("riskId") ?? undefined;
          const riskStatus = parsedUrl.searchParams.get("riskStatus") ?? undefined;
          const failedCriterionId = parsedUrl.searchParams.get("failedCriterionId") ?? undefined;
          sendJson(res, 200, explorer.getCatalog({ rescan, riskId, riskStatus, failedCriterionId }), isHead);
          return;
        }
        if (pathname === "/api/analytics") {
          const tier = parsedUrl.searchParams.get("tier") ?? undefined;
          const caseId = parsedUrl.searchParams.get("caseId") ?? undefined;
          const judgingScheme = parsedUrl.searchParams.get("judgingScheme") ?? undefined;
          sendJson(res, 200, explorer.getAnalytics({ tier, caseId, judgingScheme }), isHead);
          return;
        }
        if (pathname === "/api/live") {
          sendJson(res, 200, explorer.getLiveSnapshot(), isHead);
          return;
        }
        if (pathname === "/api/live-detail") {
          const evalParam = parsedUrl.searchParams.get("eval")?.trim() ?? "";
          const cellParam = parsedUrl.searchParams.get("cell")?.trim() || undefined;
          if (!evalParam) {
            sendJson(res, 400, { error: "Query parameter `eval` is required" }, isHead);
            return;
          }
          sendJson(res, 200, explorer.getLiveEvalDetail(evalParam, cellParam), isHead);
          return;
        }
        if (pathname === "/api/live-artifact") {
          const evalParam = parsedUrl.searchParams.get("eval")?.trim() ?? "";
          const cellParam = parsedUrl.searchParams.get("cell")?.trim() || undefined;
          const relPath = parsedUrl.searchParams.get("path") ?? "";
          if (!evalParam || !relPath) {
            sendJson(res, 400, { error: "Query parameters `eval` and `path` are required" }, isHead);
            return;
          }
          sendJson(res, 200, explorer.readLiveArtifact(evalParam, relPath, cellParam), isHead);
          return;
        }
        if (pathname === "/api/compare") {
          const repeatedIds = parsedUrl.searchParams.getAll("id").map((s) => s.trim()).filter(Boolean);
          const ids =
            repeatedIds.length > 0
              ? repeatedIds
              : (parsedUrl.searchParams.get("ids") ?? "")
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
          const data = await explorer.compareCells(ids);
          sendJson(res, 200, data, isHead);
          return;
        }
        if (pathname === "/api/artifact") {
          const id = parsedUrl.searchParams.get("id")?.trim() ?? "";
          const relPath = parsedUrl.searchParams.get("path") ?? "";
          if (!id || !relPath) {
            sendJson(res, 400, { error: "Query parameters `id` and `path` are required" }, isHead);
            return;
          }
          const data = await explorer.readCellArtifact(id, relPath);
          sendJson(res, 200, data, isHead);
          return;
        }
        sendJson(res, 404, { error: `Not found: ${pathname}` }, isHead);
      } catch (err) {
        if (err instanceof ExplorerError) {
          sendJson(res, err.statusCode, { error: err.message }, isHead);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: message }, isHead);
      }
    })();
  });

  let boundPort: number;
  try {
    boundPort = await listenOnce(server, requestedPort);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE" && allowFallback && requestedPort !== 0) {
      boundPort = await listenOnce(server, 0);
    } else {
      throw err;
    }
  }

  const url = `http://${UI_HOST}:${boundPort}`;
  if (opts?.open) {
    openLocalUrl(url);
  }

  let closed = false;
  return {
    url,
    host: UI_HOST,
    port: boundPort,
    explorer,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
