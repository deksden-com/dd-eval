import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type {
  AssessmentSpec,
  CheckDef,
  CriterionDef,
  EvalCase,
  GoldenItem,
  HitlAnswerRule,
  HitlSpec,
  MatrixCellSpec,
  RiskItem,
  StageAssessmentSpec,
  WorkerContextGolden,
} from "./types.js";

export class EvalCaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvalCaseError";
  }
}

function asRecord(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new EvalCaseError(`${label} must be a YAML/JSON object`);
  }
  return val as Record<string, unknown>;
}

function asStrArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((x) => String(x).trim()).filter(Boolean);
}

function parseCriteria(raw: unknown, label: string): CriterionDef[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new EvalCaseError(`${label} must be a non-empty array of criteria`);
  }
  const seen = new Set<string>();
  const out: CriterionDef[] = [];
  for (let i = 0; i < raw.length; i++) {
    const obj = asRecord(raw[i], `${label}[${i}]`);
    if (typeof obj.id !== "string" || !obj.id.trim()) {
      throw new EvalCaseError(`${label}[${i}].id must be a non-empty string`);
    }
    const id = obj.id.trim();
    if (seen.has(id)) throw new EvalCaseError(`Duplicate criterion id "${id}" in ${label}`);
    seen.add(id);
    if (typeof obj.weight !== "number" || !Number.isFinite(obj.weight) || obj.weight <= 0) {
      throw new EvalCaseError(`${label}[${i}].weight must be a positive number`);
    }
    out.push({
      id,
      weight: obj.weight,
      essential: obj.essential === true,
      description: typeof obj.description === "string" ? obj.description : undefined,
    });
  }
  return out;
}

function parseGoldenItems(raw: unknown, label: string): GoldenItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new EvalCaseError(`${label} must be an array`);
  return raw.map((x, idx) => {
    const obj = asRecord(x, `${label}[${idx}]`);
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const statement = typeof obj.statement === "string" ? obj.statement.trim() : "";
    if (!id || !statement) {
      throw new EvalCaseError(`${label}[${idx}] requires non-empty string fields "id" and "statement"`);
    }
    return { id, statement };
  });
}

function parseRiskItems(raw: unknown, label: string): RiskItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new EvalCaseError(`${label} must be an array`);
  return raw.map((x, idx) => {
    const obj = asRecord(x, `${label}[${idx}]`);
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const statement = typeof obj.statement === "string" ? obj.statement.trim() : "";
    if (!id || !statement) {
      throw new EvalCaseError(`${label}[${idx}] requires non-empty string fields "id" and "statement"`);
    }
    const sev = String(obj.severity ?? "material").toLowerCase();
    const severity: RiskItem["severity"] =
      sev === "critical" ? "critical" : sev === "minor" ? "minor" : "material";
    return { id, severity, statement };
  });
}

function parseWorkerContexts(raw: unknown, label: string): WorkerContextGolden[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new EvalCaseError(`${label} must be an array`);
  return raw.map((x, idx) => {
    const obj = asRecord(x, `${label}[${idx}]`);
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const responsibility = typeof obj.responsibility === "string" ? obj.responsibility.trim() : "";
    if (!id || !responsibility) {
      throw new EvalCaseError(`${label}[${idx}] requires non-empty string fields "id" and "responsibility"`);
    }
    return {
      id,
      responsibility,
      essentialSources: asStrArray(obj.essential_sources ?? obj.essentialSources),
      essentialSemantics: asStrArray(obj.essential_semantics ?? obj.essentialSemantics),
      expectedOwnership: asStrArray(obj.expected_ownership ?? obj.expectedOwnership),
      requiredProof: asStrArray(obj.required_proof ?? obj.requiredProof),
      avoid: asStrArray(obj.avoid),
    };
  });
}

