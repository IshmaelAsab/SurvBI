#!/usr/bin/env python3
"""Independent numerical cross-check of src/stats.ts.

References (independent of the TypeScript code):
  * scipy.stats.ecdf(CensoredData)  -> KM S(t) and Greenwood log-log CI
  * scipy.stats.logrank             -> two-sample log-rank p-value
  * reference oracle validate_reference -> KM, simple Nelson-Aalen, risk sets
  * numpy re-implementation         -> NA variance (n-d)d/n^3 + log CI, K-sample log-rank

Run: python3 tests/crosscheck.py   (needs node + tsx on PATH, numpy, scipy>=1.11)
"""
import json, subprocess, sys, pathlib
import numpy as np
import scipy
from scipy import stats

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "oracle" / "scripts"))
import validate_reference as oracle  # noqa: E402

rng = np.random.default_rng(20261028)
TOL = 1e-9


def random_dataset(k_groups, conf):
    groups = []
    for _ in range(k_groups):
        n = int(rng.integers(5, 400))
        t_event = rng.exponential(rng.uniform(5, 40), n)
        t_cens = rng.uniform(0, 60, n)
        t = np.minimum(t_event, t_cens)
        # integer tenure -> many ties (like monthly telecom data)
        if rng.random() < 0.7:
            t = np.ceil(t)
        e = (t_event <= t_cens).astype(int)
        groups.append({"times": t.tolist(), "events": e.tolist()})
    return {"groups": groups, "conf": conf}


def random_lt_dataset(k_groups, conf):
    groups = []
    for _ in range(k_groups):
        n = int(rng.integers(20, 400))
        T = rng.weibull(rng.uniform(0.7, 2.0), n) * rng.uniform(10, 40)
        A = rng.uniform(0, 30, n)                     # truncation (entry) time
        keep = T > A                                  # left truncation: only T > A observed
        T, A = T[keep], A[keep]
        C = A + rng.uniform(1, 25, len(A))            # censoring after entry
        X = np.minimum(T, C); D = (T <= C).astype(int)
        if rng.random() < 0.7: X = np.ceil(X); A = np.floor(A); A = np.minimum(A, X - 1)
        A = np.maximum(A, 0)
        groups.append({"times": X.tolist(), "events": D.tolist(), "entries": A.tolist()})
    return {"groups": groups, "conf": conf}


def telecom_dataset():
    rows = json.loads((HERE / "fixtures" / "telecom_contract_tenure_counts.json").read_text())
    by = {}
    for r in rows:
        g = by.setdefault(r["contract"], {"times": [], "events": []})
        g["times"] += [r["t"]] * r["n"]
        g["events"] += [1 if r["churn"] == "Yes" else 0] * r["n"]
    names = sorted(by)
    return {"groups": [by[k] for k in names], "conf": 0.95, "names": names}


def na_reference(times, events, z):
    t = np.asarray(times, float); e = np.asarray(events, int)
    out = []
    H = V = 0.0
    for u in np.unique(t):
        n = np.sum(t >= u); d = np.sum((t == u) & (e == 1))
        if d:
            H += d / n; V += (n - d) * d / n**3
        lo, hi = (np.nan, np.nan) if H == 0 else (H * np.exp(-z * np.sqrt(V) / H), H * np.exp(z * np.sqrt(V) / H))
        out.append((u, H, lo, hi))
    return out


def lt_reference(times, events, entries, z):
    """Delayed-entry KM / Greenwood log-log / NA written independently (vectorised numpy)."""
    X = np.asarray(times, float); E = np.asarray(events, int); L = np.asarray(entries, float)
    out = []; S = 1.0; G = 0.0; H = 0.0; V = 0.0
    for u in np.unique(X):
        n = np.sum((L < u) & (X >= u)); d = np.sum((X == u) & (E == 1))
        if d:
            S *= 1 - d / n; G = G + d / (n * (n - d)) if n > d else np.inf; H += d / n; V += (n - d) * d / n**3
        if 0 < S < 1 and np.isfinite(G):
            q = np.log(-np.log(S)); se = np.sqrt(G) / abs(np.log(S))
            lo, hi = np.exp(-np.exp(q + z * se)), np.exp(-np.exp(q - z * se))
        else:
            lo = hi = np.nan
        out.append((u, n, S, lo, hi, H))
    return out


