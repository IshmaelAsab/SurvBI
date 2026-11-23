// Renders several instances of the visual on a mock 1920x1080 report page (like a real multi-visual page)
// and screenshots the page, plus each tile. Usage: node tests/page_harness.mjs [outdir]
import { chromium } from "playwright";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
const out = process.argv[2] || "tests/screens"; mkdirSync(out, { recursive: true });
const dist = readdirSync("dist").find(f => f.endsWith(".pbiviz"));
const res = JSON.parse(execFileSync("unzip", ["-p", `dist/${dist}`, "resources/*.pbiviz.json"]).toString());
const counts = JSON.parse(readFileSync("tests/fixtures/telecom_contract_tenure_counts.json", "utf8"));
let id = 1; const rows = [];
for (const r of counts) for (let i = 0; i < r.n; i++) rows.push([id++, r.t, r.churn, r.contract]);
const layouts = {
  "page-full":   [{ x: 10, y: 10, w: 1900, h: 1060 }],
  "page-mixed":  [{ x: 10, y: 10, w: 1180, h: 650 }, { x: 1200, y: 10, w: 710, h: 420 }, { x: 1200, y: 440, w: 710, h: 220 }, { x: 10, y: 670, w: 620, h: 400 }, { x: 640, y: 670, w: 460, h: 400 }, { x: 1110, y: 670, w: 800, h: 400 }],
};
const browser = await chromium.launch();
const errors = [];
for (const [name, tiles] of Object.entries(layouts)) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on("pageerror", e => errors.push(String(e)));
  const divs = tiles.map((t, i) => `<div id="v${i}" style="position:absolute;left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px;border:1px solid #ddd;background:#fff"></div>`).join("");
  await page.setContent(`<html><head><style>${res.content.css}</style></head><body style="margin:0;background:#EAEAEA">${divs}</body></html>`);
  await page.evaluate(({ js, guid, rows, tiles }) => {
    window.powerbi = { visuals: { plugins: {} } }; (0, eval)(js);
    const plugin = window.powerbi.visuals.plugins[guid];
    const pal = ["#118DFF", "#12239E", "#E66C37"]; const asg = {};
    const cols = [
      { displayName: "customer_id", queryName: "t.customer_id", roles: { id: true } },
      { displayName: "tenure_in_months", queryName: "t.tenure_in_months", roles: { time: true } },
      { displayName: "churn_label", queryName: "t.churn_label", roles: { event: true } },
      { displayName: "contract", queryName: "t.contract", roles: { group: true } }];
    tiles.forEach((t, i) => {
      const host = { locale: "en-US", colorPalette: { isHighContrast: false, getColor: k => ({ value: asg[k] || (asg[k] = pal[Object.keys(asg).length % 3]) }) },
        createSelectionManager: () => ({}), eventService: {}, fetchMoreData: () => false, persistProperties() {}, applyJsonFilter() {} };
      const v = plugin.create({ element: document.getElementById("v" + i), host });
      v.update({ viewport: { width: t.w, height: t.h }, type: 2, jsonFilters: [],
        dataViews: [{ metadata: { columns: cols, objects: i === 2 ? { survival: { measure: "F" } } : i === 4 ? { survival: { measure: "H" } } : {} }, table: { columns: cols, rows } }] });
    });
  }, { js: res.content.js, guid: res.visual.guid, rows, tiles });
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${out}/${name}.png` });
  await page.close();
}
console.log("errors:", errors.length ? errors : "none");
await browser.close();
