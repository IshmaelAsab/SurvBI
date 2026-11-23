// Deterministic golden-fixture tests for src/stats.ts. Run: npx tsx tests/stats.test.ts
import { readFileSync } from "node:fs";
import { fitCohort, riskAt, evaluateAt, logRank, normInv, chi2Sf, lowSupportFrom } from "../src/stats";

let passed = 0;
function ok(cond: boolean, msg: string) { if (!cond) throw new Error("FAIL: " + msg); passed++; }
function close(a: number, b: number, msg: string, tol = 1e-10) { ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); }
function throws(f: () => void, msg: string) { let t = false; try { f(); } catch { t = true; } ok(t, msg); }

type Row = { episode_id: string; cohort_key: string; duration: number; event_observed: number };
const rows: Row[] = JSON.parse(readFileSync(new URL("./fixtures/toy-episodes.json", import.meta.url), "utf8"));
const by = (k: string) => rows.filter(r => r.cohort_key === k);
const fit = (k: string) => { const r = by(k); return fitCohort(r.map(x => x.duration), r.map(x => x.event_observed)); };

// --- golden expectations from the reference oracle fixtures (tests/oracle)
const expected: Record<string, [number, number]> = { A: [0.375, 0.75], B: [1, 0], C: [0, 1.5], D: [0.5, 0.5] };
for (const [k, [s, h]] of Object.entries(expected)) {
  const f = fit(k); const last = f.steps[f.steps.length - 1];
  close(last.s, s, `final S ${k}`); close(last.h, h, `final NA H ${k}`);
  let ps = 1, ph = 0;
  for (const p of f.steps) {
    ok(p.s <= ps + 1e-15 && p.s >= 0, `S monotone ${k}`); ok(p.h >= ph, `H monotone ${k}`);
    if (p.s > 0 && p.s < 1) {
      ok(p.sLo <= p.s + 1e-12 && p.s <= p.sHi + 1e-12, `CI brackets S ${k}`);
      ok(p.sLo >= 0 && p.sHi <= 1, `CI in [0,1] ${k}`);
    } else ok(Number.isNaN(p.sLo) && Number.isNaN(p.sHi), `CI unavailable at boundary ${k}`);
    if (p.h > 0) ok(p.hLo <= p.h + 1e-12 && p.h <= p.hHi + 1e-12, `CI brackets H ${k}`);
    else ok(Number.isNaN(p.hLo), `H CI unavailable at H=0 ${k}`);
    ps = p.s; ph = p.h;
  }
}
const A = fit("A");
ok(JSON.stringify([0, 2, 3, 4, 5].map(t => riskAt(A, t))) === "[4,4,3,2,0]", "risk ticks A");
close(evaluateAt(A, 2)!.s, 0.75, "S(2) A"); close(evaluateAt(A, 3)!.s, 0.75, "S(3) A (censor only)");
close(evaluateAt(A, 3.99)!.s, 0.75, "right-continuous before 4"); close(evaluateAt(A, 4)!.s, 0.375, "S(4) A");
close(evaluateAt(A, 1)!.s, 1, "S before first event");
ok(evaluateAt(A, 4.01) === null, "no extrapolation beyond support");
ok(A.steps[1].nRisk === 3 && A.steps[1].events === 0 && A.steps[1].censored === 1, "censor-only step at 3");
ok(A.steps[2].nRisk === 2 && A.steps[2].events === 1 && A.steps[2].censored === 1, "tied event+censor at 4, censor in risk set");
ok(A.median === 4, "median A = 4"); ok(fit("B").median === null, "median B not reached");
ok(fit("D").median === 0, "median D = 0 (zero-time event)");
// Cohort B: all censored -> S = 1, log-log CI undefined (reported unavailable)
for (const p of fit("B").steps) ok(p.s === 1 && Number.isNaN(p.sLo) && Number.isNaN(p.sHi) && p.h === 0, "all-censored B");
// Cohort C: exhausted by event at t=3 -> S = 0, CI unavailable; median still reached
const lastC = fit("C").steps.at(-1)!; ok(lastC.s === 0 && Number.isNaN(lastC.sLo) && Number.isNaN(lastC.sHi), "exhausted C");
ok(fit("C").median !== null && fit("C").medianHi !== null, "median limits reached at exhaustion");

// Greenwood log-log by hand for A at t=2: S=.75, G = 1/(4*3) = 1/12
{
  const z = normInv(0.975), S = 0.75, G = 1 / 12;
  const se = Math.sqrt(G) / Math.abs(Math.log(S)), th = Math.log(-Math.log(S));
  close(A.steps[0].sLo, Math.exp(-Math.exp(th + z * se)), "log-log lower A t=2");
  close(A.steps[0].sHi, Math.exp(-Math.exp(th - z * se)), "log-log upper A t=2");
}

