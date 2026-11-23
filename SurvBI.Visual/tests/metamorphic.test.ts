// Metamorphic tests: relations that must hold without knowing the true answer.
// Run: npx tsx tests/metamorphic.test.ts   (seeded; prints a per-relation count)
import { fitCohort, logRank, evaluateAt } from "../src/stats";

let seed = 20261028;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const counts: Record<string, number> = {};
const ok = (cond: boolean, rel: string) => { if (!cond) throw new Error("FAIL " + rel); counts[rel] = (counts[rel] || 0) + 1; };
const near = (a: number, b: number, tol = 1e-12) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

function sample(n: number, trunc: boolean) {
  const X: number[] = [], D: number[] = [], L: number[] = [];
  while (X.length < n) {
    const T = Math.ceil(-Math.log(rnd()) * (5 + 30 * rnd()));
    const A = trunc ? Math.floor(rnd() * 20) : 0;
    if (trunc && T <= A) continue;
    const C = A + 1 + Math.floor(rnd() * 40);
    X.push(Math.min(T, C)); D.push(T <= C ? 1 : 0); L.push(A);
  }
  return { X, D, L };
}
const fit = (d: { X: number[]; D: number[]; L: number[] }, trunc: boolean) => fitCohort(d.X, d.D, 0.95, trunc ? d.L : null);

for (let rep = 0; rep < 300; rep++) {
  const trunc = rep % 2 === 1;
  const d = sample(20 + Math.floor(rnd() * 300), trunc);
  const f = fit(d, trunc);
  // R1 permutation invariance
  const perm = d.X.map((_, i) => i).sort(() => rnd() - 0.5);
  const fp = fit({ X: perm.map(i => d.X[i]), D: perm.map(i => d.D[i]), L: perm.map(i => d.L[i]) }, trunc);
  ok(JSON.stringify(fp.steps) === JSON.stringify(f.steps), "R1 row-order invariance");
  // R2 replication: duplicating every record k times leaves the point estimate (S, H) unchanged; variance shrinks ~1/k
  const k = 2 + Math.floor(rnd() * 3);
  const rep2 = { X: d.X.flatMap(x => Array(k).fill(x)), D: d.D.flatMap(x => Array(k).fill(x)), L: d.L.flatMap(x => Array(k).fill(x)) };
  const fk = fit(rep2, trunc);
  ok(fk.steps.every((p, j) => near(p.s, f.steps[j].s) && near(p.h, f.steps[j].h)), "R2 replication invariance of S and H");
  ok(fk.steps.every((p, j) => !(f.steps[j].s > 0 && f.steps[j].s < 1) || Number.isNaN(f.steps[j].sLo) || (p.sHi - p.sLo) <= (f.steps[j].sHi - f.steps[j].sLo) + 1e-12), "R2 replication narrows the CI");
  // R3 time-scale equivariance: multiplying all times by c rescales the time axis only
  const c = 30;
  const fc = fit({ X: d.X.map(x => x * c), D: d.D, L: d.L.map(x => x * c) }, trunc);
  ok(fc.steps.every((p, j) => p.time === f.steps[j].time * c && near(p.s, f.steps[j].s) && near(p.sLo, f.steps[j].sLo) && near(p.h, f.steps[j].h)), "R3 time-scale equivariance");
  ok((f.median === null && fc.median === null) || fc.median === (f.median as number) * c, "R3 median equivariance");
  // R4 adding a censored record beyond the last exit leaves S unchanged on the old support
  const maxX = Math.max(...d.X);
  const fa = fit({ X: [...d.X, maxX + 5], D: [...d.D, 0], L: [...d.L, 0] }, trunc);
  ok(f.steps.every(p => near(evaluateAt(fa, p.time)!.s, p.s) || evaluateAt(fa, p.time)!.s >= p.s - 1e-12), "R4 late censoring cannot lower S");
  // R5 log-rank symmetry: relabelling / reordering groups leaves chi-square unchanged
  const e = sample(20 + Math.floor(rnd() * 200), trunc), g = sample(20 + Math.floor(rnd() * 200), trunc);
  const G1 = { times: e.X, events: e.D, entries: trunc ? e.L : null }, G2 = { times: g.X, events: g.D, entries: trunc ? g.L : null }, G3 = { times: d.X, events: d.D, entries: trunc ? d.L : null };
  const a = logRank([G1, G2, G3]), b = logRank([G3, G1, G2]);
  ok((a === null && b === null) || near(a!.chi2, b!.chi2, 1e-9), "R5 log-rank invariance to group order");
  // R6 pooling identity: O − E sums to zero across groups
  if (a) ok(Math.abs(a.observed.reduce((x, y) => x + y, 0) - a.expected.reduce((x, y) => x + y, 0)) < 1e-9, "R6 sum(O) = sum(E)");
  // R7 monotonicity and range
  ok(f.steps.every((p, j) => p.s >= 0 && p.s <= 1 && (j === 0 || p.s <= f.steps[j - 1].s + 1e-15) && (j === 0 || p.h >= f.steps[j - 1].h)), "R7 S non-increasing in [0,1], H non-decreasing");
  // R8 zero entries reproduce the origin-observed estimator
  if (!trunc) { const f0 = fitCohort(d.X.filter(x => x > 0), d.D.filter((_, i) => d.X[i] > 0), 0.95, d.X.filter(x => x > 0).map(() => 0));
    const fo = fitCohort(d.X.filter(x => x > 0), d.D.filter((_, i) => d.X[i] > 0));
    ok(JSON.stringify(f0.steps) === JSON.stringify(fo.steps), "R8 entry=0 reproduces origin-observed fit"); }
}
const total = Object.values(counts).reduce((a, b) => a + b, 0);
for (const [k, v] of Object.entries(counts)) console.log(`${k}: ${v}`);
console.log(`PASS: ${total} metamorphic checks over 300 seeded datasets (150 left-truncated)`);
