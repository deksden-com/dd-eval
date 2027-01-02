import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readApp, readInstallRecord, renderAntigravity } from "@deksden/dd-mcp-apps";

function resolveStableNodeBinary(): string {
  for (const candidate of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const majorRaw = execFileSync(candidate, ["-p", "process.versions.node.split('.')[0]"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (Number(majorRaw) >= 22) return candidate;
      }
    } catch {
      // try next
    }
  }
  return process.execPath;
}

function defaultPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

function resolveCliEntryPath(): string {
  return path.join(defaultPackageRoot(), "dist", "cli.js");
}

function checkParents(home: string, target: string): void {
  let current = home;
  for (const part of path.relative(home, path.dirname(target)).split(path.sep)) {
    current = path.join(current, part);
    try {
      if (!fs.lstatSync(current).isDirectory()) throw new Error(`Unsafe setup parent: ${current}`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
  }
}

function writeFileAtomic(home: string, target: string, content: string, mode = 0o644): void {
  checkParents(home, target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  checkParents(home, target);
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
    fs.writeFileSync(fd, content, "utf8");
    fs.closeSync(fd);
    fd = null;
    checkParents(home, target);
    fs.renameSync(tmp, target);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      checkParents(home, target);
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

export interface DdEvalSetupOptions {
  resultsDir?: string;
  casesDir?: string;
  userHome?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface DdEvalSetupResult {
  ok: true;
  dryRun: boolean;
  pluginDir: string;
  manifestPath: string;
  mcpConfigPath: string;
  logoPath: string;
  resultsDir: string;
  casesDir: string;
  antigravityPluginLink: string;
  mcpClientSnippets: {
    claudeDesktopJson: { mcpServers: { "dd-eval": { command: string; args: string[] } } };
    codexToml: string;
  };
}

/**
 * Installs a separate, toggleable Antigravity plugin (`~/.gemini/config/plugins/dd-eval`)
 * pointing to `dd-eval mcp-server`. Never modifies `~/.gemini/config/config.json` and stores zero secrets.
 */
export function runDdEvalSetup(opts?: DdEvalSetupOptions): DdEvalSetupResult {
  const pkgRoot = defaultPackageRoot();
  const userHome = path.resolve(opts?.userHome ?? os.homedir());
  const dryRun = opts?.dryRun === true;
  const force = opts?.force === true;
  const resultsDir = path.resolve(opts?.resultsDir ?? path.join(pkgRoot, "results"));
  const casesDir = path.resolve(opts?.casesDir ?? path.join(pkgRoot, "cases"));

  const pluginDir = path.join(userHome, ".gemini", "config", "plugins", "dd-eval");
  const manifestPath = path.join(pluginDir, "plugin.json");
  const mcpConfigPath = path.join(pluginDir, "mcp_config.json");
  const logoPath = path.join(pluginDir, "assets", "logo.svg");

  const nodeBin = resolveStableNodeBinary();
  const cliEntry = resolveCliEntryPath();
  const mcpArgs = [cliEntry, "mcp-server", "--results-dir", resultsDir, "--cases-dir", casesDir];

  const app = readApp(pkgRoot, "dd-eval");
  const rendered = renderAntigravity({
    host: "antigravity", root: pkgRoot, app,
    dataArgs: ["--results-dir", resultsDir, "--cases-dir", casesDir], extras: [],
  }, { nodeBin });
  const logo = fs.readFileSync(path.join(pkgRoot, app.icon!), "utf8");

  if (!dryRun) {
    const files = [[manifestPath, rendered.manifest], [mcpConfigPath, rendered.mcpConfig], [logoPath, logo]] as const;
    for (const [target] of files) checkParents(userHome, target);
    const writes = files.filter(([target]) => force || !fs.existsSync(target));
    if (writes.length && fs.existsSync(userHome) && readInstallRecord("antigravity", "dd-eval", userHome)) {
      throw new Error("Managed dd-eval package: use dd-flow plugins install dd-eval --host antigravity to change it");
    }
    for (const [target, content] of writes) {
      if (force || !fs.existsSync(target)) writeFileAtomic(userHome, target, content);
    }
  }

  const codexArgs = mcpArgs.map((a) => JSON.stringify(a)).join(", ");
  return {
    ok: true,
    dryRun,
    pluginDir,
    manifestPath,
    mcpConfigPath,
    logoPath,
    resultsDir,
    casesDir,
    antigravityPluginLink: "customization://dd-eval",
    mcpClientSnippets: {
      claudeDesktopJson: {
        mcpServers: {
          "dd-eval": {
            command: nodeBin,
            args: mcpArgs,
          },
        },
      },
      codexToml: `[mcp_servers.dd-eval]\ncommand = ${JSON.stringify(nodeBin)}\nargs = [${codexArgs}]\n`,
    },
  };
}
