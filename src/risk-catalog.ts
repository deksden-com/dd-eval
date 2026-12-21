import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { EvalCaseError } from "./case-loader.js";
import type {
  RiskCatalog,
  RiskCatalogDomain,
  RiskCatalogEntry,
  RiskCatalogSeverity,
} from "./types.js";

export const VALID_SEVERITIES = new Set<RiskCatalogSeverity>(["critical", "material", "strong"]);
export const SEVERITY_RANK: Record<RiskCatalogSeverity, number> = {
  strong: 1,
  material: 2,
  critical: 3,
};

/**
 * Returns the calibrated effective severity clamped monotonically downward (`<= severity`),
 * failing closed to the card's `severity` when missing, malformed, or inflated upward.
 */
export function getEffectiveFindingSeverity(finding: {
  severity: RiskCatalogSeverity;
  effectiveSeverity?: RiskCatalogSeverity;
}): RiskCatalogSeverity {
  const eff = finding.effectiveSeverity;
  if (eff && VALID_SEVERITIES.has(eff) && SEVERITY_RANK[eff] <= SEVERITY_RANK[finding.severity]) {
    return eff;
  }
  return finding.severity;
}

const VALID_STAGES = new Set(["specify", "plan", "code"]);

function asRecord(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new EvalCaseError(`${label} must be a YAML object`);
  }
  return val as Record<string, unknown>;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((x) => String(x).trim()).filter(Boolean);
}

/**
 * Parses YAML frontmatter (`--- ... ---`) at the top of a Markdown file.
 */
