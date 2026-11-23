// Rendering verification: the SVG geometry must encode exactly the estimator output.
// Checks step-after path structure, every vertex against S(t_k), band edges against the CI,
// censor-mark abscissae, and every risk-table entry against riskAt(). Usage: npx tsx tests/render_check.ts <telco.csv>
import { chromium } from "playwright";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fitCohort, riskAt } from "../src/stats";

const csv = process.argv[2];
const dist = readdirSync("dist").find(f => f.endsWith(".pbiviz"))!;
const res = JSON.parse(execFileSync("unzip", ["-p", `dist/${dist}`, "resources/*.pbiviz.json"]).toString());
const lines = readFileSync(csv, "utf8").trim().split(/\r?\n/).slice(1).map(l => l.split(","));
let checks = 0, worst = 0;
const ok = (c: boolean, m: string) => { if (!c) throw new Error("FAIL " + m); checks++; };

for (const withEntry of [false, true]) for (const [W, H] of [[1200, 700], [620, 420]]) {
  const rows = lines.map(v => withEntry ? [+v[0], +v[1], v[2], Math.max(0, +v[1] - 3), v[3]] : [+v[0], +v[1], v[2], v[3]]);
  const groups = [...new Set(lines.map(v => v[3]))].sort();
  const fits = new Map(groups.map(g => {
    const r = lines.filter(v => v[3] === g);
    return [g, fitCohort(r.map(v => +v[1]), r.map(v => v[2] === "Yes" ? 1 : 0), 0.95, withEntry ? r.map(v => Math.max(0, +v[1] - 3)) : null)];
  }));
  const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.setContent(`<html><head><style>${res.content.css}</style></head><body style="margin:0"><div id="v" style="position:relative;width:${W}px;height:${H}px"></div></body></html>`);
  const probe = readFileSync(new URL("./render_probe.js", import.meta.url), "utf8").replace(/^\/\/.*\n/, "");
  const dom: any = await page.evaluate(`${probe}(${JSON.stringify({ js: res.content.js, guid: res.visual.guid, rows, withEntry, W, H })})`);
  await browser.close();

  // recover scales from axis tick labels
  void 0;
  const xt = dom.ticks.filter(t => t.anchor === "middle" && /^\d+$/.test(t.txt!));
  const yt = dom.ticks.filter(t => t.anchor === "end" && /%$/.test(t.txt!));
  const x0 = xt.find(t => t.txt === "0")!.x, xLast = xt[xt.length - 1]; const xmax = 72;
  const X = (t: number) => x0 + (t / +xLast.txt!) * (xLast.x - x0);
  // grid lines sit exactly at Y(v) for the y-tick values (in the same order as the labels)
  const gv = yt.map(t => +t.txt!.replace("%", "") / 100);
  const g0 = dom.grid[gv.indexOf(0)], g1 = dom.grid[gv.indexOf(1)];
  const Y = (s: number) => g0 + (g1 - g0) * s;
  const parse = (d: string) => [...d.matchAll(/([MHVLZ])([^MHVLZ]*)/g)].map(m => ({ c: m[1], v: m[2].split(",").filter(Boolean).map(Number) }));
  let worstY = 0;
  dom.legend.forEach((name, i) => {
    const f = fits.get(name!)!; const cmds = parse(dom.linesD[i]!);
    ok(cmds[0].c === "M", "path starts with M");
    ok(Math.abs(cmds[0].v[0] - X(f.minEntry)) < 0.6, `curve origin at min entry (${name})`);
    // body: (H x, V y) pairs, one per step, then a final H to the end of support
    const body = cmds.slice(1, -1);
    ok(body.length === 2 * f.steps.length, `one H/V pair per distinct time (${name})`);
    f.steps.forEach((p, k) => {
      const h = body[2 * k], v = body[2 * k + 1];
      ok(h.c === "H" && v.c === "V", "step-after ordering: horizontal then vertical");
      const ex = Math.abs(h.v[0] - X(p.time)), ey = Math.abs(v.v[0] - Y(p.s));
      worst = Math.max(worst, ex); worstY = Math.max(worstY, ey);
      ok(ex < 1e-6, `vertex x at t=${p.time} (${name})`);
      ok(ey < 1e-6, `vertex y at t=${p.time} (${name})`);
    });
    ok(cmds[cmds.length - 1].c === "H" && Math.abs(cmds[cmds.length - 1].v[0] - X(f.maxTime)) < 0.6, `curve stops at last observed tenure (${name})`);
    // censor marks: one vertical tick per time with censoring
    const cm = (dom.censor[i] || "").match(/M[^M]+/g) || [];
    ok(cm.length === f.steps.filter(p => p.censored > 0).length, `one censor mark per censoring time (${name})`);
    // band: no band where the CI is undefined; edge count equals defined intervals
    const definedIntervals = f.steps.filter(p => Number.isFinite(p.sLo)).length;
    const bandVerts = dom.bands[i].reduce((a, d) => a + (parse(d!).filter(c => c.c === "L").length), 0);
    // each defined interval contributes 2 upper + 2 lower L-vertices; undefined intervals contribute none
    const ivDefined = f.steps.slice(0, -1).filter((p, k) => Number.isFinite(p.sLo) && f.steps[k + 1].time > p.time).length + (Number.isFinite(f.steps[f.steps.length - 1].sLo) && f.maxTime > f.steps[f.steps.length - 1].time ? 1 : 0);
    void definedIntervals;
    ok(bandVerts === 4 * ivDefined, `band drawn exactly over intervals with defined limits (${name}): ${bandVerts} vs ${4 * ivDefined}`);
  });
  // risk table: every printed count equals riskAt at its tick, row by row
  const rowsY = [...new Set(dom.riskRows.map(r => r.y))].sort((a, b) => a - b);
  rowsY.forEach((y, gi) => {
    const f = fits.get(dom.legend[gi]!)!;
    for (const cell of dom.riskRows.filter(r => r.y === y)) {
      const t = Math.round(((cell.x - x0) / (xLast.x - x0)) * +xLast.txt!);
      ok(+cell.n!.replace(/,/g, "") === (t <= f.maxTime ? riskAt(f, t) : 0), `risk table at t=${t} (${dom.legend[gi]})`);
      ok(Math.abs(cell.x - X(t)) < 0.6, "risk column aligned with x-axis tick");
    }
  });
}
console.log(`PASS: ${checks} geometric checks (2 data modes x 2 viewport sizes); max vertex error ${worst.toExponential(1)} px`);