// Row-order invariance
{
  const r = by("A").slice().reverse(); const f2 = fitCohort(r.map(x => x.duration), r.map(x => x.event_observed));
  ok(JSON.stringify(f2.steps) === JSON.stringify(A.steps), "row-order invariance");
}
// Empty input
{ const e = fitCohort([], []); ok(e.n === 0 && e.steps.length === 0 && evaluateAt(e, 0) === null, "empty cohort"); }
// Invalid inputs rejected
throws(() => fitCohort([-1], [1]), "negative time rejected");
throws(() => fitCohort([NaN], [1]), "NaN time rejected");
throws(() => fitCohort([1], [2]), "event code 2 rejected");
throws(() => fitCohort([1, 2], [1]), "length mismatch rejected");

// normInv / chi2 sanity against well-known constants
close(normInv(0.975), 1.959963984540054, "z 0.975", 1e-12);
close(normInv(0.995), 2.5758293035489, "z 0.995", 1e-12);
close(chi2Sf(3.841458820694124, 1), 0.05, "chi2 crit df1", 1e-9);
close(chi2Sf(5.991464547107979, 2), 0.05, "chi2 crit df2", 1e-9);
close(chi2Sf(100, 3) / 1.5541594313896026e-21, 1, "chi2 tail df3 (rel)", 1e-6);

// Log-rank: identical groups -> chi2 = 0
{
  const g = { times: [1, 2, 3, 4], events: [1, 0, 1, 1] };
  const r = logRank([g, g])!; close(r.chi2, 0, "logrank identical"); close(r.p, 1, "logrank p identical");
}
// Low-support start
{ const f = fitCohort([1, 2, 3, 4, 5, 6], [1, 0, 1, 0, 1, 0]); ok(lowSupportFrom(f, 3) === 4, "low support from 4"); ok(lowSupportFrom(f, 10) === 0, "n<thr"); }

// ---- Delayed entry (left truncation), hand-calculated
{
  const L = [0, 1, 0, 2, 3], X = [2, 3, 4, 5, 6], D = [1, 0, 1, 1, 0];
  const f = fitCohort(X, D, 0.95, L);
  const at = (t: number) => f.steps.find(q => q.time === t)!;
  ok(at(2).nRisk === 3 && at(3).nRisk === 3 && at(4).nRisk === 3 && at(5).nRisk === 2 && at(6).nRisk === 1, "delayed-entry risk sets");
  close(at(2).s, 2 / 3, "LT S(2)"); close(at(4).s, 4 / 9, "LT S(4)"); close(at(5).s, 2 / 9, "LT S(5)");
  close(at(6).h, 1 / 3 + 1 / 3 + 1 / 2, "LT NA H(6)");
  ok(JSON.stringify([1, 2, 3, 4, 5, 6, 7].map(t => riskAt(f, t))) === "[2,3,3,3,2,1,0]", "LT risk ticks");
  const G = 1 / (3 * 2) + 1 / (3 * 2), S4 = 4 / 9, zz = normInv(0.975);
  const se = Math.sqrt(G) / Math.abs(Math.log(S4)), th = Math.log(-Math.log(S4));
  close(at(4).sLo, Math.exp(-Math.exp(th + zz * se)), "LT log-log lower S(4)");
  // zero entries reproduce the origin-observed fit
  const r = by("A"); const f0 = fitCohort(r.map(x => x.duration), r.map(x => x.event_observed));
  const f1 = fitCohort(r.map(x => x.duration), r.map(x => x.event_observed), 0.95, r.map(() => 0));
  ok(JSON.stringify(f0.steps) === JSON.stringify(f1.steps), "entry = 0 equals origin-observed");
  throws(() => fitCohort([2], [1], 0.95, [2]), "entry >= exit rejected");
  throws(() => fitCohort([2], [1], 0.95, [-1]), "negative entry rejected");
  const g = { times: X, events: D, entries: L };
  close(logRank([g, g])!.chi2, 0, "LT log-rank identical groups");
  // non-monotone risk under delayed entry: tail rule uses the trailing run only
  ok(lowSupportFrom(f, 3) === 4, "LT low-support start");
}
// ---- Identifiability under delayed entry
{
  const gap = fitCohort([2, 8], [1, 1], 0.95, [0, 5]);
  ok(gap.riskGap === 2, "risk set empties after t=2 before the entry at 5 -> gap flagged");
  const nogap = fitCohort([2, 3, 4, 5, 6], [1, 0, 1, 1, 0], 0.95, [0, 1, 0, 2, 3]);
  ok(nogap.riskGap === null, "no gap when the risk set never empties");
  const late = fitCohort([6, 7], [1, 0], 0.95, [3, 4]);
  ok(late.minEntry === 3 && evaluateAt(late, 2) === null && evaluateAt(late, 3) !== null, "conditional on T > min entry");
  ok(fitCohort([1, 2], [1, 0]).minEntry === 0 && fitCohort([1, 2], [1, 0]).riskGap === null, "origin-observed defaults");
}

console.log(`PASS: ${passed} assertions (golden fixtures, CI geometry, boundaries, invariance, invalid input, distributions, log-rank)`);