def logrank_reference(groups):
    """K-sample log-rank, written independently with numpy arrays."""
    if groups[0].get("entries") is not None:
        t = np.concatenate([np.asarray(g["times"], float) for g in groups])
        e = np.concatenate([np.asarray(g["events"], int) for g in groups])
        l = np.concatenate([np.asarray(g["entries"], float) for g in groups])
        gi = np.concatenate([np.full(len(g["times"]), k) for k, g in enumerate(groups)])
        K = len(groups); O = np.zeros(K); E = np.zeros(K); V = np.zeros((K, K))
        for u in np.unique(t[e == 1]):
            at = (l < u) & (t >= u)
            nk = np.array([np.sum(at & (gi == k)) for k in range(K)], float)
            dk = np.array([np.sum((t == u) & (e == 1) & (gi == k)) for k in range(K)], float)
            n, d = nk.sum(), dk.sum()
            O += dk; E += d * nk / n
            if n > 1:
                p = nk / n; V += d * (n - d) / (n - 1) * (np.diag(p) - np.outer(p, p))
        diff = (O - E)[:-1]
        chi2 = float(diff @ np.linalg.solve(V[:-1, :-1], diff))
        return chi2, float(stats.chi2.sf(chi2, K - 1))
    t = np.concatenate([np.asarray(g["times"], float) for g in groups])
    e = np.concatenate([np.asarray(g["events"], int) for g in groups])
    gi = np.concatenate([np.full(len(g["times"]), k) for k, g in enumerate(groups)])
    K = len(groups)
    O = np.zeros(K); E = np.zeros(K); V = np.zeros((K, K))
    for u in np.unique(t[e == 1]):
        at = t >= u
        nk = np.array([np.sum(at & (gi == k)) for k in range(K)], float)
        dk = np.array([np.sum((t == u) & (e == 1) & (gi == k)) for k in range(K)], float)
        n, d = nk.sum(), dk.sum()
        O += dk; E += d * nk / n
        if n > 1:
            p = nk / n
            V += d * (n - d) / (n - 1) * (np.diag(p) - np.outer(p, p))
    diff = (O - E)[:-1]
    chi2 = float(diff @ np.linalg.solve(V[:-1, :-1], diff))
    return chi2, float(stats.chi2.sf(chi2, K - 1))


