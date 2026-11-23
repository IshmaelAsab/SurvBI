// Renders the delayed-entry and landmark views on the case-study CSV. Usage: node tests/lt_harness.mjs <telco.csv> <outdir>
import { chromium } from "playwright";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
const [csv, out] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const dist = readdirSync("dist").find(f => f.endsWith(".pbiviz"));
const res = JSON.parse(execFileSync("unzip", ["-p", `dist/${dist}`, "resources/*.pbiviz.json"]).toString());
const lines = readFileSync(csv, "utf8").trim().split(/\r?\n/).slice(1).map(l => l.split(","));
const rows = lines.map(v => [+v[0], +v[1], v[2], Math.max(0, +v[1] - 3), v[3]]);
const browser = await chromium.launch(); const errors = [];
for (const [name, objects, withEntry] of [["lt-ordinary", {}, false], ["lt-delayed", {}, true], ["lt-landmark6", { support: { landmark: 6 } }, true]]) {
  const page = await browser.newPage({ viewport: { width: 940, height: 620 } });
  page.on("pageerror", e => errors.push(String(e)));
  await page.setContent(`<html><head><style>${res.content.css}</style></head><body style="margin:0;background:#fff"><div id="v" style="position:relative;width:940px;height:620px"></div></body></html>`);
  await page.evaluate(({ js, guid, rows, objects, withEntry }) => {
    window.powerbi = { visuals: { plugins: {} } }; (0, eval)(js);
    const pal = ["#118DFF", "#12239E", "#E66C37"]; const asg = {};
    const host = { locale: "en-US", colorPalette: { isHighContrast: false, getColor: k => ({ value: asg[k] || (asg[k] = pal[Object.keys(asg).length % 3]) }) },
      createSelectionManager: () => ({}), eventService: {}, fetchMoreData: () => false, persistProperties() {}, applyJsonFilter() {} };
    const cols = [{ displayName: "customer_id", queryName: "t.id", roles: { id: true } }, { displayName: "tenure_in_months", queryName: "t.t", roles: { time: true } },
      { displayName: "churn_label", queryName: "t.c", roles: { event: true } }, { displayName: "entry_months", queryName: "t.e", roles: { entry: true } }, { displayName: "contract", queryName: "t.g", roles: { group: true } }];
    const use = withEntry ? cols : cols.filter(c => !c.roles.entry);
    const r2 = withEntry ? rows : rows.map(r => [r[0], r[1], r[2], r[4]]);
    const v = window.powerbi.visuals.plugins[guid].create({ element: document.getElementById("v"), host });
    v.update({ viewport: { width: 940, height: 620 }, type: 2, jsonFilters: [], dataViews: [{ metadata: { columns: use, objects }, table: { columns: use, rows: r2 } }] });
  }, { js: res.content.js, guid: res.visual.guid, rows, objects, withEntry });
  await page.waitForTimeout(80); await page.screenshot({ path: `${out}/${name}.png` }); await page.close();
}
console.log("errors:", errors.length ? errors : "none"); await browser.close();
