import fs from "node:fs";
import path from "node:path";
import { loadHarnessProfiles } from "@deksden-com/dd-harness";
import type { EvalHarnessProfile } from "./types.js";

/**
 * Loads named harness profiles using `@deksden-com/dd-harness` and overlays
 * dd-eval-only metadata (`modelRevision`) with the exact same file precedence.
 * When a higher-precedence file redefines a profile without `modelRevision`,
 * any inherited `modelRevision` from an earlier file is cleared.
 */
export function loadEvalProfiles(
  homeDir: string,
  projectRoot?: string,
  extraFiles: string[] = [],
): Record<string, EvalHarnessProfile> {
  const result: Record<string, EvalHarnessProfile> = {
    ...loadHarnessProfiles(homeDir, projectRoot, extraFiles),
  };

  const files = [
    path.join(homeDir, "profiles.json"),
    ...(projectRoot ? [path.join(projectRoot, ".dd-flow", "profiles.json")] : []),
    ...extraFiles,
  ];

  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Invalid harness profiles file (expected JSON object): ${file}`);
    }
    for (const [name, p] of Object.entries(raw as Record<string, Record<string, unknown>>)) {
      if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.harness !== "string") continue;
      if (Object.prototype.hasOwnProperty.call(p, "modelFallback")) {
        throw new Error(
          `Eval profile "${name}" (${file}) must not specify "modelFallback"; eval runs stay strictly pinned to the target model.`,
        );
      }
      if (p.stages && typeof p.stages === "object" && !Array.isArray(p.stages)) {
        for (const [stageId, ov] of Object.entries(p.stages as Record<string, unknown>)) {
          if (ov && typeof ov === "object" && Object.prototype.hasOwnProperty.call(ov, "modelFallback")) {
            throw new Error(
              `Eval profile "${name}" stages.${stageId} (${file}) must not specify "modelFallback"; eval runs stay strictly pinned to the target model.`,
            );
          }
        }
      }
      const target = result[name];
      if (!target) continue;
      if (p.modelRevision !== undefined) {
        if (typeof p.modelRevision !== "string" || !p.modelRevision.trim()) {
          throw new Error(
            `Invalid modelRevision in harness profile "${name}" (${file}): expected non-empty string`,
          );
        }
        target.modelRevision = p.modelRevision.trim();
      } else {
        delete target.modelRevision;
      }
    }
  }

  return result;
}
