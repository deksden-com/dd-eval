import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DD_EVAL_VERSION = "3.0.0-alpha.1";

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#1d4ed8"/>
  <path d="M16 44L26 20L36 44H16Z" stroke="#ffffff" stroke-width="4" stroke-linejoin="round"/>
  <path d="M39 22H50M39 32H48M39 42H50" stroke="#93c5fd" stroke-width="4" stroke-linecap="round"/>
</svg>
`;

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

function writeFileAtomic(target: string, content: string, mode = 0o644): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
    fs.writeFileSync(fd, content, "utf8");
    fs.closeSync(fd);
    fd = null;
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

  const pluginManifest = {
    name: "dd-eval",
    displayName: "dd-eval Explorer",
    description: "Read-only live monitor, benchmark catalog, and stage/risk comparison UI for dd-eval.",
    version: DD_EVAL_VERSION,
    logo: "assets/logo.svg",
    suggestedPrompts: [
      "Open dd-eval Explorer to monitor active evals and browse recent benchmarks",
      "Compare the latest L3 Helium vs DeepSeek runs side-by-side in dd-eval",
    ],
  };

  const mcpConfig = {
    mcpServers: {
      console: {
        command: nodeBin,
        args: mcpArgs,
      },
    },
  };

  if (!dryRun) {
    if (force || !fs.existsSync(manifestPath)) {
      writeFileAtomic(manifestPath, `${JSON.stringify(pluginManifest, null, 2)}\n`, 0o644);
    }
    if (force || !fs.existsSync(mcpConfigPath)) {
      writeFileAtomic(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, 0o644);
    }
    if (force || !fs.existsSync(logoPath)) {
      writeFileAtomic(logoPath, LOGO_SVG, 0o644);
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
