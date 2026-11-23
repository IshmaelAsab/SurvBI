/*
 * Pure survival-analysis estimators. No DOM / Power BI dependencies.
 *
 * Conventions (declared, tested):
 *  - Right-censored data, no delayed entry, no weights.
 *  - Risk set n_j = number of observations with time >= t_j (immediately before t_j).
 *  - Tied events and censors at the same recorded time: events occur first
 *    (censored observations at t_j are in the risk set for events at t_j).
 *  - Kaplan–Meier: S(t) = prod_{t_j <= t} (1 - d_j / n_j), right-continuous.
 *  - Greenwood: G(t) = sum d_j / (n_j (n_j - d_j)); log–log CI:
 *      se = sqrt(G) / |log S|, theta = log(-log S)
 *      lower = exp(-exp(theta + z se)), upper = exp(-exp(theta - z se))
 *    S = 1 -> CI [1, 1]; S = 0 (risk set exhausted by events) -> CI [0, 0].
 *  - Nelson–Aalen (unsmoothed): H(t) = sum d_j / n_j,
 *    Var = sum (n_j - d_j) d_j / n_j^3, CI H * exp(± z sqrt(Var) / H).
 *  - Median: smallest t with S(t) <= 0.5; CI from the first times the
 *    lower / upper CI curves reach <= 0.5. null = "not reached".
 *  - Log-rank: unweighted K-sample Mantel–Haenszel test, df = K - 1.
 */

export interface StepPoint {
  time: number;
  nRisk: number;      // at risk immediately before `time`
  events: number;     // events at `time`
  censored: number;   // censored at `time`
  s: number;          // S(time) after events at `time`
  sLo: number;
  sHi: number;
  h: number;          // Nelson–Aalen H(time)
  hLo: number;
  hHi: number;
}

export interface CohortFit {
  n: number;
  events: number;
  censored: number;
  minTime: number;
  maxTime: number;
  steps: StepPoint[];          // one per distinct observed time, ascending
  sortedTimes: Float64Array;   // all observation times ascending (for risk counts)
  sortedEntries: Float64Array | null; // delayed-entry times ascending, if supplied
  minEntry: number;            // estimates are conditional on T > minEntry (0 without entries)
  riskGap: number | null;      // first time after which the risk set empties before later entries (non-identifiable beyond)
  median: number | null;
  medianLo: number | null;
  medianHi: number | null;
}

/** Inverse standard normal CDF (Acklam's algorithm, |rel err| < 1.2e-9). */
export function normInv(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError("p must be in (0,1)");
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416];
  const pl = 0.02425;
  let q: number, r: number, x: number;
  if (p < pl) {
    q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - pl) {
    q = p - 0.5; r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  // One Halley refinement using a series-accurate CDF (|x| < 4 for supported levels)
  if (Math.abs(x) < 4) {
    const e = normCdf(x) - p;
    const u = e * Math.sqrt(2 * Math.PI) * Math.exp(x * x / 2);
    x = x - u / (1 + x * u / 2);
  }
  return x;
}

/** Standard normal CDF via the Maclaurin series of erf (accurate to ~1e-13 for |x| < 4). */
function normCdf(x: number): number {
  const y = x / Math.SQRT2;
  let term = y, sum = y;
  for (let n = 1; n < 200; n++) {
    term *= -y * y / n;
    const add = term / (2 * n + 1);
    sum += add;
    if (Math.abs(add) < 1e-17) break;
  }
  return 0.5 + sum / Math.sqrt(Math.PI);
}

/**
 * Fit Kaplan–Meier + Nelson–Aalen for one cohort.
 * Optional `entries` gives delayed-entry (left-truncation) times L_i with 0 <= L_i < X_i;
 * the risk set is then R(t) = {i : L_i < t <= X_i} (counting-process convention, as in
 * R survival's Surv(start, stop, event)), and estimates are conditional on T > min L.
 * Without entries the origin-observed convention R(t) = {i : X_i >= t} is used (L_i = 0^-),
 * which also admits events at t = 0.
 */
