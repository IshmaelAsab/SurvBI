// Monte Carlo study of the visual's estimator against a known truth.
// T ~ Weibull(shape 0.8, scale 24 months): S(t) = exp(-(t/24)^0.8), decreasing hazard (typical churn).
// Usage: npx tsx tests/simulation.ts <out.json> [reps]
import { writeFileSync } from "node:fs";
import { fitCohort, logRank, evaluateAt } from "../src/stats";

const out = process.argv[2]; const R = +(process.argv[3] || 2000);
let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; };
const K = 0.8, LAM = 24;
const S = (t: number) => Math.exp(-Math.pow(t / LAM, K));
const draw = () => LAM * Math.pow(-Math.log(rnd()), 1 / K);
const MED = LAM * Math.pow(Math.log(2), 1 / K);
const T_EVAL = [6, 12, 24];

type Scn = { name: string; censor: () => number; trunc: boolean };
const scen: Scn[] = [
  { name: "A: right-censored, light (C ~ U(0,120))", censor: () => 120 * rnd(), trunc: false },
  { name: "B: right-censored, heavy (C ~ U(0,30))", censor: () => 30 * rnd(), trunc: false },
  { name: "C: delayed entry (A ~ U(0,36), C = A + U(0,24))", censor: () => 24 * rnd(), trunc: true },
];

function sampleOne(sc: Scn, n: number) {
  const X: number[] = [], D: number[] = [], L: number[] = [];
  let censored = 0;
  while (X.length < n) {
    const T = draw();
    if (sc.trunc) {
      const A = 36 * rnd(); if (T <= A) continue;            // left truncation: only T > A observed
      const C = A + sc.censor(); X.push(Math.min(T, C)); D.push(T <= C ? 1 : 0); L.push(A);
    } else { const C = sc.censor(); X.push(Math.min(T, C)); D.push(T <= C ? 1 : 0); L.push(0); }
    if (D[D.length - 1] === 0) censored++;
  }
  return { X, D, L, cens: censored / n };
}

const results: any[] = [];
for (const sc of scen) for (const n of [50, 200, 1000]) {
  const acc: any = { scenario: sc.name, n, reps: R, censFrac: 0, t: {} as any, median: { cover: 0, nr: 0 }, naive: {} as any, lrReject: 0, lrValid: 0 };
  for (const t of T_EVAL) { acc.t[t] = { sumS: 0, sumS2: 0, cover: 0, undefinedCI: 0, nonIdent: 0 }; acc.naive[t] = { sumS: 0 }; }
  const LM = 3; const lm: any = {}; for (const t of T_EVAL) lm[t] = { sum: 0, cover: 0, m: 0 };
  for (let r = 0; r < R; r++) {
    const d = sampleOne(sc, n); acc.censFrac += d.cens;
    const f = fitCohort(d.X, d.D, 0.95, sc.trunc ? d.L : null);
    for (const t of T_EVAL) {
      const e = evaluateAt(f, t); const a = acc.t[t];
      if (!e) { a.nonIdent++; continue; }
      a.sumS += e.s; a.sumS2 += e.s * e.s;
      if (Number.isNaN(e.sLo)) a.undefinedCI++;
      else if (e.sLo <= S(t) && S(t) <= e.sHi) a.cover++;
      if (sc.trunc) { const nv = evaluateAt(fitCohort(d.X, d.D), t); acc.naive[t].sumS += nv ? nv.s : NaN; }
    }
    if (sc.trunc) {
      // landmark analysis: conditional survival S(t)/S(LM) from customers still at risk after LM
      const keep = d.X.map((x, i) => i).filter(i => d.X[i] > LM);
      const fl = fitCohort(keep.map(i => d.X[i]), keep.map(i => d.D[i]), 0.95, keep.map(i => Math.max(d.L[i], LM)));
      for (const t of T_EVAL) { const e = evaluateAt(fl, t); if (!e || Number.isNaN(e.sLo)) continue;
        const truth = S(t) / S(LM); lm[t].m++; lm[t].sum += e.s; if (e.sLo <= truth && truth <= e.sHi) lm[t].cover++; }
    }
    const lo = f.medianLo ?? Infinity, hi = f.medianHi ?? Infinity;
    if (f.median === null) acc.median.nr++;
    if (lo <= MED && MED <= hi) acc.median.cover++;
    // log-rank size: split into two random halves from the same distribution
    const idx = d.X.map((_, i) => i); const g1 = idx.filter(() => rnd() < 0.5); const s1 = new Set(g1); const g2 = idx.filter(i => !s1.has(i));
    const pick = (ii: number[]) => ({ times: ii.map(i => d.X[i]), events: ii.map(i => d.D[i]), entries: sc.trunc ? ii.map(i => d.L[i]) : null });
    const lr = logRank([pick(g1), pick(g2)]);
    if (lr) { acc.lrValid++; if (lr.p < 0.05) acc.lrReject++; }
  }
  const summary: any = { scenario: sc.name, n, reps: R, censFrac: acc.censFrac / R, points: [], median: {}, logrankSize: acc.lrReject / acc.lrValid };
  for (const t of T_EVAL) {
    const a = acc.t[t]; const m = R - a.nonIdent; const mean = a.sumS / m; const sd = Math.sqrt(a.sumS2 / m - mean * mean);
    summary.points.push({ t, trueS: S(t), bias: mean - S(t), sd, coverage: a.cover / (m - a.undefinedCI), undefinedCI: a.undefinedCI / R, nonIdent: a.nonIdent / R,
      naiveBias: sc.trunc ? acc.naive[t].sumS / R - S(t) : null });
  }
  if (sc.trunc) summary.landmark = T_EVAL.map(t => ({ t, landmark: LM, trueCond: S(t) / S(LM), bias: lm[t].sum / lm[t].m - S(t) / S(LM), coverage: lm[t].cover / lm[t].m }));
  summary.median = { trueMedian: MED, coverage: acc.median.cover / R, notReached: acc.median.nr / R };
  results.push(summary);
  console.log(sc.name, n, summary.points.map((p: any) => `t${p.t}: bias=${p.bias.toFixed(4)} cov=${p.coverage.toFixed(3)}${p.naiveBias !== null ? ` naive=${p.naiveBias.toFixed(3)}` : ""}`).join(" | "), `${summary.landmark ? 'LM cov=' + summary.landmark.map((x: any) => x.coverage.toFixed(3)).join('/') + ' ' : ''}medCov=${summary.median.coverage.toFixed(3)} LRsize=${summary.logrankSize.toFixed(3)} cens=${summary.censFrac.toFixed(2)}`);
}
writeFileSync(out, JSON.stringify({ reps: R, truth: { shape: K, scale: LAM, median: MED }, results }, null, 1));
