// Lifecycle and fail-closed behaviour against a mock host: each scenario has an expected outcome.
// Usage: node tests/lifecycle_check.mjs <out.json>
import { chromium } from "playwright";
import { readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const dist = readdirSync("dist").find(f => f.endsWith(".pbiviz"));
const res = JSON.parse(execFileSync("unzip", ["-p", `dist/${dist}`, "resources/*.pbiviz.json"]).toString());
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1500, height: 850 } });
const errors = []; page.on("pageerror", e => errors.push(String(e)));
await page.setContent(`<html><head><style>${res.content.css}</style></head><body style="margin:0"><div id="v" style="position:relative;width:1500px;height:850px"></div></body></html>`);
await page.evaluate(({ js, guid }) => {
  window.powerbi = { visuals: { plugins: {} } }; (0, eval)(js);
  window.__calls = []; window.__fetch = false;
  const host = { locale: "en-US", colorPalette: { isHighContrast: false, getColor: () => ({ value: "#118DFF" }) }, createSelectionManager: () => ({ showContextMenu() {} }),
    eventService: { renderingStarted() {}, renderingFinished() { window.__calls.push(["finished"]); }, renderingFailed(o, e) { window.__calls.push(["failed", e]); } },
    fetchMoreData: (agg) => { window.__calls.push(["fetchMoreData", agg]); return window.__fetch; },
    persistProperties: (p) => window.__calls.push(["persist", p]), applyJsonFilter: (...a) => window.__calls.push(["filter", a]) };
  window.__v = window.powerbi.visuals.plugins[guid].create({ element: document.getElementById("v"), host });
  const C = { id: { displayName: "id", queryName: "t.id", roles: { id: true } }, time: { displayName: "tenure_months", queryName: "t.t", roles: { time: true } },
    event: { displayName: "churn", queryName: "t.c", roles: { event: true } }, entry: { displayName: "entry", queryName: "t.e", roles: { entry: true } },
    group: { displayName: "contract", queryName: "t.g", roles: { group: true } } };
  window.__mk = (roles, rows, extra = {}) => ({ viewport: { width: 1500, height: 850 }, type: 2, jsonFilters: extra.jsonFilters || [],
    dataViews: [{ metadata: { columns: roles.map(r => C[r]), objects: extra.objects || {}, segment: extra.segment }, table: { columns: roles.map(r => typeof r === "string" ? C[r] : r), rows } }] });
  window.__text = () => document.getElementById("v").innerText + " " + [...document.querySelectorAll("[title]")].map(e => e.getAttribute("title")).join(" ");
}, { js: res.content.js, guid: res.visual.guid });