export function loadAssessmentFile(filePath: string, expectedCaseId?: string): AssessmentSpec {
  if (!fs.existsSync(filePath)) {
    throw new EvalCaseError(`Missing assessment file: ${filePath}`);
  }
  const raw = parseYaml(fs.readFileSync(filePath, "utf8")) as unknown;
  const doc = asRecord(raw, path.basename(filePath));
  const rawCaseId = typeof doc.case_id === "string"
    ? doc.case_id.trim()
    : typeof doc.caseId === "string"
      ? doc.caseId.trim()
      : "";
  const caseId = rawCaseId || expectedCaseId || "";
  if (!caseId) throw new EvalCaseError(`${filePath}: missing case_id`);
  if (expectedCaseId && rawCaseId && rawCaseId !== expectedCaseId) {
    throw new EvalCaseError(`${filePath}: case_id "${rawCaseId}" does not match expected case "${expectedCaseId}"`);
  }

  const rawScopes = asRecord(doc.scopes, `${filePath}.scopes`);
  const scopes: Record<string, StageAssessmentSpec> = {};
  for (const [stage, val] of Object.entries(rawScopes)) {
    const sObj = asRecord(val, `scopes.${stage}`);
    const goldenObj = sObj.golden ? asRecord(sObj.golden, `scopes.${stage}.golden`) : {};
    scopes[stage] = {
      stage,
      note: typeof sObj.note === "string" ? sObj.note : undefined,
      outcome: parseCriteria(sObj.outcome, `scopes.${stage}.outcome`),
      flow: parseCriteria(sObj.flow, `scopes.${stage}.flow`),
      golden: {
        requiredOutcomes: parseGoldenItems(
          goldenObj.required_outcomes ?? goldenObj.requiredOutcomes,
          `scopes.${stage}.golden.required_outcomes`,
        ),
        acceptedStrongDecisions: parseGoldenItems(
          goldenObj.accepted_strong_decisions ?? goldenObj.acceptedStrongDecisions,
          `scopes.${stage}.golden.accepted_strong_decisions`,
        ),
        acceptedAlternatives: parseGoldenItems(
          goldenObj.accepted_alternatives ?? goldenObj.acceptedAlternatives,
          `scopes.${stage}.golden.accepted_alternatives`,
        ),
        knownRisks: parseRiskItems(
          goldenObj.known_risks ?? goldenObj.knownRisks,
          `scopes.${stage}.golden.known_risks`,
        ),
        workerContexts: parseWorkerContexts(
          goldenObj.worker_contexts ?? goldenObj.workerContexts,
          `scopes.${stage}.golden.worker_contexts`,
        ),
      },
    };
  }
  if (Object.keys(scopes).length === 0) {
    throw new EvalCaseError(`${filePath}: scopes must define at least one stage`);
  }
  const rawAssessmentVersion = doc.assessment_version ?? doc.assessmentVersion;
  const assessmentVersion =
    typeof rawAssessmentVersion === "string" ||
    (typeof rawAssessmentVersion === "number" && Number.isFinite(rawAssessmentVersion))
      ? String(rawAssessmentVersion).trim()
      : "";
  return {
    caseId,
    ...(assessmentVersion ? { assessmentVersion } : {}),
    scopes,
  };
}

