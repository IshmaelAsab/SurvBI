#!/usr/bin/env python3
"""Tiny right-censored KM/simple-NA/CIF oracle; not a production estimator."""
import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path

FIXTURE = Path(__file__).resolve().parents[1] / 'templates' / 'toy-episodes.json'
UNSUPPORTED = {'entry_days', 'entry', 'weight', 'start', 'stop'}


def validate(rows):
    if not isinstance(rows, list):
        raise ValueError('Input must be a list of episode objects')
    seen = set()
    for r in rows:
        if not isinstance(r, dict):
            raise ValueError('Each episode must be an object')
        if UNSUPPORTED.intersection(r):
            raise ValueError('Oracle excludes delayed entry, weights, and start-stop data')
        key = r.get('episode_id')
        if not isinstance(key, str) or not key.strip() or key in seen:
            raise ValueError('Missing/duplicate episode_id')
        seen.add(key)
        if not isinstance(r.get('cohort_key'), str) or not r['cohort_key'].strip():
            raise ValueError('Missing cohort_key')
        t = r.get('duration')
        if isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t) or t < 0:
            raise ValueError('Duration must be finite and nonnegative')
        e, k = r.get('event_observed'), r.get('event_type')
        if type(e) is not int or e not in (0, 1):
            raise ValueError('event_observed must be integer 0 or 1')
        if type(k) is not int or k < 0 or (e == 0) != (k == 0):
            raise ValueError('event_type must be 0 iff censored, otherwise a positive integer')
    return rows


def estimate(rows):
    validate(rows)
    causes = sorted({r['event_type'] for r in rows if r['event_type'] > 0})
    out = {}
    for name, cohort in sorted(groups_from(rows).items()):
        by_time = defaultdict(list)
        for r in cohort:
            by_time[r['duration']].append(r)
        n, s, h = len(cohort), 1.0, 0.0
        cif = {k: 0.0 for k in causes}
        points = []
        for t, tied in sorted(by_time.items()):
            counts = Counter(r['event_type'] for r in tied if r['event_observed'])
            d, c = sum(counts.values()), sum(1 - r['event_observed'] for r in tied)
            before = s
            for k in causes:
                cif[k] += before * counts[k] / n
            s *= 1 - d / n
            h += d / n
            points.append({'time': t, 'n_risk_pre': n, 'events': d,
                           'censors': c, 'survival': s, 'na_hazard': h,
                           'cif': dict(cif)})
            n -= d + c
        out[name] = points
    return out


def groups_from(rows):
    groups = defaultdict(list)
    for r in rows:
        groups[r['cohort_key']].append(r)
    return groups


def risk_at(cohort, tick):
    return sum(r['duration'] >= tick for r in cohort)


def close(a, b):
    assert math.isclose(a, b, rel_tol=0, abs_tol=1e-10), (a, b)


def self_test():
    rows = json.loads(FIXTURE.read_text())
    result = estimate(rows)
    expected = {'A': (.375, .75, {1: .625, 2: 0}),
                'B': (1, 0, {1: 0, 2: 0}),
                'C': (0, 1.5, {1: .75, 2: .25}),
                'D': (.5, .5, {1: .5, 2: 0})}
    for group, (s, h, cif) in expected.items():
        final = result[group][-1]
        close(final['survival'], s)
        close(final['na_hazard'], h)
        for k, v in cif.items():
            close(final['cif'][k], v)
        prev_s, prev_h = 1.0, 0.0
        prev_cif = {k: 0.0 for k in cif}
        for p in result[group]:
            assert 0 <= p['survival'] <= prev_s
            assert p['na_hazard'] >= prev_h
            close(p['survival'] + sum(p['cif'].values()), 1)
            for k, v in p['cif'].items():
                assert prev_cif[k] <= v <= 1
            prev_s, prev_h, prev_cif = p['survival'], p['na_hazard'], p['cif']
    assert [risk_at(groups_from(rows)['A'], t) for t in [0, 2, 3, 4, 5]] == [4, 4, 3, 2, 0]
    assert estimate([]) == {}
    assert estimate(list(reversed(rows))) == result
    bad = [rows + [rows[0]]]
    for field, value in [('duration', -1), ('duration', float('nan')),
                         ('event_observed', 2), ('event_observed', True),
                         ('event_type', 0), ('cohort_key', ''), ('entry', 0)]:
        invalid = dict(rows[0]); invalid[field] = value
        bad.append([invalid])
    for invalid in bad:
        try:
            estimate(invalid)
        except ValueError:
            pass
        else:
            raise AssertionError(f'Accepted invalid input: {invalid}')
    print('PASS: four golden cohorts, KM/NA/CIF invariants, risk ticks, empty/order cases, and invalid-input rejection')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--self-test', action='store_true', help='Run bundled deterministic tests')
    parser.add_argument('--input', type=Path, help='JSON list of episode records; print event tables')
    args = parser.parse_args()
    if args.self_test:
        self_test()
    if args.input:
        print(json.dumps(estimate(json.loads(args.input.read_text())), indent=2, allow_nan=False))
    if not args.self_test and not args.input:
        parser.error('Provide --self-test or --input')


if __name__ == '__main__':
    main()