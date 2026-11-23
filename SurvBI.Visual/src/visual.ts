// SurvBI — Power BI survival analysis custom visual (API 5.x)
// Survival S(t) and cumulative churn 1−S(t) (Kaplan–Meier estimator, Greenwood log–log bands),
// cumulative hazard H(t) (Nelson–Aalen estimator), censor marks, numbers-at-risk, medians, log-rank test.
// All estimates are computed from the complete set of rows Power BI supplies under the
// current filter context; estimates are suppressed until every data segment has loaded.

import { fitCohort, CohortFit, riskAt, evaluateAt, lowSupportIntervals, logRank, LogRankResult } from "./stats";
import { Settings, parseSettings, formattingModel, Measure } from "./settings";
import { parseTable, ParsedData, BLANK } from "./data";
import { BasicFilter, IFilterColumnTarget } from "powerbi-models";

const SVGNS = "http://www.w3.org/2000/svg";
const DASHES = ["", "8 3", "2 3", "10 3 2 3", "5 5", "1 3", "14 4", "6 2 2 2 2 2"];
const MEASURE_LABEL: Record<Measure, string> = { S: "Survival S(t)", F: "Cumulative churn 1 − S(t)", H: "Cumulative hazard H(t)" };
const MEASURE_TAB: Record<Measure, string> = { S: "Still subscribed S(t)", F: "Churned 1 − S(t)", H: "Cumulative hazard H(t)" };
const MEASURE_SHORT: Record<Measure, string> = { S: "S(t)", F: "1 − S(t)", H: "H(t)" };

interface Cohort { key: string; raw: any; fit: CohortFit; color: string; dash: string; times: number[]; events: number[]; entries: number[] | null; low: [number, number][] }

let instanceCounter = 0;

export class Visual {
  private host: any;
  private root: HTMLElement;
  private selectionManager: any;
  private events: any;
  private settings: Settings = parseSettings(null);
  private uid = `ts${++instanceCounter}`;
  private lastOptions: any = null;
  private parsed: ParsedData | null = null;
  private cohorts: Cohort[] = [];
  private hiddenCohorts = 0;
  private hiddenCustomers = 0;
  private landmarkDropped = 0;
  private logrank: LogRankResult | null = null;
  private selected = new Set<string>();
  private loading: { rows: number } | null = null;
  private incomplete = false;
  private k = 1;             // layout scale factor (1 = 11 px base font)
  private compact = false;   // narrow / short layout
  private tiny = false;      // very small tile
  private fmt: Intl.NumberFormat;
  private pct: Intl.NumberFormat;