export function parseMarkdownFrontmatter(
  raw: string,
  fileLabel = "markdown",
): { data: Record<string, unknown>; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized);
  if (!match) {
    throw new EvalCaseError(`${fileLabel}: missing or malformed YAML frontmatter`);
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1] ?? "");
  } catch (err) {
    throw new EvalCaseError(
      `${fileLabel}: invalid YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return {
    data: asRecord(parsed, `${fileLabel} frontmatter`),
    body: (match[2] ?? "").trim(),
  };
}

function assertPathInsideDir(parentDir: string, childPath: string, label: string): void {
  const rel = path.relative(parentDir, childPath);
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new EvalCaseError(`${label} must stay inside ${parentDir}`);
  }
}

function resolveCatalogDir(caseDirOrCatalogDir: string): string {
  const resolved = path.resolve(caseDirOrCatalogDir);
  if (fs.existsSync(path.join(resolved, "index.md"))) {
    return resolved;
  }
  return path.join(resolved, "risk-catalog");
}

function computeCatalogHash(catalogVersion: string, domains: RiskCatalogDomain[], rejectedSummary: string): string {
  const normalized = {
    catalogVersion,
    rejectedSummary,
    entries: domains
      .flatMap((d) => d.entries)
      .map((e) => ({
        id: e.id,
        domain: e.domain,
        severity: e.severity,
        stages: [...e.stages].sort(),
        title: e.title,
        body: e.body,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
  return crypto.createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * Loads a Memory-Bank-structured risk catalog from `<caseDir>/risk-catalog` (or `<catalogDir>`).
 * Returns `null` when `<catalogDir>/index.md` does not exist.
 */
export function loadRiskCatalog(
  caseDirOrCatalogDir: string,
  expectedCaseId?: string,
): RiskCatalog | null {
  const catalogDir = resolveCatalogDir(caseDirOrCatalogDir);
  const indexPath = path.join(catalogDir, "index.md");
  if (!fs.existsSync(indexPath)) {
    return null;
  }

  const indexRaw = fs.readFileSync(indexPath, "utf8");
  const { data: idxData } = parseMarkdownFrontmatter(indexRaw, indexPath);
  const caseId = typeof idxData.case_id === "string" ? idxData.case_id.trim() : "";
  if (!caseId) {
    throw new EvalCaseError(`${indexPath}: missing non-empty "case_id"`);
  }
  if (expectedCaseId && caseId !== expectedCaseId) {
    throw new EvalCaseError(`${indexPath}: case_id "${caseId}" does not match expected "${expectedCaseId}"`);
  }
  const catalogVersion =
    typeof idxData.catalog_version === "string" && idxData.catalog_version.trim()
      ? idxData.catalog_version.trim()
      : "v1";

  if (!Array.isArray(idxData.domains) || idxData.domains.length === 0) {
    throw new EvalCaseError(`${indexPath}: "domains" must be a non-empty array`);
  }

  const seenDomainIds = new Set<string>();
  const seenEntryIds = new Set<string>();
  const domains: RiskCatalogDomain[] = [];

  for (let i = 0; i < idxData.domains.length; i++) {
    const rawDom = asRecord(idxData.domains[i], `${indexPath}.domains[${i}]`);
    const id = typeof rawDom.id === "string" ? rawDom.id.trim() : "";
    const dir = typeof rawDom.dir === "string" && rawDom.dir.trim() ? rawDom.dir.trim() : id;
    const title = typeof rawDom.title === "string" && rawDom.title.trim() ? rawDom.title.trim() : id;
    if (!id) {
      throw new EvalCaseError(`${indexPath}.domains[${i}]: "id" must be a non-empty string`);
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
      throw new EvalCaseError(`${indexPath}.domains[${i}]: invalid domain id "${id}" (expected /^[a-zA-Z0-9._-]+$/)`);
    }
    if (seenDomainIds.has(id)) {
      throw new EvalCaseError(`${indexPath}: duplicate domain id "${id}"`);
    }
    seenDomainIds.add(id);

    const domPath = path.resolve(catalogDir, dir);
    assertPathInsideDir(catalogDir, domPath, `${indexPath}.domains[${i}].dir`);
    if (!fs.existsSync(domPath) || !fs.statSync(domPath).isDirectory()) {
      throw new EvalCaseError(`${indexPath}: missing domain directory "${dir}" at ${domPath}`);
    }

    const mdFiles = fs
      .readdirSync(domPath, { withFileTypes: true })
      .filter(
        (d) =>
          d.isFile() &&
          d.name.endsWith(".md") &&
          !d.name.startsWith("._") &&
          d.name.toLowerCase() !== "index.md",
      )
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    const entries: RiskCatalogEntry[] = [];
    for (const fileName of mdFiles) {
      const fullPath = path.join(domPath, fileName);
      const { data, body } = parseMarkdownFrontmatter(fs.readFileSync(fullPath, "utf8"), fullPath);
      const entryId = typeof data.id === "string" ? data.id.trim() : "";
      if (!entryId) {
        throw new EvalCaseError(`${fullPath}: missing non-empty "id"`);
      }
      const normEntryId = entryId.toLowerCase();
      if (seenEntryIds.has(normEntryId)) {
        throw new EvalCaseError(`${fullPath}: duplicate risk id "${entryId}" across catalog`);
      }
      seenEntryIds.add(normEntryId);

      const entryDomain = typeof data.domain === "string" ? data.domain.trim() : "";
      if (entryDomain !== id) {
        throw new EvalCaseError(`${fullPath}: frontmatter domain "${entryDomain}" must match directory domain "${id}"`);
      }

      const rawSev = typeof data.severity === "string" ? data.severity.trim().toLowerCase() : "";
      if (!VALID_SEVERITIES.has(rawSev as RiskCatalogSeverity)) {
        throw new EvalCaseError(`${fullPath}: invalid severity "${rawSev}" (expected critical | material | strong)`);
      }

      const stages = Array.from(new Set(asStringArray(data.stages).map((s) => s.toLowerCase())));
      if (stages.length === 0 || stages.some((s) => !VALID_STAGES.has(s))) {
        throw new EvalCaseError(`${fullPath}: "stages" must be a non-empty subset of specify | plan | code`);
      }

      const titleField = typeof data.title === "string" ? data.title.trim() : "";
      if (!titleField) {
        throw new EvalCaseError(`${fullPath}: missing non-empty "title"`);
      }

      entries.push({
        id: entryId,
        domain: id,
        severity: rawSev as RiskCatalogSeverity,
        stages,
        title: titleField,
        minedFrom: asStringArray(data.mined_from ?? data.minedFrom),
        filePath: fullPath,
        body,
      });
    }

    domains.push({ id, dir, title, entries });
  }

  const rawRejectedDir = typeof idxData.rejected_dir === "string" && idxData.rejected_dir.trim()
    ? idxData.rejected_dir.trim()
    : "rejected";
  const rejectedPath = path.resolve(catalogDir, rawRejectedDir);
  assertPathInsideDir(catalogDir, rejectedPath, `${indexPath}.rejected_dir`);
  let rejectedSummary = "";
  if (fs.existsSync(rejectedPath) && fs.statSync(rejectedPath).isDirectory()) {
    const rejFiles = fs
      .readdirSync(rejectedPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md") && !d.name.startsWith("._"))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
    rejectedSummary = rejFiles
      .map((name) => fs.readFileSync(path.join(rejectedPath, name), "utf8").trim())
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  const rawInboxDir = typeof idxData.inbox_dir === "string" && idxData.inbox_dir.trim()
    ? idxData.inbox_dir.trim()
    : "inbox";
  const inboxDir = path.resolve(catalogDir, rawInboxDir);
  assertPathInsideDir(catalogDir, inboxDir, `${indexPath}.inbox_dir`);

  const catalogHash = computeCatalogHash(catalogVersion, domains, rejectedSummary);
  return {
    caseId,
    catalogDir,
    catalogVersion,
    catalogHash,
    domains,
    ...(fs.existsSync(rejectedPath) ? { rejectedDir: rejectedPath } : {}),
    rejectedSummary,
    inboxDir,
  };
}

/**
 * Same as `loadRiskCatalog`, but throws a clear error if `<caseDir>/risk-catalog/index.md` does not exist.
 */
export function validateRiskCatalog(
  caseDirOrCatalogDir: string,
  expectedCaseId?: string,
): RiskCatalog {
  const catalog = loadRiskCatalog(caseDirOrCatalogDir, expectedCaseId);
  if (!catalog) {
    throw new EvalCaseError(`Missing risk catalog index.md under ${resolveCatalogDir(caseDirOrCatalogDir)}`);
  }
  return catalog;
}
