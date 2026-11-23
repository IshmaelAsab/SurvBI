// Case study on the IBM Telco sample (7,043 customers) using the visual's estimator (src/stats.ts).
// Usage: npx tsx tests/case_study.ts <telco.csv> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { fitCohort, logRank, evaluateAt, riskAt, CohortFit } from "../src/stats";

const [csvPath, outPath] = process.argv.slice(2);
const lines = readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
const head = lines[0].split(",");
const rows = lines.slice(1).map(l => { const v = l.split(","); const o: any = {}; head.forEach((h, i) => o[h] = v[i]); return o; });
const vars: Record<string, string> = { contract: "Contract", offer: "Offer", inet: "Internet service", pay: "Payment method", senior: "Senior citizen", ref: "Referred a friend" };

// Entry under the single-quarter design: censored customers were present for the whole quarter
// (entry = X - 3); churners churned U months into the quarter, U unknown in (0, 3]: entry = X - U.
const entryOf = (x: number, churn: boolean, U: number) => Math.max(0, x - (churn ? U : 3));

function summarise(f: CohortFit) {
  const at = (t: number) => { const e = evaluateAt(f, t); return e ? { s: e.s, lo: e.sLo, hi: e.sHi, risk: riskAt(f, t) } : null; };
  return { n: f.n, events: f.events, s12: at(12), s24: at(24), s60: at(60), median: f.median, medianLo: f.medianLo, medianHi: f.medianHi,
    curve: f.steps.map(p => [p.time, p.s, p.sLo, p.sHi, p.nRisk, p.h]) };
}

function analyse(key: string, mode: "ordinary" | "delayed", U = 3) {
  const groups = new Map<string, { times: number[]; events: number[]; entries: number[] }>();
  for (const r of rows) {
    const g = r[key]; const x = +r.t; const ev = r.c === "Yes" ? 1 : 0;
    if (!groups.has(g)) groups.set(g, { times: [], events: [], entries: [] });
    const G = groups.get(g)!; G.times.push(x); G.events.push(ev); G.entries.push(entryOf(x, ev === 1, U));
  }
  const keys = [...groups.keys()].sort();
  const out: any = { variable: vars[key], mode, U, cohorts: {} };
  for (const k of keys) {
    const G = groups.get(k)!;
    out.cohorts[k] = summarise(fitCohort(G.times, G.events, 0.95, mode === "delayed" ? G.entries : null));
  }
  const lr = logRank(keys.map(k => { const G = groups.get(k)!; return { times: G.times, events: G.events, entries: mode === "delayed" ? G.entries : null }; }));
  out.logrank = lr ? { chi2: lr.chi2, df: lr.df, p: lr.p, O: lr.observed, E: lr.expected } : null;
  return out;
}

const results: any[] = [];
for (const k of Object.keys(vars)) { results.push(analyse(k, "ordinary")); results.push(analyse(k, "delayed", 3)); }
// sensitivity of the delayed-entry analysis to the unknown within-quarter churn time U
for (const U of [1, 2, 3]) results.push({ ...analyse("contract", "delayed", U), sensitivity: true });
// overall (no grouping)
const all = { times: rows.map(r => +r.t), events: rows.map(r => r.c === "Yes" ? 1 : 0) };
const allEntries = rows.map(r => entryOf(+r.t, r.c === "Yes", 3));
const overall = { ordinary: summarise(fitCohort(all.times, all.events)), delayed: summarise(fitCohort(all.times, all.events, 0.95, allEntries)) };
writeFileSync(outPath, JSON.stringify({ results, overall, n: rows.length, events: all.events.reduce((a, b) => a + b, 0) }));
console.log("ok", rows.length);