export function fitCohort(times: ArrayLike<number>, events: ArrayLike<number>, confLevel = 0.95,
  entries?: ArrayLike<number> | null): CohortFit {
  const N = times.length;
  if (events.length !== N) throw new Error("times/events length mismatch");
  if (entries && entries.length !== N) throw new Error("times/entries length mismatch");
  const z = normInv(0.5 + confLevel / 2);
  const idx = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    const t = times[i], e = events[i];
    if (!Number.isFinite(t) || t < 0) throw new Error(`invalid time at ${i}`);
    if (e !== 0 && e !== 1) throw new Error(`invalid event at ${i}`);
    if (entries) {
      const l = entries[i];
      if (!Number.isFinite(l) || l < 0 || l >= t) throw new Error(`invalid entry at ${i} (need 0 <= entry < time)`);
    }
    idx[i] = i;
  }
  idx.sort((a, b) => times[a] - times[b]);
  const sortedTimes = new Float64Array(N);
  for (let i = 0; i < N; i++) sortedTimes[i] = times[idx[i]];
  let sortedEntries: Float64Array | null = null;
  if (entries) { sortedEntries = Float64Array.from(entries as ArrayLike<number>); sortedEntries.sort(); }

  const steps: StepPoint[] = [];
  let s = 1, G = 0, H = 0, varH = 0, totalEvents = 0, exited = 0;
  let riskGap: number | null = null;
  let i = 0;
  while (i < N) {
    const t = sortedTimes[i];
    let d = 0, c = 0;
    while (i < N && sortedTimes[i] === t) {
      if (events[idx[i]] === 1) d++; else c++;
      i++;
    }
    // origin-observed: #(X >= t) = N - exited ; delayed entry: subtract #(L >= t)
    const n = (N - exited) - (sortedEntries ? countAtLeast(sortedEntries, t) : 0);
    if (d > 0) {
      s = s * (1 - d / n);
      G = n > d ? G + d / (n * (n - d)) : Infinity;
      H += d / n;
      varH += (n - d) * d / (n * n * n);
    }
    let sLo: number, sHi: number;
    if (s >= 1 || s <= 0 || !Number.isFinite(G)) {
      // log–log transform undefined at the boundary: report the interval as unavailable
      if (s < 0) s = 0;
      sLo = NaN; sHi = NaN;
    } else {
      const logS = Math.log(s);
      const se = Math.sqrt(G) / Math.abs(logS);
      const theta = Math.log(-logS);
      sLo = Math.exp(-Math.exp(theta + z * se));
      sHi = Math.exp(-Math.exp(theta - z * se));
    }
    let hLo: number, hHi: number;
    if (H <= 0) { hLo = NaN; hHi = NaN; }
    else {
      const f = Math.exp(z * Math.sqrt(varH) / H);
      hLo = H / f; hHi = H * f;
    }
    steps.push({ time: t, nRisk: n, events: d, censored: c, s, sLo, sHi, h: H, hLo, hHi });
    exited += d + c;
    totalEvents += d;
    // risk set just after t: entered before or at t and not yet exited; if empty while later
    // exits remain, nobody is under observation over (t, next entry]: the product is not identified there
    if (sortedEntries && riskGap === null && i < N) {
      const remaining = (N - exited) - countAtLeast(sortedEntries, t + 0) + countEqual(sortedEntries, t);
      if (remaining <= 0) riskGap = t;
    }
  }

  // Median and Brookmeyer–Crowley-type limits from the pointwise log–log band.
  // At S = 0 the band is undefined but the curve has reached 0, so treat limits as 0 there.
  const firstAtOrBelow = (key: "s" | "sLo" | "sHi"): number | null => {
    for (const p of steps) {
      const v = Number.isNaN(p[key]) ? (p.s <= 0 ? 0 : NaN) : p[key];
      if (v <= 0.5) return p.time;
    }
    return null;
  };

  return {
    n: N,
    events: totalEvents,
    censored: N - totalEvents,
    minTime: N ? sortedTimes[0] : 0,
    maxTime: N ? sortedTimes[N - 1] : 0,
    steps,
    sortedTimes,
    sortedEntries,
    minEntry: sortedEntries && N ? sortedEntries[0] : 0,
    riskGap,
    median: firstAtOrBelow("s"),
    medianLo: firstAtOrBelow("sLo"),
    medianHi: firstAtOrBelow("sHi"),
  };
}

/** Count of sorted values >= u. */
function countAtLeast(a: Float64Array, u: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < u) lo = m + 1; else hi = m; }
  return a.length - lo;
}

function countEqual(a: Float64Array, u: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < u) lo = m + 1; else hi = m; }
  let k = lo; while (k < a.length && a[k] === u) k++;
  return k - lo;
}

/** Number at risk immediately before time u: #(X >= u) − #(L >= u). */
export function riskAt(fit: CohortFit, u: number): number {
  return countAtLeast(fit.sortedTimes, u) - (fit.sortedEntries ? countAtLeast(fit.sortedEntries, u) : 0);
}