  constructor(options: any) {
    this.host = options.host;
    this.root = document.createElement("div");
    this.root.className = "ts-root";
    options.element.appendChild(this.root);
    this.selectionManager = this.host.createSelectionManager ? this.host.createSelectionManager() : null;
    this.events = this.host.eventService;
    const loc = this.host.locale || "en-US";
    this.fmt = new Intl.NumberFormat(loc);
    this.pct = new Intl.NumberFormat(loc, { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
    options.element.addEventListener("contextmenu", (e: MouseEvent) => {
      if (this.selectionManager && this.selectionManager.showContextMenu) {
        this.selectionManager.showContextMenu({}, { x: e.clientX, y: e.clientY });
        e.preventDefault();
      }
    });
  }

  public update(options: any) {
    this.events && this.events.renderingStarted && this.events.renderingStarted(options);
    try {
      this.lastOptions = options;
      const dv = options.dataViews && options.dataViews[0];
      this.settings = parseSettings(dv && dv.metadata && dv.metadata.objects);
      this.readSelectionFromFilters(options.jsonFilters);

      // ---- completeness state machine (aggregate segments mode)
      this.loading = null;
      this.incomplete = false;
      if (dv && dv.metadata && dv.metadata.segment) {
        const rows = (dv.table && dv.table.rows && dv.table.rows.length) || 0;
        const more = this.host.fetchMoreData ? this.host.fetchMoreData(true) : false;
        if (more) { this.loading = { rows }; this.parsed = null; this.render(); return; }
        this.incomplete = true;
      }

      this.parsed = dv ? parseTable(dv, this.settings) : null;
      this.compute();
      this.render();
      this.events && this.events.renderingFinished && this.events.renderingFinished(options);
    } catch (err) {
      this.renderMessage("Something went wrong", String(err && (err as any).message || err), "error");
      this.events && this.events.renderingFailed && this.events.renderingFailed(options, String(err));
    }
  }

  public getFormattingModel() {
    return formattingModel(this.settings);
  }

  // ------------------------------------------------------------------ compute
  private compute() {
    this.cohorts = []; this.logrank = null; this.hiddenCohorts = 0; this.hiddenCustomers = 0;
    const p = this.parsed;
    if (!p || !p.ok || p.groupIsEvent || this.incomplete || p.obs.length === 0) return;
    const conf = parseFloat(this.settings.survival.confLevel);
    const lm = this.settings.support.landmark;
    const hasEntry = !!p.roles.entry || lm > 0;
    this.landmarkDropped = 0;
    const groups = new Map<string, { raw: any; times: number[]; events: number[]; entries: number[] }>();
    for (const o of p.obs) {
      let g = groups.get(o.group);
      if (!g) { g = { raw: o.groupRaw, times: [], events: [], entries: [] }; groups.set(o.group, g); }
      if (lm > 0 && o.time <= lm) { this.landmarkDropped++; continue; }   // landmark: only customers still present after lm
      g.times.push(o.time); g.events.push(o.event);
      if (hasEntry) g.entries.push(Math.max(o.entry ?? 0, lm));
    }
    let entries = [...groups.entries()].sort((a, b) => b[1].times.length - a[1].times.length);
    const maxC = this.settings.cohorts.maxCohorts;
    if (entries.length > maxC) {
      const hidden = entries.slice(maxC);
      this.hiddenCohorts = hidden.length;
      this.hiddenCustomers = hidden.reduce((a, e) => a + e[1].times.length, 0);
      entries = entries.slice(0, maxC);
    }
    // stable display order: natural sort by label, blanks last
    entries.sort((a, b) => (a[0] === BLANK ? 1 : 0) - (b[0] === BLANK ? 1 : 0) ||
      a[0].localeCompare(b[0], undefined, { numeric: true }));
    const palette = this.host.colorPalette;
    const hc = palette && palette.isHighContrast;
    entries.forEach(([key, g], i) => {
      const fit = fitCohort(g.times, g.events, conf, hasEntry ? g.entries : null);
      const color = hc ? palette.foreground.value : (palette && palette.getColor ? palette.getColor(key).value : "#1f77b4");
      this.cohorts.push({
        key, raw: g.raw, fit, color, dash: DASHES[i % DASHES.length], times: g.times, events: g.events, entries: hasEntry ? g.entries : null,
        low: lowSupportIntervals(fit, this.settings.support.minAtRisk),
      });
    });
    if (this.cohorts.length >= 2 && this.settings.cohorts.showLogRank) {
      this.logrank = logRank(this.cohorts.map(c => ({ times: c.times, events: c.events, entries: c.entries })));
    }
  }

  // ------------------------------------------------------------------ render
  private clear() { while (this.root.firstChild) this.root.removeChild(this.root.firstChild); }

  private applyTheme() {
    const pal = this.host.colorPalette;
    const hc = pal && pal.isHighContrast;
    const st = this.root.style;
    st.setProperty("--ts-fg", hc ? pal.foreground.value : "#252423");
    st.setProperty("--ts-muted", hc ? pal.foreground.value : "#605E5C");
    st.setProperty("--ts-grid", hc ? pal.foreground.value : "#E1DFDD");
    st.setProperty("--ts-bg", hc ? pal.background.value : "transparent");
    st.setProperty("--ts-accent", hc ? pal.foregroundSelected.value : "#117865");
    st.setProperty("--ts-warn-bg", hc ? pal.background.value : "#FFF4CE");
    st.setProperty("--ts-err-bg", hc ? pal.background.value : "#FDE7E9");
    this.root.classList.toggle("ts-hc", !!hc);
  }

  private renderMessage(title: string, body: string, kind: "info" | "error" | "loading") {
    this.clear(); this.applyTheme();
    if (this.lastOptions) this.computeScale(this.lastOptions.viewport);
    const box = el("div", `ts-message ts-message-${kind}`, this.root);
    box.setAttribute("role", kind === "error" ? "alert" : "status");
    el("div", "ts-message-title", box).textContent = title;
    const b = el("div", "ts-message-body", box);
    for (const line of body.split("\n")) el("p", "", b).textContent = line;
  }

  private render() {
    if (!this.lastOptions) return;
    const vp = this.lastOptions.viewport;
    const p = this.parsed;
    this.computeScale(vp);

    if (this.loading) {
      return this.renderMessage("Loading all customers…",
        `${this.fmt.format(this.loading.rows)} rows received so far. Estimates appear once every row is loaded, so the curve always describes the full filtered population.`, "loading");
    }
    if (this.incomplete) {
      return this.renderMessage("Not all rows could be loaded",
        "Power BI stopped supplying data before the full population was retrieved (row or memory limit).\nSurvival estimates are suppressed because they would silently describe a truncated sample. Filter to a smaller population or precompute the curves upstream.", "error");
    }
    if (!p || !p.ok) {
      const missing = p ? p.missingRoles : ["id", "time", "event"];
      const names: Record<string, string> = { id: "Customer ID", time: "Tenure (survival time)", event: "Churn flag" };
      return this.renderMessage("SurvBI",
        `Add these fields to build the retention curve: ${missing.map(m => names[m]).join(", ")}.\n` +
        "Customer ID keeps every customer as a separate observation. Tenure is time to churn, or to the data cutoff for active customers. " +
        "Churn = No customers are kept as right-censored – do not filter them out.\nOptional: Compare by (e.g. Contract) to draw one curve per cohort.", "info");
    }
    if (p.groupIsEvent) {
      return this.renderMessage("Compare by cannot be the churn flag",
        "Splitting by the outcome itself selects on the future and makes the curves meaningless. Use a baseline attribute such as contract, offer, or acquisition cohort.", "error");
    }
    if (p.obs.length === 0) {
      return this.renderMessage("No valid customers in the current selection",
        this.exclusionText(p) || "The current filters return no rows.", "error");
    }

    this.clear(); this.applyTheme();
    const s = this.settings;
    const measure = s.survival.measure;

    // header: tabs + summary
    const header = el("div", "ts-header", this.root);
    const tabs = el("div", "ts-tabs", header); tabs.setAttribute("role", "tablist");
    (["S", "F", "H"] as Measure[]).forEach(m => {
      const b = el("button", "ts-tab" + (m === measure ? " ts-tab-active" : ""), tabs) as HTMLButtonElement;
      b.type = "button"; b.textContent = this.compact ? MEASURE_SHORT[m] : MEASURE_TAB[m]; b.title = MEASURE_LABEL[m];
      b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(m === measure));
      b.addEventListener("click", () => this.setMeasure(m));
    });
    const totN = this.cohorts.reduce((a, c) => a + c.fit.n, 0);
    const totE = this.cohorts.reduce((a, c) => a + c.fit.events, 0);
    if (!this.tiny) el("div", "ts-summary", header).textContent = this.compact
      ? `n ${this.fmt.format(totN)} · ${this.fmt.format(totE)} churned`
      : `${this.fmt.format(totN)} customers · ${this.fmt.format(totE)} churned · ${this.fmt.format(totN - totE)} censored (still active)`;

    // warnings
    const warnings = this.warnings(p, totE, totN);
    if (warnings.length) {
      const wb = el("div", "ts-banner", this.root); wb.setAttribute("role", "status");
      if (this.compact) { wb.textContent = `⚠ ${warnings.length} data warning${warnings.length > 1 ? "s" : ""} – hover for details`; wb.title = warnings.join("\n"); }
      else for (const w of warnings) el("div", "", wb).textContent = "⚠ " + w;
    }

    // legend
    const legend = el("div", "ts-legend", this.root);
    const unit = this.timeUnit();
    this.cohorts.forEach(c => {
      const b = el("button", "ts-legend-item", legend) as HTMLButtonElement;
      b.type = "button";
      const isSel = this.selected.has(c.key);
      if (this.selected.size && !isSel) b.classList.add("ts-dim");
      b.setAttribute("aria-pressed", String(isSel));
      const k = this.k; const sw = document.createElementNS(SVGNS, "svg"); sw.setAttribute("width", String(26 * k)); sw.setAttribute("height", String(10 * k));
      const ln = svgEl("line", sw, { x1: k, y1: 5 * k, x2: 25 * k, y2: 5 * k, stroke: c.color, "stroke-width": 2.5 * Math.min(k, 2), "stroke-dasharray": scaleDash(c.dash, k) });
      void ln; b.appendChild(sw);
      el("span", "ts-legend-name", b).textContent = c.key;
      const med = c.fit.median === null ? "not reached" : `${this.num(c.fit.median)} ${unit}`;
      const ci = `(${c.fit.medianLo === null ? "NR" : this.num(c.fit.medianLo)}–${c.fit.medianHi === null ? "NR" : this.num(c.fit.medianHi)})`;
      const cond = c.fit.minEntry > 0 ? ` · conditional on tenure > ${this.num(c.fit.minEntry)}` : "";
      if (!this.tiny) el("span", "ts-legend-meta", b).textContent = this.compact
        ? `median ${med}${cond}`
        : `n ${this.fmt.format(c.fit.n)} · churned ${this.fmt.format(c.fit.events)} · median ${med}${c.fit.median === null && c.fit.medianLo === null ? "" : " " + ci}${cond}`;
      b.title = `Click to filter the report to ${c.key}. Ctrl+click to add to the selection. Median with ${Math.round(parseFloat(s.survival.confLevel) * 100)}% CI; NR = not reached.`;
      b.addEventListener("click", (e) => this.toggleCohort(c, e.ctrlKey || e.metaKey || e.shiftKey));
    });

    // chart area
    const chartWrap = el("div", "ts-chart", this.root);
    const footer = el("div", "ts-footer", this.root);
    const conf = Math.round(parseFloat(s.survival.confLevel) * 100);
    const method = measure === "H"
      ? `Nelson–Aalen H(t) = Σ d/n (unsmoothed) with ${conf}% log-transformed CI. H is a cumulative hazard, not a probability.`
      : `Survival estimated with the Kaplan–Meier method, ${conf}% Greenwood log–log CI. Active customers are censored at their tenure; ties: churn before censoring.`;
    const truncNote = (p.roles.entry ? " Delayed entry: a customer is at risk only after their entry time (left truncation)." : "") +
      (s.support.landmark > 0 ? ` Landmark: conditional on tenure > ${this.num(s.support.landmark)} (${this.fmt.format(this.landmarkDropped)} customers who left earlier excluded).` : "");
    if (!this.compact) el("div", "", footer).textContent = method + truncNote + (s.support.fadeTail && s.support.minAtRisk > 0 ? ` Faded = fewer than ${s.support.minAtRisk} at risk.` : "");
    if (this.cohorts.length >= 2 && s.cohorts.showLogRank && !this.tiny) {
      const lr = this.logrank;
      el("div", "", footer).textContent = lr && this.compact
        ? `Log-rank p ${lr.p < 0.001 ? "< 0.001" : "= " + lr.p.toFixed(3)}`
        : lr
        ? `Log-rank test (unadjusted, ${this.cohorts.length} cohorts shown): χ²(${lr.df}) = ${lr.chi2.toFixed(1)}, p ${lr.p < 0.001 ? "< 0.001" : "= " + lr.p.toFixed(3)}. Tests equal survival across cohorts; it is not a causal comparison.`
        : "Log-rank test not computable for these cohorts.";
    }

    const W = Math.max(50, chartWrap.clientWidth || vp.width);
    const H = Math.max(60, chartWrap.clientHeight || (vp.height - 120));
    this.drawChart(chartWrap, W, H, measure);
  }

  private fontPx = 11;

  /** Responsive scale: text size (pt) x optional size factor; also sets compact/tiny breakpoints. */
  private computeScale(vp: { width: number; height: number }) {
    const t = this.settings.text;
    const base = t.textSize * 4 / 3;                       // pt -> px
    let f = 1;
    if (t.autoScale) {
      const area = Math.max(1, vp.width * vp.height) / (900 * 540);
      f = Math.max(1, Math.min(2.4, Math.pow(area, 0.4)));
    }
    this.fontPx = base * f;
    this.k = this.fontPx / 11;
    const wEm = vp.width / this.fontPx, hEm = vp.height / this.fontPx;
    this.tiny = wEm < 34 || hEm < 18;
    this.compact = this.tiny || wEm < 62 || hEm < 30;
    const st = this.root.style;
    st.fontSize = `${this.fontPx}px`;
    st.setProperty("--ts-line", `${Math.max(1.5, 2 * Math.min(this.k, 2.2))}px`);
    st.setProperty("--ts-thin", `${Math.max(1, Math.min(this.k, 2))}px`);
    this.root.classList.toggle("ts-compact", this.compact);
    this.root.classList.toggle("ts-tiny", this.tiny);
  }

  private exclusionText(p: ParsedData): string {
    const parts: string[] = [];
    if (p.excludedTime) parts.push(`${this.fmt.format(p.excludedTime)} rows excluded: tenure blank, negative or non-numeric.`);
    if (p.excludedEntry) parts.push(`${this.fmt.format(p.excludedEntry)} rows excluded: entry time blank, negative, or not earlier than tenure.`);
    if (p.excludedEvent) parts.push(`${this.fmt.format(p.excludedEvent)} rows excluded: churn value not recognised (${p.unknownEventSamples.map(x => `"${x}"`).join(", ")}). Set the values under Format › Churn coding.`);
    return parts.join("\n");
  }

  private warnings(p: ParsedData, totE: number, totN: number): string[] {
    const w: string[] = [];
    const ex = this.exclusionText(p); if (ex) w.push(...ex.split("\n"));
    if (p.duplicateIds) w.push(`${this.fmt.format(p.duplicateIds)} duplicate Customer IDs: each row is treated as a separate episode. Check that the ID is unique.`);
    if (totE === 0) w.push("No churn events in the current selection – survival stays at 100%.");
    if (totE === totN) w.push("Every customer in the selection churned. If the page or visual is filtered on the churn flag, remove that filter: survival needs churned and active customers.");
    for (const c of this.cohorts) if (c.fit.riskGap !== null)
      w.push(`${c.key}: nobody is under observation just after tenure ${this.num(c.fit.riskGap)} until later entries arrive; the curve beyond that point is not identified from these data.`);
    if (this.hiddenCohorts) w.push(`Showing the ${this.cohorts.length} largest cohorts; ${this.hiddenCohorts} smaller cohorts (${this.fmt.format(this.hiddenCustomers)} customers) are not drawn.`);
    return w;
  }

  private timeUnit(): string {
    if (this.settings.axes.timeUnit) return this.settings.axes.timeUnit;
    const t = this.parsed && this.parsed.roles.time;
    const name = t ? t.displayName.toLowerCase() : "";
    for (const u of ["months", "days", "weeks", "years"]) if (name.includes(u.slice(0, -1))) return u;
    return "";
  }

  private num(v: number) { return Number.isInteger(v) ? this.fmt.format(v) : v.toFixed(2); }

  // ------------------------------------------------------------------ chart
  private drawChart(container: HTMLElement, W: number, H: number, measure: Measure) {
    const s = this.settings;
    const svg = document.createElementNS(SVGNS, "svg") as SVGSVGElement;
    svg.setAttribute("width", String(W)); svg.setAttribute("height", String(H));
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${MEASURE_LABEL[measure]} by tenure for ${this.cohorts.map(c => c.key).join(", ")}`);
    container.appendChild(svg);

    const cohorts = this.cohorts;
    const xMaxData = Math.max(...cohorts.map(c => c.fit.maxTime), 0);
    const xMax = s.axes.maxTime > 0 ? s.axes.maxTime : (xMaxData > 0 ? xMaxData : 1);
    const unit = this.timeUnit();

    // risk table sizing
    const k = this.k, fs = this.fontPx;
    let showRisk = s.riskTable.show && !this.tiny;
    const rowH = 15 * k, riskHead = 20 * k;
    const labelW = showRisk ? Math.min(150 * k, Math.max(...cohorts.map(c => textWidth(c.key, fs * 0.9))) + 22 * k) : 0;
    const yLabW = textWidth(measure === "H" ? "0.00" : "100%", fs * 0.9) + 10 * k;
    const left = Math.max(yLabW, labelW + 22 * k); // room for the centred t = 0 risk count
    const right = 14 * k, top = 10 * k, xAxisH = 34 * k;
    let riskH = showRisk ? riskHead + rowH * cohorts.length + 4 * k : 0;
    if (H - top - xAxisH - riskH < Math.max(90 * k, 0.55 * (H - top - xAxisH))) { showRisk = false; riskH = 0; }
    const plotW = Math.max(20, W - left - right);
    const plotH = Math.max(20, H - top - xAxisH - riskH);

    // value accessors
    const acc = (p: { s: number; sLo: number; sHi: number; h: number; hLo: number; hHi: number }) =>
      measure === "S" ? { v: p.s, lo: p.sLo, hi: p.sHi }
        : measure === "F" ? { v: 1 - p.s, lo: 1 - p.sHi, hi: 1 - p.sLo }
          : { v: p.h, lo: p.hLo, hi: p.hHi };
    const origin = measure === "S" ? 1 : 0;

    // y domain
    let y0 = 0, y1 = 1;
    const inRange = (c: Cohort) => c.fit.steps.filter(p => p.time <= xMax);
    if (measure === "H") {
      let m = 0;
      for (const c of cohorts) for (const p of inRange(c)) m = Math.max(m, p.h, s.survival.showCI && Number.isFinite(p.hHi) ? p.hHi : 0);
      y1 = niceCeil(m > 0 ? m : 0.1);
    } else if (s.survival.zoomY) {
      let lo = 1, hi = 0;
      for (const c of cohorts) for (const p of inRange(c)) { const a = acc(p); lo = Math.min(lo, a.v, s.survival.showCI && Number.isFinite(a.lo) ? a.lo : 1); hi = Math.max(hi, a.v, s.survival.showCI && Number.isFinite(a.hi) ? a.hi : 0); }
      if (measure === "S") { y0 = Math.max(0, Math.floor((lo - 0.02) * 10) / 10); y1 = 1; }
      else { y0 = 0; y1 = Math.min(1, Math.ceil((hi + 0.02) * 10) / 10); }
      if (y1 - y0 < 0.1) { y0 = Math.max(0, y1 - 0.1); }
    }
    const X = (t: number) => left + (Math.min(t, xMax) / xMax) * plotW;
    const Y = (v: number) => top + (1 - (v - y0) / (y1 - y0)) * plotH;
    const fmtY = (v: number) => measure === "H" ? trimNum(v) : `${Math.round(v * 100)}%`;

    // defs / clip
    const defs = svgEl("defs", svg, {});
    const clipId = `${this.uid}-plot`;
    const cp = svgEl("clipPath", defs, { id: clipId });
    svgEl("rect", cp, { x: left, y: top - 2, width: plotW + 1, height: plotH + 4 });

    // grid + axes
    const g = svgEl("g", svg, { class: "ts-axes" });
    const yTicks = ticks(y0, y1, Math.max(2, Math.min(6, Math.floor(plotH / (40 * k)))));
    for (const v of yTicks) {
      svgEl("line", g, { x1: left, x2: left + plotW, y1: Y(v), y2: Y(v), class: "ts-grid" });
      const t = svgEl("text", g, { x: left - 6 * k, y: Y(v) + 3.5 * k, "text-anchor": "end", class: "ts-tick" }); t.textContent = fmtY(v);
    }
    const integerTimes = cohorts.every(c => c.fit.steps.every(p => Number.isInteger(p.time)));
    const xStep = s.riskTable.tickInterval > 0 ? s.riskTable.tickInterval : timeStep(xMax, plotW / k, unit, integerTimes);
    const xTicks: number[] = [];
    for (let t = 0; t <= xMax + 1e-9; t += xStep) xTicks.push(+t.toFixed(10));
    svgEl("line", g, { x1: left, x2: left + plotW, y1: top + plotH, y2: top + plotH, class: "ts-axis" });
    for (const t of xTicks) {
      svgEl("line", g, { x1: X(t), x2: X(t), y1: top + plotH, y2: top + plotH + 4 * k, class: "ts-axis" });
      const tx = svgEl("text", g, { x: X(t), y: top + plotH + 16 * k, "text-anchor": "middle", class: "ts-tick" }); tx.textContent = trimNum(t);
    }
    const xl = svgEl("text", g, { x: left + plotW / 2, y: top + plotH + 30 * k, "text-anchor": "middle", class: "ts-axis-label" });
    xl.textContent = `Tenure${unit ? ` (${unit})` : ""}`;

    // reference line at 50 %
    if (measure !== "H" && s.survival.showMedian && 0.5 > y0 && 0.5 < y1) {
      svgEl("line", g, { x1: left, x2: left + plotW, y1: Y(0.5), y2: Y(0.5), class: "ts-ref" });
    }

    const plot = svgEl("g", svg, { "clip-path": `url(#${clipId})` });
    const dimOthers = this.selected.size > 0;

    cohorts.forEach((c, ci) => {
      const steps = inRange(c);
      const end = Math.min(c.fit.maxTime, xMax);
      const cg = svgEl("g", plot, { class: "ts-cohort" + (dimOthers && !this.selected.has(c.key) ? " ts-dim" : "") });

      // band (step geometry matching the curve)
      if (s.survival.showCI) {
        const ivs: { x0: number; x1: number; lo: number; hi: number }[] = [];
        let prevT = c.fit.minEntry, prevLo = NaN, prevHi = NaN;
        for (const p of steps) {
          if (p.time > prevT) ivs.push({ x0: prevT, x1: p.time, lo: prevLo, hi: prevHi });
          const a = acc(p); prevT = p.time; prevLo = a.lo; prevHi = a.hi;
        }
        if (end > prevT) ivs.push({ x0: prevT, x1: end, lo: prevLo, hi: prevHi });
        // one polygon per run of intervals where the pointwise limits are defined
        // (limits are unavailable at S = 1 and S = 0, so the band is not drawn there)
        let run: typeof ivs = [];
        const flush = () => {
          if (!run.length) return;
          let up = `M${X(run[0].x0)},${Y(run[0].hi)}`, dn = `M${X(run[0].x0)},${Y(run[0].lo)}`;
          for (const iv of run) {
            up += `L${X(iv.x0)},${Y(iv.hi)}L${X(iv.x1)},${Y(iv.hi)}`;
            dn += `L${X(iv.x0)},${Y(iv.lo)}L${X(iv.x1)},${Y(iv.lo)}`;
          }
          let d = up;
          for (let k = run.length - 1; k >= 0; k--) d += `L${X(run[k].x1)},${Y(run[k].lo)}L${X(run[k].x0)},${Y(run[k].lo)}`;
          svgEl("path", cg, { d: d + "Z", fill: c.color, class: "ts-band" });
          // thin edges at the upper and lower limits keep narrow bands visible beside the curve
          svgEl("path", cg, { d: up, stroke: c.color, class: "ts-band-edge" });
          svgEl("path", cg, { d: dn, stroke: c.color, class: "ts-band-edge" });
          run = [];
        };
        for (const iv of ivs) { if (Number.isFinite(iv.lo) && Number.isFinite(iv.hi)) run.push(iv); else flush(); }
        flush();
      }

      // curve (right-continuous steps, stops at observed support)
      let d = `M${X(c.fit.minEntry)},${Y(origin)}`;
      for (const p of steps) d += `H${X(p.time)}V${Y(acc(p).v)}`;
      d += `H${X(end)}`;
      const attrs = { d, stroke: c.color, "stroke-dasharray": scaleDash(c.dash, k), class: "ts-line" };
      const low = s.support.fadeTail ? c.low.filter(([a]) => a < end) : [];
      if (!low.length) svgEl("path", cg, attrs);
      else {
        // faded copy everywhere, full-strength copy clipped to the supported stretches
        svgEl("path", cg, { ...attrs, class: "ts-line ts-faded" });
        const cpHi = svgEl("clipPath", defs, { id: `${this.uid}-hi-${ci}` });
        let from = 0;
        for (const [a, b] of low) { if (X(a) > from) svgEl("rect", cpHi, { x: from, y: 0, width: X(a) - from, height: H }); from = X(Math.min(b, xMax)); }
        if (from < W) svgEl("rect", cpHi, { x: from, y: 0, width: W - from, height: H });
        svgEl("path", cg, { ...attrs, "clip-path": `url(#${this.uid}-hi-${ci})` });
      }

      // censor marks
      if (s.survival.showCensor) {
        let md = "";
        for (const p of steps) if (p.censored > 0) { const y = Y(acc(p).v); md += `M${X(p.time)},${y - 4 * k}V${y + 4 * k}`; }
        if (md) svgEl("path", cg, { d: md, stroke: c.color, class: "ts-censor" });
      }

      // median marker
      if (measure !== "H" && s.survival.showMedian && c.fit.median !== null && c.fit.median <= xMax) {
        svgEl("circle", cg, { cx: X(c.fit.median), cy: Y(0.5), r: 3.5 * k, fill: c.color, class: "ts-median" });
      }
    });

    // risk table
    if (showRisk) {
      const rt = svgEl("g", svg, { class: "ts-risk" });
      const yH = top + plotH + xAxisH + 13 * k;
      const ht = svgEl("text", rt, { x: 4 * k, y: yH, class: "ts-risk-title" }); ht.textContent = "Number at risk";
      const minGap = Math.max(30 * k, textWidth("8,888", fs * 0.9) + 8 * k);
      let lastX = -Infinity;
      const shown = xTicks.filter(t => { const x = X(t); if (x - lastX >= minGap) { lastX = x; return true; } return false; });
      cohorts.forEach((c, i) => {
        const y = yH + 6 * k + rowH * (i + 1) - 3 * k;
        svgEl("line", rt, { x1: 4 * k, x2: 16 * k, y1: y - 3.5 * k, y2: y - 3.5 * k, stroke: c.color, "stroke-width": 2.5 * Math.min(k, 2), "stroke-dasharray": scaleDash(c.dash, k) });
        const lab = svgEl("text", rt, { x: 20 * k, y, class: "ts-risk-label" }); lab.textContent = truncate(c.key, left - 44 * k, fs * 0.9);
        for (const t of shown) {
          const n = t <= c.fit.maxTime ? riskAt(c.fit, t) : 0;
          const tx = svgEl("text", rt, { x: X(t), y, "text-anchor": "middle", class: "ts-risk-val" + (n < s.support.minAtRisk ? " ts-risk-low" : "") });
          tx.textContent = this.fmt.format(n);
        }
      });
    }

    // hover / tooltip
    this.attachHover(svg, container, { left, top, plotW, plotH, X, xMax, integerTimes, unit, measure });
  }

  private attachHover(svg: SVGSVGElement, container: HTMLElement, ctx: any) {
    const { left, top, plotW, plotH, xMax, integerTimes, unit, measure } = ctx;
    const guide = svgEl("line", svg, { y1: top, y2: top + plotH, class: "ts-guide", visibility: "hidden" });
    const overlay = svgEl("rect", svg, { x: left, y: top, width: plotW, height: plotH, fill: "transparent", class: "ts-overlay" });
    const tip = el("div", "ts-tooltip", container); tip.style.display = "none";
    const conf = Math.round(parseFloat(this.settings.survival.confLevel) * 100);
    const show = (clientX: number, clientY: number) => {
      const r = svg.getBoundingClientRect();
      let t = ((clientX - r.left - left) / plotW) * xMax;
      t = Math.max(0, Math.min(xMax, t));
      if (integerTimes) t = Math.round(t);
      const x = ctx.X(t);
      guide.setAttribute("x1", String(x)); guide.setAttribute("x2", String(x)); guide.setAttribute("visibility", "visible");
      while (tip.firstChild) tip.removeChild(tip.firstChild);
      el("div", "ts-tip-head", tip).textContent = `Tenure ${trimNum(t)}${unit ? " " + unit : ""}`;
      for (const c of this.cohorts) {
        const row = el("div", "ts-tip-row", tip);
        const sw = el("span", "ts-tip-swatch", row); sw.style.background = c.color;
        el("span", "ts-tip-name", row).textContent = c.key;
        const e = evaluateAt(c.fit, t);
        const v = el("div", "ts-tip-val", row);
        if (!e) { v.textContent = `beyond observed follow-up (max ${trimNum(c.fit.maxTime)})`; continue; }
        const risk = riskAt(c.fit, t);
        const na = "CI not defined at this boundary";
        const okS = Number.isFinite(e.sLo) && Number.isFinite(e.sHi), okH = Number.isFinite(e.hLo) && Number.isFinite(e.hHi);
        if (measure === "H") v.textContent = `H ${e.h.toFixed(3)} (${okH ? `${conf}% CI ${e.hLo.toFixed(3)}–${e.hHi.toFixed(3)}` : na})`;
        else if (measure === "F") v.textContent = `Churned ${this.pct.format(1 - e.s)} (${okS ? `${conf}% CI ${this.pct.format(1 - e.sHi)}–${this.pct.format(1 - e.sLo)}` : na})`;
        else v.textContent = `Still subscribed ${this.pct.format(e.s)} (${okS ? `${conf}% CI ${this.pct.format(e.sLo)}–${this.pct.format(e.sHi)}` : na})`;
        const m = el("div", "ts-tip-meta", row);
        m.textContent = `at risk ${this.fmt.format(risk)} · churned so far ${this.fmt.format(e.cumEvents)} · censored ${this.fmt.format(e.cumCensored)}` +
          (risk < this.settings.support.minAtRisk ? " · limited support" : "");
      }
      tip.style.display = "block";
      const cr = container.getBoundingClientRect();
      const tw = tip.offsetWidth, th = tip.offsetHeight;
      const kk = this.k; let lx = clientX - cr.left + 14 * kk; if (lx + tw > cr.width) lx = clientX - cr.left - tw - 14 * kk;
      let ly = clientY - cr.top + 10 * kk; if (ly + th > cr.height) ly = Math.max(0, cr.height - th);
      tip.style.left = `${Math.max(0, lx)}px`; tip.style.top = `${ly}px`;
    };
    overlay.addEventListener("mousemove", (e: MouseEvent) => show(e.clientX, e.clientY));
    overlay.addEventListener("mouseleave", () => { tip.style.display = "none"; guide.setAttribute("visibility", "hidden"); });
    overlay.addEventListener("click", () => { if (this.selected.size) { this.selected.clear(); this.applyFilter(); this.render(); } });
  }

  // ------------------------------------------------------------------ interaction
  private setMeasure(m: Measure) {
    this.settings.survival.measure = m;
    this.render();
    if (this.host.persistProperties) {
      this.host.persistProperties({ merge: [{ objectName: "survival", selector: null, properties: { measure: m } }] });
    }
  }

  private toggleCohort(c: Cohort, multi: boolean) {
    if (this.selected.has(c.key)) {
      if (multi) this.selected.delete(c.key); else if (this.selected.size > 1) { this.selected.clear(); this.selected.add(c.key); } else this.selected.clear();
    } else {
      if (!multi) this.selected.clear();
      this.selected.add(c.key);
    }
    this.applyFilter();
    this.render();
  }

  private groupTarget(): IFilterColumnTarget | null {
    const g = this.parsed && this.parsed.roles.group;
    if (!g || !g.queryName) return null;
    const i = g.queryName.indexOf(".");
    if (i <= 0) return null;
    return { table: g.queryName.slice(0, i), column: g.queryName.slice(i + 1) };
  }

  private applyFilter() {
    if (!this.host.applyJsonFilter) return;
    const target = this.groupTarget();
    const values = this.cohorts.filter(c => this.selected.has(c.key) && c.key !== BLANK).map(c => c.raw);
    if (!target || values.length === 0) {
      this.host.applyJsonFilter(null, "general", "filter", 1 /* FilterAction.remove */);
      return;
    }
    const filter = new BasicFilter(target, "In", values);
    this.host.applyJsonFilter(filter.toJSON(), "general", "filter", 0 /* FilterAction.merge */);
  }

  private readSelectionFromFilters(jsonFilters: any[]) {
    this.selected.clear();
    if (!jsonFilters || !jsonFilters.length) return;
    for (const f of jsonFilters) if (f && Array.isArray(f.values)) for (const v of f.values) this.selected.add(String(v));
  }
}

// ------------------------------------------------------------------ helpers
function el(tag: string, cls: string, parent: Element): HTMLElement {
  const e = document.createElement(tag); if (cls) e.className = cls; parent.appendChild(e); return e;
}
function svgEl(tag: string, parent: Element, attrs: Record<string, any>): SVGElement {
  const e = document.createElementNS(SVGNS, tag);
  for (const k of Object.keys(attrs)) if (attrs[k] !== undefined && attrs[k] !== "") e.setAttribute(k, String(attrs[k]));
  parent.appendChild(e); return e;
}
let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(t: string, px: number): number {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return t.length * px * 0.55;
  measureCtx.font = `${px}px "Segoe UI", wf_segoe-ui_normal, Arial, sans-serif`;
  return measureCtx.measureText(t).width;
}
function truncate(t: string, maxW: number, px: number): string {
  if (textWidth(t, px) <= maxW) return t;
  let s = t; while (s.length > 1 && textWidth(s + "…", px) > maxW) s = s.slice(0, -1);
  return s + "…";
}
function scaleDash(d: string, k: number): string {
  return d ? d.split(" ").map(x => String(+x * Math.min(k, 2.2))).join(" ") : d;
}
function trimNum(v: number): string { return Number.isInteger(v) ? String(v) : (+v.toFixed(3)).toString(); }
function niceCeil(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function ticks(a: number, b: number, n: number): number[] {
  const span = b - a; const raw = span / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw) || 10 * p;
  const out: number[] = [];
  for (let v = Math.ceil(a / step - 1e-9) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
function timeStep(xMax: number, plotW: number, unit: string, integer: boolean): number {
  const target = Math.max(2, Math.floor(plotW / 55));
  const raw = xMax / target;
  const cands = unit === "months" ? [1, 2, 3, 6, 12, 24, 36, 60, 120]
    : unit === "days" ? [1, 7, 14, 30, 60, 90, 180, 365, 730]
      : unit === "weeks" ? [1, 2, 4, 13, 26, 52, 104] : [];
  const c = cands.find(s => s >= raw);
  if (c) return c;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const s = [1, 2, 5, 10].map(m => m * p).find(x => x >= raw) || 10 * p;
  return integer ? Math.max(1, Math.round(s)) : s;
}
