import type { CellRiskAuditReport } from "../types.js";
import {
  readProjectionCatalog,
  resolveAnalyticsDbPath,
  syncAnalyticsProjection,
} from "./analytics-db.js";
import type { CatalogCellSummary, CatalogQueryFilter, CatalogResponse } from "./types.js";

export interface IndexedReportRef {
  filePath: string;
  evalId: string;
  caseId: string;
  judgeKey: string;
  judgeEffort: string | null;
  judgingScheme: string;
  createdAt: string;
  cellIds: string[];
}

export interface IndexedAuditRef {
  filePath: string;
  evalId: string;
  caseId: string;
  cellId: string;
  catalogVersion: string;
  catalogHash: string;
  createdAt: string;
  summary: CellRiskAuditReport["summary"];
}

export interface IndexedCellInternal {
  summary: CatalogCellSummary;
  archivePath: string | null;
  evalDirPath: string | null;
  riskAuditPaths: IndexedAuditRef[];
  reportRefs: IndexedReportRef[];
}

export interface ExplorerIndexSnapshot {
  resultsDir: string;
  scannedAt: string;
  byKey: Map<string, IndexedCellInternal>;
  response: CatalogResponse;
}

/**
 * Syncs the rebuildable SQLite analytical projection and returns the catalog snapshot.
 */
export function buildExplorerIndex(opts?: {
  resultsDir?: string;
  cacheDir?: string;
  dbPath?: string;
  rebuild?: boolean;
  filter?: CatalogQueryFilter;
}): ExplorerIndexSnapshot {
  const dbPath = resolveAnalyticsDbPath(opts);
  syncAnalyticsProjection({
    resultsDir: opts?.resultsDir,
    cacheDir: opts?.cacheDir,
    dbPath,
    rebuild: opts?.rebuild,
  });
  return readProjectionCatalog(dbPath, opts?.filter);
}