/** Index of the last step with time <= t, or -1 if t precedes all steps. */
export function stepIndexAt(fit: CohortFit, t: number): number {
  const st = fit.steps;
  let lo = 0, hi = st.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (st[m].time <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

export interface PointEstimate {
  s: number; sLo: number; sHi: number; h: number; hLo: number; hHi: number;
  cumEvents: number; cumCensored: number;
}

/** Right-continuous evaluation at t. Returns null beyond observed support (t > maxTime). */
export function evaluateAt(fit: CohortFit, t: number): PointEstimate | null {
  if (fit.n === 0 || t > fit.maxTime || t < 0 || (fit.sortedEntries && t < fit.minEntry)) return null;
  const k = stepIndexAt(fit, t);
  if (k < 0) return { s: 1, sLo: NaN, sHi: NaN, h: 0, hLo: NaN, hHi: NaN, cumEvents: 0, cumCensored: 0 };
  let ce = 0, cc = 0;
  for (let j = 0; j <= k; j++) { ce += fit.steps[j].events; cc += fit.steps[j].censored; }
  const p = fit.steps[k];
  return { s: p.s, sLo: p.sLo, sHi: p.sHi, h: p.h, hLo: p.hLo, hHi: p.hHi, cumEvents: ce, cumCensored: cc };
}

/** Earliest time from which fewer than `threshold` remain at risk (null if never within support). */
export function lowSupportFrom(fit: CohortFit, threshold: number): number | null {
  // Earliest time from which the risk set stays below `threshold` for the rest of the
  // observed support. Works for delayed entry, where the risk set need not be monotone.
  if (threshold <= 0 || fit.steps.length === 0) return null;
  if (fit.n < threshold) return 0;
  let from: number | null = null;
  for (let k = fit.steps.length - 1; k >= 0; k--) {
    if (fit.steps[k].nRisk < threshold) from = k > 0 ? fit.steps[k - 1].time : 0;
    else break;
  }
  return from !== null && from < fit.maxTime ? from : null;
}

/**
 * Intervals [a, b] of the support on which fewer than `threshold` customers are at risk.
 * The risk count at step k applies to (t_{k-1}, t_k]; under delayed entry this can occur at
 * the start of follow-up as well as in the tail.
 */
export function lowSupportIntervals(fit: CohortFit, threshold: number): [number, number][] {
  const out: [number, number][] = [];
  if (threshold <= 0 || fit.steps.length === 0) return out;
  let prev = fit.minEntry;
  for (const p of fit.steps) {
    if (p.nRisk < threshold) {
      if (out.length && out[out.length - 1][1] === prev) out[out.length - 1][1] = p.time; else out.push([prev, p.time]);
    }
    prev = p.time;
  }
  return out;
}

export interface LogRankResult { chi2: number; df: number; p: number; observed: number[]; expected: number[]; }

/**
 * K-sample unweighted log-rank (Mantel–Haenszel) test with the hypergeometric tied-event
 * variance. groups[k] = {times, events, entries?}; with entries the risk set is L < t <= X.
 */
export function logRank(groups: { times: ArrayLike<number>; events: ArrayLike<number>; entries?: ArrayLike<number> | null }[]): LogRankResult | null {
  const K = groups.length;
  if (K < 2) return null;
  const sortedX = groups.map(g => Float64Array.from(g.times as ArrayLike<number>).sort());
  const sortedL = groups.map(g => g.entries ? Float64Array.from(g.entries as ArrayLike<number>).sort() : null);
  const evByTime = new Map<number, number[]>();
  groups.forEach((gr, g) => {
    for (let i = 0; i < gr.times.length; i++) if (gr.events[i] === 1) {
      let a = evByTime.get(gr.times[i]); if (!a) { a = new Array(K).fill(0); evByTime.set(gr.times[i], a); }
      a[g]++;
    }
  });
  const times = [...evByTime.keys()].sort((x, y) => x - y);
  const O = new Array(K).fill(0), E = new Array(K).fill(0);
  const V: number[][] = Array.from({ length: K }, () => new Array(K).fill(0));
  for (const t of times) {
    const dk = evByTime.get(t)!;
    const nk = sortedX.map((x, g) => countAtLeast(x, t) - (sortedL[g] ? countAtLeast(sortedL[g]!, t) : 0));
    const n = nk.reduce((a, b) => a + b, 0);
    const d = dk.reduce((a, b) => a + b, 0);
    if (d === 0 || n === 0) continue;
    for (let k = 0; k < K; k++) {
      O[k] += dk[k];
      E[k] += d * nk[k] / n;
      if (n > 1) {
        const f = d * (n - d) / (n - 1);
        for (let l = 0; l < K; l++) V[k][l] += f * (nk[k] / n) * ((k === l ? 1 : 0) - nk[l] / n);
      }
    }
  }
  const m = K - 1;
  const A = V.slice(0, m).map(r => r.slice(0, m));
  const bvec = O.slice(0, m).map((o, k) => o - E[k]);
  const x = solve(A, bvec);
  if (!x) return null;
  let chi2 = 0;
  for (let k = 0; k < m; k++) chi2 += bvec[k] * x[k];
  if (!Number.isFinite(chi2) || chi2 < 0) return null;
  return { chi2, df: m, p: chi2Sf(chi2, m), observed: O, expected: E };
}

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Survival function of chi-square(df) = Q(df/2, x/2). */
export function chi2Sf(x: number, df: number): number {
  if (x <= 0) return 1;
  return gammaQ(df / 2, x / 2);
}

function gammaLn(xx: number): number {
  const cof = [76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = xx, y = xx, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += cof[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

function gammaQ(a: number, x: number): number {
  if (x < a + 1) {
    // series for P
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 0; n < 1000; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - gammaLn(a)));
  }
  // continued fraction for Q (Lentz)
  const FPMIN = 1e-300;
  let b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - gammaLn(a)) * h;
}
