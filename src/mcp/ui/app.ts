import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface LivePayload {
  updatedAt: string;
  hostSlots: {
    activeCellSlots: number;
    activeJudgeSlots: number;
  };
  activeEvals: Array<{
    evalId: string;
    pids: number[];
    status: {
      evalStatus: string;
      caseId: string | null;
      expectedCells: number;
      completedCells: number;
      cells: Array<{
        cellId: string;
        label: string;
        stage: string | null;
        runStatus: string;
        worksDone: number;
        worksRunning: number;
        worksPending: number;
        worksFailed: number;
        checksPassed: number;
        checksTotal: number;
      }>;
      logTail: string[];
    };
  }>;
  warnings: string[];
}

interface CatalogCell {
  key: string;
  evalId: string;
  cellId: string;
  caseId: string;
  tier: string | null;
  profileName: string | null;
  model: string | null;
  harness: string;
  flow: string;
  flowVersion: string | null;
  judgingScheme: string;
  judgeCount: number;
  meanCombined: number | null;
  meanOutcome: number | null;
  meanFlow: number | null;
  allChecksPassed: boolean;
  allEssentialPassed: boolean;
  durationSec: number;
  tokensUncached: number | null;
  riskSummary?: { criticalTriggered: number; materialTriggered: number; strongTriggered: number } | null;
}

interface CatalogPayload {
  totalCells: number;
  facets: { tiers: string[]; cases: string[]; models: string[]; flows: string[]; judgingSchemes: string[] };
  cells: CatalogCell[];
  warnings: string[];
}

interface CompactComparison {
  cellKeys: string[];
  sameCase: boolean;
  caseIds: string[];
  alignedStages: string[];
  cells: Array<{
    summary: CatalogCell;
    stages: Array<{
      stageId: string;
      visits: number;
      durationMs: number;
      workCount: number;
      repairRounds: number;
      tokensTotal: number | null;
      tokensUncached: number | null;
      cacheHitPct: number | null;
    }>;
    checksPassed: number;
    checksTotal: number;
  }>;
  riskDiffs: Array<{
    id: string;
    domain: string;
    catalogSeverity: string;
    title: string;
    hasDiff: boolean;
    anyTriggered: boolean;
    byCell: Record<string, { status: string; effectiveSeverity: string | null; summary: string; disputeCount: number }>;
  }>;
  totalRisks: number;
  totalDiffRisks: number;
  warnings: string[];
}

interface ToolSnapshot {
  live?: LivePayload;
  catalog?: CatalogPayload;
  comparison?: CompactComparison;
  selectedKeys?: string[];
  browserUrl?: string | null;
  cliHint?: string;
}

const state = {
  tab: "live" as "live" | "results" | "compare",
  live: null as LivePayload | null,
  catalog: null as CatalogPayload | null,
  comparison: null as CompactComparison | null,
  selectedKeys: [] as string[],
  filterTier: "",
  filterCase: "",
  browserUrl: null as string | null,
  statusMsg: "",
  errorMsg: "",
  pollSeq: 0,
  compareSeq: 0,
  pollTimer: null as number | null,
  connected: false,
};

const app = new App({ name: "dd-eval Explorer", version: "3.0.0-alpha.1" }, {});

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | undefined>,
  ...children: Array<Node | string | number | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (k === "className") node.className = String(v);
      else if (k === "text") node.textContent = String(v);
      else if (k === "checked" && node instanceof HTMLInputElement) node.checked = Boolean(v);
      else if (k === "disabled" && (node instanceof HTMLButtonElement || node instanceof HTMLInputElement)) node.disabled = Boolean(v);
      else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
  }
  for (const ch of children) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === "string" || typeof ch === "number" ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

