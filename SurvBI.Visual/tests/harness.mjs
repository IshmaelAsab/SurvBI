// Headless render test with a mock Power BI host. Usage: node tests/harness.mjs [outdir]
import { chromium } from "playwright";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";

const out = process.argv[2] || "tests/screens";
mkdirSync(out, { recursive: true });
const dist = readdirSync("dist").find(f => f.endsWith(".pbiviz"));
const { execFileSync } = await import("node:child_process");
const res = JSON.parse(execFileSync("unzip", ["-p", `dist/${dist}`, "resources/*.pbiviz.json"]).toString());
const counts = JSON.parse(readFileSync("tests/fixtures/telecom_contract_tenure_counts.json", "utf8"));
let id = 1; const rows = [];
for (const r of counts) for (let i = 0; i < r.n; i++) rows.push([id++, r.t, r.churn, r.contract]);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
await page.setContent(`<html><head><style>${res.content.css}</style></head><body style="margin:0"><div id="host" style="position:relative;width:1000px;height:640px"></div></body></html>`);
await page.evaluate(({ js, guid, rows }) => {
  window.powerbi = { visuals: { plugins: {} } };
  (0, eval)(js);
  const plugin = window.powerbi.visuals.plugins[guid];
  const palette = ["#118DFF", "#12239E", "#E66C37", "#6B007B", "#E044A7"]; const assigned = {};
  window.__calls = [];
  const host = {
    locale: "en-US",
    colorPalette: { isHighContrast: false, getColor: k => ({ value: assigned[k] || (assigned[k] = palette[Object.keys(assigned).length % 5]) }) },
    createSelectionManager: () => ({ showContextMenu: () => {} }),
    eventService: { renderingStarted() {}, renderingFinished() { window.__finished = (window.__finished || 0) + 1; }, renderingFailed(o, e) { window.__failed = e; } },
    fetchMoreData: () => false,
    persistProperties: p => window.__calls.push(["persist", p]),
    applyJsonFilter: (...a) => window.__calls.push(["filter", a]),
  };
  const v = plugin.create({ element: document.getElementById("host"), host });
  const cols = [
    { displayName: "customer_id", queryName: "telecom_churn_model.customer_id", roles: { id: true } },
    { displayName: "tenure_in_months", queryName: "telecom_churn_model.tenure_in_months", roles: { time: true } },
    { displayName: "churn_label", queryName: "telecom_churn_model.churn_label", roles: { event: true } },
    { displayName: "contract", queryName: "telecom_churn_model.contract", roles: { group: true } },
  ];
  window.__v = v;
  window.__mk = (objects, opt = {}) => ({
    viewport: { width: 1000, height: 640 }, type: 2, jsonFilters: opt.jsonFilters || [],
    dataViews: [{ metadata: { columns: cols, objects, segment: opt.segment }, table: { columns: opt.cols || cols, rows: opt.rows || rows } }],
  });
  window.__rows = rows; window.__cols = cols;
}, { js: res.content.js, guid: res.visual.guid, rows });

async function shot(name, expr) {
  await page.evaluate(expr);
  await page.waitForTimeout(50);
  await page.screenshot({ path: `${out}/${name}.png` });
}
await shot("01-survival", () => window.__v.update(window.__mk({})));
// hover tooltip at ~24 months
const box = await page.locator(".ts-overlay").boundingBox();
await page.mouse.move(box.x + box.width * (24 / 72), box.y + box.height * 0.5);
await page.screenshot({ path: `${out}/02-tooltip.png` });
await page.mouse.move(0, 0);
await shot("03-churn", () => window.__v.update(window.__mk({ survival: { measure: "F" } })));
await shot("04-hazard", () => window.__v.update(window.__mk({ survival: { measure: "H" } })));
await shot("05-nogroup", () => window.__v.update(window.__mk({}, { cols: window.__cols.slice(0, 3), rows: window.__rows.map(r => r.slice(0, 3)) })));
await shot("06-landing", () => window.__v.update(window.__mk({}, { cols: window.__cols.slice(1, 3), rows: [] })));
await shot("07-onlychurned", () => window.__v.update(window.__mk({}, { rows: window.__rows.filter(r => r[2] === "Yes") })));
await shot("08-groupIsEvent", () => window.__v.update(window.__mk({}, { cols: [...window.__cols.slice(0, 3), { ...window.__cols[2], roles: { group: true } }], rows: window.__rows.map(r => [r[0], r[1], r[2], r[2]]) })));
await shot("09-incomplete", () => window.__v.update(window.__mk({}, { segment: {} })));
await shot("10-selected", () => window.__v.update(window.__mk({ survival: { zoomY: true } }, { jsonFilters: [{ values: ["Month-to-Month"] }] })));
await page.setViewportSize({ width: 420, height: 320 });
await page.evaluate(() => { const h = document.getElementById("host"); h.style.width = "420px"; h.style.height = "320px"; window.__v.update({ ...window.__mk({}), viewport: { width: 420, height: 320 } }); });
await page.screenshot({ path: `${out}/11-small.png` });
// click legend -> filter call
await page.setViewportSize({ width: 1000, height: 640 });
await page.evaluate(() => { const h = document.getElementById("host"); h.style.width = "1000px"; h.style.height = "640px"; window.__v.update(window.__mk({})); });
await page.locator(".ts-legend-item").first().click();
await page.locator(".ts-tab").nth(1).click();
const calls = await page.evaluate(() => JSON.stringify(window.__calls));
const fm = await page.evaluate(() => JSON.stringify(window.__v.getFormattingModel()).length);
console.log("calls:", calls);
console.log("formatting model bytes:", fm, "renderingFinished:", await page.evaluate(() => window.__finished), "failed:", await page.evaluate(() => window.__failed || null));
console.log("errors:", errors.length ? errors : "none");
await browser.close();
