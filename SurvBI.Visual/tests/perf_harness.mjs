// Performance: time from update() call to completed DOM for synthetic customer tables.
// N rows, G cohorts, integer (72 distinct months) or continuous (M ~ N distinct) times.
// Usage: node tests/perf_harness.mjs <out.json>
import { chromium } from "playwright";
import { readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const out = process.argv[2];
const dist = readdirSync("dist").find(f => f.endsWith(".pbiviz"));
const res = JSON.parse(execFileSync("unzip", ["-p", `dist/${dist}`, "resources/*.pbiviz.json"]).toString());
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
await page.setContent(`<html><head><style>${res.content.css}</style></head><body style="margin:0"><div id="v" style="position:relative;width:1200px;height:700px"></div></body></html>`);
await page.evaluate(({ js, guid }) => {
  window.powerbi = { visuals: { plugins: {} } }; (0, eval)(js);
  const host = { locale: "en-US", colorPalette: { isHighContrast: false, getColor: () => ({ value: "#118DFF" }) }, createSelectionManager: () => ({}),
    eventService: {}, fetchMoreData: () => false, persistProperties() {}, applyJsonFilter() {} };
  window.__v = window.powerbi.visuals.plugins[guid].create({ element: document.getElementById("v"), host });
  window.__run = (N, G, integer, entry, seed) => {
    let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
    const rows = new Array(N);
    for (let i = 0; i < N; i++) {
      const g = Math.floor(rnd() * G); const T = 20 * (1 + g / G) * Math.pow(-Math.log(rnd()), 1.25); const C = 72 * rnd();
      let x = Math.min(T, C); if (integer) x = Math.max(1, Math.ceil(x));
      const r = [i, x, T <= C ? "Yes" : "No", "Cohort " + g];
      if (entry) r.splice(3, 0, Math.max(0, x - 3));
      rows[i] = r;
    }
    const cols = [{ displayName: "id", queryName: "t.id", roles: { id: true } }, { displayName: "tenure_months", queryName: "t.t", roles: { time: true } },
      { displayName: "churn", queryName: "t.c", roles: { event: true } }, { displayName: "g", queryName: "t.g", roles: { group: true } }];
    if (entry) cols.splice(3, 0, { displayName: "entry", queryName: "t.e", roles: { entry: true } });
    const opts = { viewport: { width: 1200, height: 700 }, type: 2, jsonFilters: [], dataViews: [{ metadata: { columns: cols, objects: {} }, table: { columns: cols, rows } }] };
    const t0 = performance.now(); window.__v.update(opts); document.body.offsetHeight; const t1 = performance.now();
    return t1 - t0;
  };
}, { js: res.content.js, guid: res.visual.guid });
const results = [];
for (const N of [1000, 10000, 100000, 1000000]) for (const G of [2, 8]) for (const integer of [true, false]) for (const entry of [false, true]) {
  if (N === 1000000 && !integer && entry) continue;
  const reps = N >= 1000000 ? 3 : 7; const times = [];
  await page.evaluate(([N, G, integer, entry]) => window.__run(N, G, integer, entry, 1), [Math.min(N, 1000), G, integer, entry]); // warm-up
  for (let r = 0; r < reps; r++) times.push(await page.evaluate(([N, G, integer, entry, seed]) => window.__run(N, G, integer, entry, seed), [N, G, integer, entry, 11 + r]));
  times.sort((a, b) => a - b);
  const row = { N, G, times: integer ? "integer (72 months)" : "continuous", entry, reps, median_ms: times[Math.floor(reps / 2)], min_ms: times[0], max_ms: times[reps - 1] };
  results.push(row); console.log(JSON.stringify(row));
}
const ua = await page.evaluate(() => navigator.userAgent);
writeFileSync(out, JSON.stringify({ userAgent: ua, cpus: (await import("node:os")).cpus().length, cpuModel: (await import("node:os")).cpus()[0].model, results }, null, 1));
await browser.close();