function fmtTok(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function shortLabel(c: CatalogCell): string {
  return c.profileName || c.model || c.harness;
}

function ingestSnapshot(data: ToolSnapshot | undefined): void {
  if (!data) return;
  if (data.live) state.live = data.live;
  if (data.catalog) state.catalog = data.catalog;
  if (data.comparison) {
    state.comparison = data.comparison;
    state.selectedKeys = data.comparison.cellKeys.slice(0, 4);
    state.tab = "compare";
  } else if (data.selectedKeys && data.selectedKeys.length > 0) {
    state.selectedKeys = data.selectedKeys.slice(0, 4);
  }
  if (data.browserUrl) state.browserUrl = data.browserUrl;
  if (data.live && data.live.activeEvals.length === 0 && !data.comparison && state.tab === "live") {
    state.tab = "results";
  }
  render();
}

async function pollNow(rescan = false): Promise<void> {
  if (!state.connected) return;
  const seq = ++state.pollSeq;
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_poll",
      arguments: {
        ...(state.filterCase ? { caseId: state.filterCase } : {}),
        ...(state.filterTier ? { tier: state.filterTier } : {}),
        ...(rescan ? { rescan: true } : {}),
      },
    });
    if (seq !== state.pollSeq) return;
    if (res.structuredContent) {
      const sc = res.structuredContent as unknown as ToolSnapshot;
      if (sc.live) state.live = sc.live;
      if (sc.catalog) state.catalog = sc.catalog;
      if (sc.browserUrl) state.browserUrl = sc.browserUrl;
    }
    state.errorMsg = "";
    render();
  } catch (err) {
    if (seq !== state.pollSeq) return;
    state.errorMsg = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function runCompare(): Promise<void> {
  if (!state.connected || state.selectedKeys.length === 0) return;
  const seq = ++state.compareSeq;
  state.statusMsg = "Comparing…";
  render();
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_compare",
      arguments: { cellKeys: state.selectedKeys.slice(0, 4) },
    });
    if (seq !== state.compareSeq) return;
    const sc = res.structuredContent as unknown as ToolSnapshot | undefined;
    if (sc?.comparison) state.comparison = sc.comparison;
    if (sc?.browserUrl) state.browserUrl = sc.browserUrl;
    state.tab = "compare";
    state.statusMsg = "";
    state.errorMsg = "";
    render();
  } catch (err) {
    if (seq !== state.compareSeq) return;
    state.statusMsg = "";
    state.errorMsg = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function openFullBrowser(): Promise<void> {
  if (!state.connected) return;
  state.statusMsg = "Starting browser…";
  render();
  try {
    const res = await app.callServerTool({
      name: "dd_eval_ui_open_browser",
      arguments: {
        cellKeys: state.selectedKeys,
        tab: state.tab === "compare" ? "overview" : state.tab === "live" ? "live" : "overview",
      },
    });
    const sc = res.structuredContent as unknown as { url?: string } | undefined;
    if (sc?.url && /^http:\/\/127\.0\.0\.1:\d+\//.test(sc.url)) {
      state.browserUrl = sc.url;
      state.statusMsg = `Browser: ${sc.url}`;
      const caps = app.getHostCapabilities();
      if (caps?.openLinks) {
        try {
          await app.openLink({ url: sc.url });
        } catch {
          state.statusMsg = `Open manually: ${sc.url}`;
        }
      }
    } else {
      state.statusMsg = "Run `dd-eval ui` in terminal.";
    }
    render();
  } catch (err) {
    state.statusMsg = "";
    state.errorMsg = err instanceof Error ? err.message : String(err);
    render();
  }
}

function renderLive(): HTMLElement {
  const live = state.live;
  if (!live) return el("div", { className: "card empty", text: "Waiting for host slot snapshot…" });
  const hs = live.hostSlots;
  const nodes: HTMLElement[] = [
    el(
      "div",
      { className: "card" },
      el(
        "div",
        { className: "card-head" },
        el("span", { text: `Host Slots: ${hs.activeCellSlots} cell · ${hs.activeJudgeSlots} judge` }),
        el("span", { className: "muted num", text: new Date(live.updatedAt).toLocaleTimeString() }),
      ),
    ),
  ];
  if (live.activeEvals.length === 0) {
    nodes.push(el("div", { className: "card empty", text: "No active dd-eval runs right now." }));
  } else {
    for (const ev of live.activeEvals) {
      nodes.push(
        el(
          "div",
          { className: "card" },
          el(
            "div",
            { className: "card-head" },
            el("span", { className: "mono", text: `${ev.status.caseId ?? ev.evalId}` }),
            el("span", { className: "pill info", text: `${ev.status.evalStatus} (${ev.status.completedCells}/${ev.status.expectedCells})` }),
          ),
          el(
            "div",
            { className: "table-wrap" },
            el(
              "table",
              {},
              el("thead", {}, el("tr", {}, el("th", { text: "Cell" }), el("th", { text: "Stage" }), el("th", { text: "Works" }), el("th", { text: "Checks" }))),
              el(
                "tbody",
                {},
                ...ev.status.cells.map((c) =>
                  el(
                    "tr",
                    {},
                    el("td", { className: "mono", text: c.label }),
                    el("td", { className: "mono", text: c.stage ?? "—" }),
                    el("td", { className: "num", text: `${c.worksDone}/${c.worksRunning}/${c.worksPending}/${c.worksFailed}` }),
                    el("td", { className: "num", text: c.checksTotal > 0 ? `${c.checksPassed}/${c.checksTotal}` : "—" }),
                  ),
                ),
              ),
            ),
          ),
          ev.status.logTail.length > 0 ? el("pre", { className: "log", text: ev.status.logTail.join("\n") }) : null,
        ),
      );
    }
  }
  return el("div", { style: "display: flex; flex-direction: column; gap: 8px;" }, ...nodes);
}

function renderResults(): HTMLElement {
  const cat = state.catalog;
  if (!cat) return el("div", { className: "card empty", text: "No benchmark catalog loaded yet." });
  const tierSel = el("select", {}, el("option", { value: "", text: "All tiers" })) as HTMLSelectElement;
  for (const t of cat.facets.tiers) {
    const o = el("option", { value: t, text: t }) as HTMLOptionElement;
    if (t === state.filterTier) o.selected = true;
    tierSel.appendChild(o);
  }
  tierSel.addEventListener("change", () => {
    state.filterTier = tierSel.value;
    void pollNow(false);
  });

  const caseSel = el("select", {}, el("option", { value: "", text: "All cases" })) as HTMLSelectElement;
  for (const cid of cat.facets.cases) {
    const o = el("option", { value: cid, text: cid }) as HTMLOptionElement;
    if (cid === state.filterCase) o.selected = true;
    caseSel.appendChild(o);
  }
  caseSel.addEventListener("change", () => {
    state.filterCase = caseSel.value;
    void pollNow(false);
  });

  const cmpBtn = el("button", {
    className: "btn primary",
    type: "button",
    disabled: state.selectedKeys.length === 0,
    text: `Compare (${state.selectedKeys.length}/4)`,
  });
  cmpBtn.addEventListener("click", () => void runCompare());

  const rows = cat.cells.map((c) => {
    const idx = state.selectedKeys.indexOf(c.key);
    const cb = el("input", {
      type: "checkbox",
      checked: idx !== -1,
      disabled: idx === -1 && state.selectedKeys.length >= 4,
    }) as HTMLInputElement;
    cb.addEventListener("change", () => {
      if (cb.checked) {
        if (!state.selectedKeys.includes(c.key) && state.selectedKeys.length < 4) state.selectedKeys.push(c.key);
      } else {
        state.selectedKeys = state.selectedKeys.filter((k) => k !== c.key);
      }
      render();
    });
    return el(
      "tr",
      {},
      el("td", {}, cb),
      el(
        "td",
        {},
        el("div", { style: "font-weight: 600;", text: shortLabel(c) }),
        el("div", { className: "muted mono", text: `${c.flow}${c.flowVersion ? `@${c.flowVersion}` : ""} · ${c.caseId}` }),
      ),
      el("td", { className: "num", text: c.meanCombined !== null ? c.meanCombined.toFixed(1) : "—" }),
      el("td", { className: "num", text: fmtTok(c.tokensUncached) }),
      el(
        "td",
        {},
        el("span", { className: `pill ${c.allChecksPassed ? "ok" : "bad"}`, text: c.allChecksPassed ? "OK" : "FAIL" }),
        c.riskSummary
          ? el("span", { className: "pill", style: "margin-left: 3px;", text: `C${c.riskSummary.criticalTriggered}/M${c.riskSummary.materialTriggered}` })
          : null,
      ),
    );
  });

  return el(
    "div",
    { className: "card" },
    el("div", { className: "row" }, tierSel, caseSel, cmpBtn, el("span", { className: "muted", text: `${cat.totalCells} total` })),
    el(
      "div",
      { className: "table-wrap" },
      el(
        "table",
        {},
        el("thead", {}, el("tr", {}, el("th", { text: "" }), el("th", { text: "Run" }), el("th", { text: "Score" }), el("th", { text: "Uncached" }), el("th", { text: "Checks / Risks" }))),
        el("tbody", {}, ...rows),
      ),
    ),
  );
}

function renderCompare(): HTMLElement {
  const comp = state.comparison;
  if (!comp) return el("div", { className: "card empty", text: "Select 1–4 runs in Results and click Compare." });
  const kpiTable = el(
    "table",
    {},
    el("thead", {}, el("tr", {}, el("th", { text: "Run" }), el("th", { text: "Score" }), el("th", { text: "O/F" }), el("th", { text: "Uncached" }), el("th", { text: "Dur" }))),
    el(
      "tbody",
      {},
      ...comp.cells.map((c) =>
        el(
          "tr",
          {},
          el("td", {}, el("div", { style: "font-weight: 600;", text: shortLabel(c.summary) }), el("div", { className: "muted mono", text: c.summary.flow })),
          el("td", { className: "num", text: c.summary.meanCombined?.toFixed(1) ?? "—" }),
          el("td", { className: "num", text: `${c.summary.meanOutcome?.toFixed(1) ?? "—"}/${c.summary.meanFlow?.toFixed(1) ?? "—"}` }),
          el("td", { className: "num", text: fmtTok(c.summary.tokensUncached) }),
          el("td", { className: "num", text: `${c.summary.durationSec.toFixed(0)}s` }),
        ),
      ),
    ),
  );

  const stageTable = el(
    "table",
    {},
    el(
      "thead",
      {},
      el("tr", {}, el("th", { text: "Stage" }), ...comp.cells.map((c) => el("th", { text: shortLabel(c.summary) }))),
    ),
    el(
      "tbody",
      {},
      ...comp.alignedStages.map((stId) =>
        el(
          "tr",
          {},
          el("td", { className: "mono", text: stId }),
          ...comp.cells.map((c) => {
            const st = c.stages.find((s) => s.stageId === stId);
            if (!st) return el("td", { className: "muted", text: "—" });
            return el("td", { className: "num", text: `${Math.round(st.durationMs / 1000)}s · ${fmtTok(st.tokensUncached)}` });
          }),
        ),
      ),
    ),
  );

  const riskCard = el(
    "div",
    { className: "card" },
    el("div", { className: "card-head" }, el("span", { text: `Risk Diffs (${comp.totalDiffRisks} / ${comp.totalRisks})` })),
    comp.riskDiffs.length === 0
      ? el("div", { className: "muted", text: "No differing risks across selected runs." })
      : el(
          "div",
          { className: "table-wrap" },
          el(
            "table",
            {},
            el("thead", {}, el("tr", {}, el("th", { text: "Risk" }), ...comp.cells.map((c) => el("th", { text: shortLabel(c.summary) })))),
            el(
              "tbody",
              {},
              ...comp.riskDiffs.slice(0, 20).map((r) =>
                el(
                  "tr",
                  {},
                  el("td", { className: "mono", text: `${r.id}` }),
                  ...comp.cells.map((c) => {
                    const st = r.byCell[c.summary.key];
                    const cls = st?.status === "triggered" ? (st.effectiveSeverity === "critical" ? "bad" : "warn") : st?.status === "mitigated" ? "ok" : "";
                    return el("td", {}, el("span", { className: `pill ${cls}`, text: st?.status === "triggered" ? `TRIG:${st.effectiveSeverity ?? "mat"}` : st?.status ?? "—" }));
                  }),
                ),
              ),
            ),
          ),
        ),
  );

  return el(
    "div",
    { style: "display: flex; flex-direction: column; gap: 8px;" },
    el("div", { className: "card" }, el("div", { className: "card-head" }, el("span", { text: "KPI Summary" })), el("div", { className: "table-wrap" }, kpiTable)),
    el("div", { className: "card" }, el("div", { className: "card-head" }, el("span", { text: "Stages (wall sec · uncached)" })), el("div", { className: "table-wrap" }, stageTable)),
    riskCard,
  );
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;
  const openBtn = el("button", { className: "btn primary", type: "button", text: "Open Full Browser" });
  openBtn.addEventListener("click", () => void openFullBrowser());
  const refreshBtn = el("button", { className: "btn", type: "button", text: "Refresh" });
  refreshBtn.addEventListener("click", () => void pollNow(true));

  const tabs = el(
    "div",
    { className: "tabs" },
    ...(["live", "results", "compare"] as const).map((t) => {
      const b = el("button", {
        className: `tab ${state.tab === t ? "active" : ""}`,
        type: "button",
        text: t === "live" ? `Live (${state.live?.activeEvals.length ?? 0})` : t === "results" ? "Results" : "Compare",
      });
      b.addEventListener("click", () => {
        state.tab = t;
        render();
      });
      return b;
    }),
  );

  const body = el("div", { className: "body" });
  if (state.errorMsg) body.appendChild(el("div", { className: "banner", text: state.errorMsg }));
  if (state.statusMsg) body.appendChild(el("div", { className: "muted mono", text: state.statusMsg }));
  if (state.browserUrl && !state.statusMsg) {
    body.appendChild(el("div", { className: "muted mono", text: `Browser URL: ${state.browserUrl}` }));
  }
  if (state.tab === "live") body.appendChild(renderLive());
  else if (state.tab === "results") body.appendChild(renderResults());
  else body.appendChild(renderCompare());

  root.replaceChildren(
    el(
      "div",
      { className: "topbar" },
      el("div", { className: "brand" }, el("span", { className: "badge-mark", text: "ΔE" }), el("span", { text: "dd-eval" })),
      el("div", { className: "row" }, refreshBtn, openBtn),
    ),
    tabs,
    body,
  );
}

app.ontoolinput = () => {
  render();
};
app.ontoolresult = (result) => {
  ingestSnapshot(result.structuredContent as unknown as ToolSnapshot | undefined);
};
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

function stopPolling(): void {
  if (state.pollTimer !== null) {
    window.clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

app.onteardown = async () => {
  stopPolling();
  return {};
};
window.addEventListener("pagehide", stopPolling);

render();
void app
  .connect()
  .then(() => {
    state.connected = true;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    stopPolling();
    state.pollTimer = window.setInterval(() => {
      if (state.tab === "live") void pollNow(false);
    }, 6000);
  })
  .catch((err) => {
    state.errorMsg = `Failed connecting MCP App host: ${err instanceof Error ? err.message : String(err)}`;
    render();
  });