def main():
    datasets = [random_dataset(int(rng.integers(1, 5)), float(rng.choice([0.9, 0.95, 0.99]))) for _ in range(60)]
    lt_sets = [random_lt_dataset(int(rng.integers(1, 5)), float(rng.choice([0.9, 0.95, 0.99]))) for _ in range(40)]
    datasets += lt_sets
    tel = telecom_dataset()
    datasets.append({"groups": tel["groups"], "conf": tel["conf"]})
    proc = subprocess.run(["tsx", str(HERE / "dump_fits.ts")], input=json.dumps({"datasets": datasets}),
                          capture_output=True, text=True, check=True, cwd=HERE.parent)
    results = json.loads(proc.stdout)
    checks = 0; worst = 0.0; lt_checks = [0]

    def cmp(a, b, what):
        nonlocal checks, worst
        a = np.nan if a is None else a
        if not (np.isfinite(a) and np.isfinite(b)):
            assert (np.isnan(a) and np.isnan(b)) or a == b, (what, a, b)
        else:
            err = abs(a - b); worst = max(worst, err)
            assert err <= TOL, (what, a, b, err)
        checks += 1

    for ds, res in zip(datasets, results):
        z = stats.norm.ppf(0.5 + ds["conf"] / 2)
        for g, fit in zip(ds["groups"], res["fits"]):
            t = np.asarray(g["times"]); e = np.asarray(g["events"])
            steps = fit["steps"]
            if g.get("entries") is not None:
                ref = lt_reference(t, e, g["entries"], z)
                assert len(ref) == len(steps)
                for p, (u, n, S, lo, hi, H) in zip(steps, ref):
                    cmp(p["time"], u, "LT time"); cmp(p["nRisk"], n, "LT risk set")
                    cmp(p["s"], S, "LT KM"); cmp(p["h"], H, "LT NA")
                    cmp(p["sLo"] if p["sLo"] is not None else np.nan, lo, "LT lower"); cmp(p["sHi"] if p["sHi"] is not None else np.nan, hi, "LT upper")
                    lt_checks[0] += 6
                continue
            # scipy KM + log-log CI
            if e.sum() > 0:
                cd = stats.CensoredData(uncensored=t[e == 1], right=t[e == 0])
                r = stats.ecdf(cd)
                with np.errstate(all="ignore"):
                    ci = r.sf.confidence_interval(confidence_level=ds["conf"], method="log-log")
                for p in steps:
                    u = p["time"]
                    cmp(p["s"], float(r.sf.evaluate(u)), "KM vs scipy")
                    lo, hi = float(ci.low.evaluate(u)), float(ci.high.evaluate(u))
                    if 0 < p["s"] < 1 and np.isfinite(lo) and np.isfinite(hi):
                        cmp(p["sLo"], lo, "KM lower CI vs scipy")
                        cmp(p["sHi"], hi, "KM upper CI vs scipy")
            # reference oracle: KM, simple NA, risk set
            rows = [{"episode_id": str(i), "cohort_key": "g", "duration": float(tt), "event_observed": int(ee),
                     "event_type": int(ee)} for i, (tt, ee) in enumerate(zip(t, e))]
            orc = oracle.estimate(rows).get("g", [])
            assert len(orc) == len(steps)
            for p, o in zip(steps, orc):
                cmp(p["time"], o["time"], "time grid"); cmp(p["nRisk"], o["n_risk_pre"], "risk set vs oracle")
                cmp(p["events"], o["events"], "events"); cmp(p["censored"], o["censors"], "censors")
                cmp(p["s"], o["survival"], "KM vs oracle"); cmp(p["h"], o["na_hazard"], "NA vs oracle")
            # NA CI
            for p, (u, H, lo, hi) in zip(steps, na_reference(t, e, z)):
                cmp(p["hLo"], lo, "NA lower"); cmp(p["hHi"], hi, "NA upper")
            for p in steps:   # boundary policy: log-log limits unavailable exactly when S in {0, 1}
                bnd = p["s"] in (0, 1)
                assert bnd == (p["sLo"] is None or (isinstance(p["sLo"], float) and np.isnan(p["sLo"]))), ("boundary", p)
                checks += 1
            # median = first time S <= 0.5
            s = np.array([p["s"] for p in steps]); tt = np.array([p["time"] for p in steps])
            m = tt[s <= 0.5]
            assert (fit["median"] is None and len(m) == 0) or fit["median"] == m[0]; checks += 1
        # log-rank
        if len(ds["groups"]) >= 2 and res["logrank"] is not None:
            chi2, p = logrank_reference(ds["groups"])
            cmp(res["logrank"]["chi2"], chi2, "logrank chi2 (numpy)")
            assert abs(res["logrank"]["p"] - p) <= 1e-9 + 1e-6 * p, ("logrank p", res["logrank"]["p"], p); checks += 1
            if len(ds["groups"]) == 2 and ds["groups"][0].get("entries") is None:
                a, b = ds["groups"]
                sr = stats.logrank(stats.CensoredData(uncensored=np.array(a["times"])[np.array(a["events"]) == 1],
                                                      right=np.array(a["times"])[np.array(a["events"]) == 0]),
                                   stats.CensoredData(uncensored=np.array(b["times"])[np.array(b["events"]) == 1],
                                                      right=np.array(b["times"])[np.array(b["events"]) == 0]))
                cmp(res["logrank"]["chi2"], float(sr.statistic) ** 2, "logrank chi2 vs scipy")
                assert abs(res["logrank"]["p"] - sr.pvalue) <= 1e-9 + 1e-6 * sr.pvalue; checks += 1

    tel_res = results[-1]
    print(f"scipy {scipy.__version__}, numpy {np.__version__}")
    print(f"PASS: {checks} comparisons across {len(datasets)} datasets ({len(lt_sets)} left-truncated, {lt_checks[0]} delayed-entry comparisons); max abs error {worst:.2e} (tol {TOL})")
    print("Telecom data (by contract):")
    for name, f in zip(tel["names"], tel_res["fits"]):
        st = {p["time"]: p for p in f["steps"]}
        s12, s24, s60 = (st[k]["s"] for k in (12, 24, 60))
        print(f"  {name:15s} S(12)={s12:.4f} S(24)={s24:.4f} S(60)={s60:.4f} median={f['median']} [{f['medianLo']}, {f['medianHi']}]")
    lr = tel_res["logrank"]
    print(f"  log-rank chi2={lr['chi2']:.2f} df={lr['df']} p={lr['p']:.3g}")


if __name__ == "__main__":
    main()