const base = [];
for (let i = 0; i < 400; i++) base.push([i, 1 + (i * 7) % 60, i % 3 === 0 ? "Yes" : "No", ["A", "B"][i % 2]]);
const run = (fn, arg) => page.evaluate(fn, arg);
const scenarios = [
  ["Required field missing", "landing page lists the missing field; no estimate", async () => { await run(b => { window.__v.update(window.__mk(["time", "event"], b.map(r => [r[1], r[2]]))); }, base); const t = await run(() => window.__text()); return /Add these fields/.test(t) && /Customer ID/.test(t); }],
  ["More data segments pending", "requests the next segment (aggregate mode); shows loading, no estimate", async () => { await run(b => { window.__fetch = true; window.__calls = []; window.__v.update(window.__mk(["id", "time", "event", "group"], b, { segment: {} })); }, base); const c = await run(() => window.__calls); const t = await run(() => window.__text()); return c.some(x => x[0] === "fetchMoreData" && x[1] === true) && /Loading all customers/.test(t) && !/Number at risk/.test(t); }],
  ["Host refuses further segments", "error state; estimates suppressed", async () => { await run(b => { window.__fetch = false; window.__v.update(window.__mk(["id", "time", "event", "group"], b, { segment: {} })); }, base); const t = await run(() => window.__text()); return /Not all rows could be loaded/.test(t) && !/Number at risk/.test(t); }],
  ["Compare by = churn flag", "refusal; no curves", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", { displayName: "churn", queryName: "t.c", roles: { group: true } }], b.map(r => [r[0], r[1], r[2], r[2]]))); }, base); const t = await run(() => window.__text()); return /cannot be the churn flag/.test(t); }],
  ["Selection restricted to churners", "curves drawn with an outcome-selection warning", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b.filter(r => r[2] === "Yes"))); }, base); return /Every customer in the selection churned/.test(await run(() => window.__text())); }],
  ["No churn events", "warning: survival stays at 100%", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b.map(r => [r[0], r[1], "No", r[3]]))); }, base); return /No churn events/.test(await run(() => window.__text())); }],
  ["Unrecognised churn codes", "rows excluded and counted, examples shown", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b.map((r, i) => i < 5 ? [r[0], r[1], "Maybe", r[3]] : r))); }, base); return /5 rows excluded: churn value not recognised \("maybe"\)|5 rows excluded: churn value not recognised \("Maybe"\)/.test(await run(() => window.__text())); }],
  ["Invalid tenure (negative/blank)", "rows excluded and counted", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b.map((r, i) => i < 3 ? [r[0], i ? -1 : null, r[2], r[3]] : r))); }, base); return /3 rows excluded: tenure/.test(await run(() => window.__text())); }],
  ["Duplicate customer IDs", "warning with count", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b.map((r, i) => i < 10 ? [0, r[1], r[2], r[3]] : r))); }, base); return /duplicate Customer IDs/.test(await run(() => window.__text())); }],
  ["Entry not earlier than tenure", "rows excluded and counted", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "entry", "group"], b.map((r, i) => [r[0], r[1], r[2], i < 4 ? r[1] : Math.max(0, r[1] - 3), r[3]]))); }, base); return /4 rows excluded: entry time/.test(await run(() => window.__text())); }],
  ["Empty selection", "error state, no curves", async () => { await run(() => { window.__v.update(window.__mk(["id", "time", "event", "group"], [])); }); return /No valid customers/.test(await run(() => window.__text())); }],
  ["Rapid successive updates", "only the last population is displayed", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b)); window.__v.update(window.__mk(["id", "time", "event", "group"], b.slice(0, 123))); }, base); return /\b123 customers\b/.test(await run(() => window.__text())); }],
  ["Legend click (cohort selection)", "basic JSON filter on the cohort column; merge action", async () => { await run(b => { window.__calls = []; window.__v.update(window.__mk(["id", "time", "event", "group"], b)); document.querySelector(".ts-legend-item").click(); }, base); const c = await run(() => window.__calls); const f = c.find(x => x[0] === "filter"); return f && f[1][0].target.table === "t" && f[1][0].target.column === "g" && f[1][0].values[0] === "A" && f[1][3] === 0; }],
  ["Selection restored from host filter state", "selected cohort emphasised after reload", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b, { jsonFilters: [{ values: ["B"] }] })); }, base); return await run(() => document.querySelectorAll(".ts-legend-item.ts-dim").length === 1 && document.querySelectorAll('.ts-legend-item[aria-pressed="true"]').length === 1); }],
  ["Tab switch", "display measure persisted as a visual property", async () => { await run(b => { window.__calls = []; window.__v.update(window.__mk(["id", "time", "event", "group"], b)); document.querySelectorAll(".ts-tab")[2].click(); }, base); const c = await run(() => window.__calls); return c.some(x => x[0] === "persist" && x[1].merge[0].properties.measure === "H"); }],
  ["Landmark setting", "estimates conditional on tenure > s0; earlier exits excluded and disclosed", async () => { await run(b => { window.__v.update(window.__mk(["id", "time", "event", "group"], b, { objects: { support: { landmark: 12 } } })); }, base); return /conditional on tenure > 12/.test(await run(() => window.__text())); }],
];
const out = [];
for (const [name, expected, fn] of scenarios) {
  let pass = false; try { pass = !!(await fn()); } catch (e) { pass = false; errors.push(name + ": " + e); }
  out.push({ scenario: name, expected, pass }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
}
writeFileSync(process.argv[2], JSON.stringify({ results: out, pageErrors: errors }, null, 1));
console.log(`${out.filter(r => r.pass).length}/${out.length} scenarios passed; page errors: ${errors.length}`);
await browser.close();
