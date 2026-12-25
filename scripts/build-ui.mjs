import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const MAX_HTML_BYTES = 2 * 1024 * 1024;

const targets = [
  {
    name: "browser-ui",
    templatePath: path.join(repoRoot, "src", "ui", "template.html"),
    entryPath: path.join(repoRoot, "src", "ui", "app.ts"),
    outFile: path.join(repoRoot, "dist", "ui", "dd-eval-browser.html"),
    placeholder: "<!--__DD_EVAL_BROWSER_SCRIPT__-->",
  },
  {
    name: "mcp-app-ui",
    templatePath: path.join(repoRoot, "src", "mcp", "ui", "template.html"),
    entryPath: path.join(repoRoot, "src", "mcp", "ui", "app.ts"),
    outFile: path.join(repoRoot, "dist", "mcp", "ui", "dd-eval-app.html"),
    placeholder: "<!--__DD_EVAL_APP_SCRIPT__-->",
  },
];

for (const t of targets) {
  const template = fs.readFileSync(t.templatePath, "utf8");
  if (!template.includes(t.placeholder)) {
    throw new Error(`Missing script placeholder "${t.placeholder}" in ${t.templatePath}`);
  }

  const built = await esbuild.build({
    entryPoints: [t.entryPath],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    minify: true,
    legalComments: "none",
    write: false,
  });

  const jsFile = built.outputFiles[0];
  if (!jsFile) {
    throw new Error(`esbuild produced no output file for ${t.name}`);
  }

  // Neutralize closing script tags (case-insensitive) inside the inlined JS bundle
  const safeJs = jsFile.text.replace(/<\/script/gi, "<\\/script");
  if (safeJs.includes("<!--")) {
    throw new Error(`Inlined JS bundle for ${t.name} contains raw HTML comment opener '<!--'`);
  }

  const finalHtml = template.replace(t.placeholder, () => `<script>${safeJs}</script>`);
  const byteLength = Buffer.byteLength(finalHtml, "utf8");
  if (byteLength >= MAX_HTML_BYTES) {
    throw new Error(`Built HTML for ${t.name} exceeds 2 MiB limit (${byteLength} bytes)`);
  }

  fs.mkdirSync(path.dirname(t.outFile), { recursive: true });
  fs.writeFileSync(t.outFile, finalHtml, "utf8");
  console.error(`[build-ui] Wrote ${t.outFile} (${(byteLength / 1024).toFixed(1)} KiB)`);
}
