# Test status — SurvBI 1.2.0.2

## Passed

| Layer | Evidence |
|---|---|
| Golden fixtures | `tests/stats.test.ts`: 99 assertions. Covers toy cohorts with hand-checked results (final S, Nelson–Aalen H, risk ticks), right-continuity, censor-only steps, tied event + censor ordering, all-censored and exhausted cohorts, zero-time events, a hand-computed Greenwood log–log CI, row-order invariance, empty input, rejection of invalid time/event/entry values, normal quantiles, χ² tail probabilities and the log-rank null case. |
| Reference oracle | `tests/oracle/scripts/validate_reference.py --self-test` passes, and the visual agrees with it on 60 random datasets and on the real telecom data. |
| Independent libraries | `tests/crosscheck.py`: **154,532 comparisons** across 61 datasets (including left-truncated ones), max abs error 4.6e-13 (tolerance 1e-9). Checked against SciPy (`ecdf` KM with log–log Greenwood CI at 90/95/99%, two-sample `logrank`), independent numpy implementations (delayed-entry KM, Nelson–Aalen CI, K-sample log-rank) and the reference oracle. |
| Real data | `telecom_churn_model` by contract (7,043 rows, all accounted for). Month-to-Month: S(12) = 68.1%, S(24) = 55.5%, median 31 months (95% CI 29–33). One Year: median not reached, S(60) = 83.5%. Two Year: S(60) = 98.7%. Log-rank χ²(2) = 2769, p < 0.001. |
| Delayed entry | With entry = tenure − 3, an independent recomputation from the CSV matches the visual's curves and 95% bands to the decimal (for example One Year S(24) = 52.5%, CI 38.8–64.5%). The wide bands are expected: only about 35–100 customers per cohort are at risk at any tenure. |
| Render (headless browser, mock host) | All 11 states render without errors: S, 1−S, H, tooltip, single cohort, landing page, only-churned warning, compare-by-churn refusal, incomplete-data refusal, selection + zoom, small viewport. A legend click sends the expected basic filter on `telecom_churn_model.contract`, and a tab click saves `survival.measure`. A mock 1920×1080 page with six tiles of different sizes also renders cleanly. |
| Power BI Desktop | The `.pbiviz` imports and is listed as **SurvBI**. The demo report renders on all pages with the field bindings intact, including confidence bands on every cohort, and survives save, close and reopen. |

## Not verified

- **Desktop interactions in depth**: Format-pane cards, high-contrast mode, keyboard navigation, bookmarks, export to PowerPoint/PDF and the multi-segment (> 30,000 rows) loading path have only been exercised against the mock host.
- **Power BI Service**: publishing, RLS roles, mobile layout.
- **Packaging**: built with a custom packager (`build.mjs`), not `pbiviz package`. The visual has not been audited or submitted for certification, and it is **not** a certified visual.
- **lifelines** was not used as a reference. SciPy and independent numpy code were used instead.
- **Scope**: Cox regression, competing-risk cumulative incidence and RMST are out of scope. The demo data has no churn-reason column, so cumulative incidence isn't possible with it yet.