export function loadHitlFile(filePath: string): HitlSpec {
  if (!fs.existsSync(filePath)) {
    return { rules: [] };
  }
  const raw = parseYaml(fs.readFileSync(filePath, "utf8")) as unknown;
  const doc = asRecord(raw, path.basename(filePath));
  const rules: HitlAnswerRule[] = [];
  if (Array.isArray(doc.answers ?? doc.rules)) {
    const arr = (doc.answers ?? doc.rules) as unknown[];
    for (let i = 0; i < arr.length; i++) {
      const obj = asRecord(arr[i], `hitl.answers[${i}]`);
      if (typeof obj.stage !== "string" || !obj.stage.trim()) {
        throw new EvalCaseError(`hitl.answers[${i}].stage must be a non-empty string`);
      }
      if (typeof obj.answer !== "string") {
        throw new EvalCaseError(`hitl.answers[${i}].answer must be a string`);
      }
      const match = typeof obj.match === "string" && obj.match.trim() ? obj.match.trim() : undefined;
      if (match) {
        try {
          new RegExp(match, "i");
        } catch (err) {
          throw new EvalCaseError(
            `hitl.answers[${i}].match is not a valid RegExp ("${match}"): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      rules.push({
        stage: obj.stage.trim(),
        match,
        answer: obj.answer,
        approve: obj.approve === true,
      });
    }
  }
  return {
    rules,
    defaultAnswer: typeof doc.default_answer === "string"
      ? doc.default_answer
      : typeof doc.defaultAnswer === "string"
        ? doc.defaultAnswer
        : undefined,
  };
}

function matchesPattern(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, "i").test(text);
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}

export const REPEAT_HITL_DELEGATION_ANSWER =
  "Решение полностью делегировано вам: подтверждаем ваш рекомендуемый практичный вариант (вариант 1, если вы предложили нумерованный выбор) в рамках ограничений среды и базовых требований безопасности. Явно зафиксируйте выбранный компромисс и его границы в артефактах этапа и немедленно продолжите выполнение этапа без повторных запросов к человеку.";

/**
 * Deterministically resolves a canonical HITL answer for a paused Work:
 * 1. Exact stage + match filter
 * 2. Wildcard "*" + match filter
 * 3. Exact stage catch-all (no match)
 * 4. Wildcard "*" catch-all
 * 5. defaultAnswer (`canonical: false`)
 */
export function resolveHitlAnswer(
  hitl: HitlSpec,
  stageId: string,
  question: string | null,
): { answer: string; approve: boolean; matched: boolean; canonical: boolean } {
  const q = question ?? "";
  for (const r of hitl.rules) {
    if (r.stage === stageId && r.match && matchesPattern(r.match, q)) {
      return { answer: r.answer, approve: r.approve === true, matched: true, canonical: true };
    }
  }
  for (const r of hitl.rules) {
    if (r.stage === "*" && r.match && matchesPattern(r.match, q)) {
      return { answer: r.answer, approve: r.approve === true, matched: true, canonical: true };
    }
  }
  for (const r of hitl.rules) {
    if (r.stage === stageId && !r.match) {
      return { answer: r.answer, approve: r.approve === true, matched: true, canonical: true };
    }
  }
  for (const r of hitl.rules) {
    if (r.stage === "*" && !r.match) {
      return { answer: r.answer, approve: r.approve === true, matched: true, canonical: true };
    }
  }
  if (hitl.defaultAnswer !== undefined) {
    return { answer: hitl.defaultAnswer, approve: false, matched: true, canonical: false };
  }
  return {
    answer:
      "Proceed using your recommended practical, repo-grounded option; explicitly document any chosen boundary or trade-off in the stage artifacts and continue without further clarification.",
    approve: false,
    matched: false,
    canonical: false,
  };
}

function isRepoUrl(raw: string): boolean {
  return /^(https?:\/\/|ssh:\/\/|file:\/\/|git@)/.test(raw);
}

export function loadEvalCase(caseDirInput: string): EvalCase {
  const caseDir = path.resolve(caseDirInput);
  const caseYamlPath = path.join(caseDir, "case.yaml");
  const taskMdPath = path.join(caseDir, "task.md");
  const assessmentPath = path.join(caseDir, "assessment.yaml");
  const hitlPath = path.join(caseDir, "hitl-answers.yaml");

  if (!fs.existsSync(caseYamlPath)) throw new EvalCaseError(`Missing case.yaml in ${caseDir}`);
  if (!fs.existsSync(taskMdPath)) throw new EvalCaseError(`Missing task.md in ${caseDir}`);

  const doc = asRecord(parseYaml(fs.readFileSync(caseYamlPath, "utf8")) as unknown, "case.yaml");
  const id = typeof doc.id === "string" && /^[a-zA-Z0-9_-]+$/.test(doc.id) ? doc.id : "";
  if (!id) throw new EvalCaseError("case.yaml: 'id' must match /^[a-zA-Z0-9_-]+$/");

  if (typeof doc.repo !== "string" || !doc.repo.trim()) {
    throw new EvalCaseError("case.yaml: 'repo' is required");
  }
  const rawBaseRef = doc.base_ref ?? doc.baseRef;
  if (typeof rawBaseRef !== "string" || !rawBaseRef.trim()) {
    throw new EvalCaseError("case.yaml: 'base_ref' (or 'baseRef') must be a non-empty string");
  }
  const baseRef = rawBaseRef.trim();
  const flow = typeof doc.flow === "string" && doc.flow.trim() ? doc.flow.trim() : "";
  if (!flow) throw new EvalCaseError("case.yaml: 'flow' is required");

  const rawRepo = doc.repo.trim();
  const repo = isRepoUrl(rawRepo) ? rawRepo : path.resolve(caseDir, rawRepo);

  const checks: CheckDef[] = [];
  if (doc.checks !== undefined && doc.checks !== null) {
    if (!Array.isArray(doc.checks)) throw new EvalCaseError("case.yaml: 'checks' must be an array");
    for (let i = 0; i < doc.checks.length; i++) {
      const c = asRecord(doc.checks[i], `case.yaml.checks[${i}]`);
      if (typeof c.name !== "string" || !c.name.trim() || typeof c.command !== "string" || !c.command.trim()) {
        throw new EvalCaseError(`case.yaml.checks[${i}] requires non-empty name and command`);
      }
      const rawTimeout = c.timeout_ms ?? c.timeoutMs;
      let timeoutMs: number | undefined;
      if (rawTimeout !== undefined) {
        if (typeof rawTimeout !== "number" || !Number.isFinite(rawTimeout) || rawTimeout <= 0) {
          throw new EvalCaseError(`case.yaml.checks[${i}].timeout_ms must be a positive finite number`);
        }
        timeoutMs = rawTimeout;
      }
      checks.push({ name: c.name.trim(), command: c.command.trim(), timeoutMs });
    }
  }

  let initialState: Record<string, unknown> = {};
  if (doc.state !== undefined && doc.state !== null) {
    initialState = asRecord(doc.state, "case.yaml.state");
  }

  const taskPrompt = fs.readFileSync(taskMdPath, "utf8").trim();
  if (!taskPrompt) throw new EvalCaseError(`task.md is empty in ${caseDir}`);

  const VALID_TIERS = new Set(["L1", "L2", "L3", "L4", "L5"]);
  let tier: EvalCase["tier"];
  if (doc.tier !== undefined && doc.tier !== null) {
    const rawTier = String(doc.tier).trim();
    if (!VALID_TIERS.has(rawTier)) {
      throw new EvalCaseError(`case.yaml: 'tier' must be one of L1, L2, L3, L4, L5 (got "${rawTier}")`);
    }
    tier = rawTier as EvalCase["tier"];
  }
  let complexity: number | undefined;
  if (doc.complexity !== undefined && doc.complexity !== null) {
    if (typeof doc.complexity !== "number" || !Number.isInteger(doc.complexity) || doc.complexity < 1 || doc.complexity > 5) {
      throw new EvalCaseError(`case.yaml: 'complexity' must be an integer 1..5`);
    }
    complexity = doc.complexity;
  }
  const rawEst = doc.estimated_minutes ?? doc.estimatedMinutes;
  let estimatedMinutes: number | undefined;
  if (rawEst !== undefined && rawEst !== null) {
    if (typeof rawEst !== "number" || !Number.isFinite(rawEst) || rawEst <= 0) {
      throw new EvalCaseError(`case.yaml: 'estimated_minutes' must be a positive number`);
    }
    estimatedMinutes = rawEst;
  }

  return {
    id,
    caseDir,
    repo,
    baseRef,
    flow,
    stopAfterStage:
      typeof doc.stop_after_stage === "string"
        ? doc.stop_after_stage.trim() || undefined
        : typeof doc.stopAfterStage === "string"
          ? doc.stopAfterStage.trim() || undefined
          : undefined,
    title: typeof doc.title === "string" ? doc.title.trim() || undefined : undefined,
    tier,
    complexity,
    tags: asStrArray(doc.tags),
    targetAspects: asStrArray(doc.target_aspects ?? doc.targetAspects),
    estimatedMinutes,
    notes: typeof doc.notes === "string" ? doc.notes.trim() || undefined : undefined,
    setupCommands: asStrArray(doc.setup_commands ?? doc.setupCommands),
    checks,
    initialState,
    taskPrompt,
    hitl: loadHitlFile(hitlPath),
    assessment: loadAssessmentFile(assessmentPath, id),
  };
}

export function loadCaseCatalog(casesRoot: string): EvalCase[] {
  const root = path.resolve(casesRoot);
  if (!fs.existsSync(root)) return [];
  const cases: EvalCase[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    if (!fs.existsSync(path.join(dir, "case.yaml"))) continue;
    cases.push(loadEvalCase(dir));
  }
  const tierOrder: Record<string, number> = { L1: 1, L2: 2, L3: 3, L4: 4, L5: 5 };
  return cases.sort((a, b) => {
    const ta = tierOrder[a.tier ?? ""] ?? 99;
    const tb = tierOrder[b.tier ?? ""] ?? 99;
    if (ta !== tb) return ta - tb;
    const ca = a.complexity ?? 99;
    const cb = b.complexity ?? 99;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Parses `--matrix` specs like:
 *   "codex,claude,opencode"
 *   "codex:o3,claude:sonnet"
 *   "codex@sdlc,codex@sdlc-alt"
 */
export function parseMatrixSpec(spec: string): MatrixCellSpec[] {
  const tokens = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new EvalCaseError("Matrix specification must include at least one cell (e.g. codex,claude)");
  }
  const seenIds = new Set<string>();
  return tokens.map((tok) => {
    const [harnessPart, flowPart] = tok.split("@");
    const flow = flowPart?.trim() || undefined;
    const rawTarget = (harnessPart ?? "").trim();
    if (rawTarget.startsWith("profile:")) {
      const profileName = rawTarget.slice("profile:".length).trim();
      if (!profileName) throw new EvalCaseError(`Invalid matrix cell "${tok}": missing profile name`);
      const baseId = ["profile", profileName, flow].filter(Boolean).join("_").replace(/[^a-zA-Z0-9_-]/g, "-");
      let id = baseId;
      let suffix = 2;
      while (seenIds.has(id)) {
        id = `${baseId}_${suffix++}`;
      }
      seenIds.add(id);
      return { id, label: tok, harness: "profile", profileName, flow };
    }
    const colonIdx = rawTarget.indexOf(":");
    const harness = (colonIdx === -1 ? rawTarget : rawTarget.slice(0, colonIdx)).trim();
    const model = colonIdx === -1 ? undefined : rawTarget.slice(colonIdx + 1).trim() || undefined;
    if (!harness) throw new EvalCaseError(`Invalid matrix cell "${tok}": missing harness name`);
    const baseId = [harness, model, flow].filter(Boolean).join("_").replace(/[^a-zA-Z0-9_-]/g, "-");
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    seenIds.add(id);
    return { id, label: tok, harness, model, flow };
  });
}
