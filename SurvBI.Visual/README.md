# SurvBI — Power BI custom visual

A native Power BI visual (API 5.3) for survival analysis, shown here on telecom churn data. From customer-level data it estimates survival S(t), cumulative churn 1 − S(t) and cumulative hazard H(t) per cohort, with confidence intervals, numbers at risk, medians and a log-rank comparison. Kaplan–Meier and Nelson–Aalen are the estimators used inside it, not the name of the visual.

| Field well | Bind | Notes |
|---|---|---|
| **Customer ID** | `customer_id` | Required. Keeps every customer as its own observation (identical tenure/churn rows are not merged). |
| **Tenure (survival time)** | `tenure_in_months` | Required. Never summed (Grouping role). Time to churn, or to the cutoff for active customers. |
| **Churn flag** | `churn_label` | Required. `Yes, 1, True` = churn event; `No, 0, False` = right-censored. Editable under *Format › Churn coding*. |
| **Compare by** | e.g. `contract`, `offer`, `internet_service` | Optional baseline cohort. Using the churn flag here is refused. |

## What it shows

- **Still subscribed S(t)**: Kaplan–Meier step curve with a Greenwood log–log confidence band (90/95/99%), censor ticks, a 50% reference line and median markers.
- **Churned 1 − S(t)**: the same estimate on the cumulative-churn scale.
- **Cumulative hazard H(t)**: unsmoothed Nelson–Aalen with a log-transformed CI. Its axis is a hazard, not a probability.
- **Numbers-at-risk table** aligned to the tenure axis. Counts are taken *immediately before* each tick (customers with tenure ≥ t).
- **Legend**: n, churned, and median (with CI) per cohort. "not reached" / NR is shown when the curve never drops to 50%.
- **Log-rank test** across the displayed cohorts. It is unadjusted and should not be read as a causal comparison.
- **Hover tooltip**: S/1−S/H with CI, number at risk, cumulative churned and censored at the hovered tenure.

## Statistical safeguards

- Estimates appear only after **every data segment has loaded** (`fetchMoreData`, aggregate mode). If Power BI stops supplying rows before the full population arrives, the visual shows an error instead of a curve.
- The visual warns when:
  - every customer in the selection churned (e.g. a filter on Churn = Yes), or no one churned;
  - Customer IDs are duplicated;
  - rows have an unrecognised churn value or an invalid tenure (these rows are excluded and counted);
  - cohorts are hidden by the "max cohorts" setting.
- The tail is faded where fewer than *N* customers remain at risk (default 20, configurable). This threshold is a reporting policy, not a statistical constant.
- Curves stop at each cohort's last observed tenure. There is no extrapolation.
- Conventions:
  - risk set = tenure ≥ t;
  - when an event and a censoring share a time, the event comes first;
  - the median is the smallest t with S(t) ≤ 0.5.

## Responsive layout

- **Format › Text**: *Text size (pt)*, default 12, and *Scale with visual size* (on). When scaling is on, text, line widths, spacing and the risk-table columns grow with the visual's area (up to 2.4×) and never shrink below the base size.
- Compact layout for narrow or short tiles: short tab labels (S(t), 1 − S(t), H(t)), a one-line summary, legend showing name and median only, warnings collapsed to one line (hover for details), and a one-line log-rank result.
- Tiny tiles drop the risk table, summary and footer so the curves stay legible.
- `node tests/page_harness.mjs` renders a mock 1920×1080 report page with six tiles of different sizes.

## Interactions

- Click a legend item to filter the rest of the report to that cohort (basic JSON filter on the Compare-by column). Ctrl+click adds more cohorts; clicking the plot clears the filter.
- Slicers and filters on other fields recompute every estimate for the filtered population.
- The tabs at the top switch the display and save the choice with the report.

## Build

`build.mjs` packages the visual without `powerbi-visuals-tools`. It bundles `src/plugin.ts` with esbuild into the standard `.pbiviz` layout. The only runtime dependency is `powerbi-models`, which builds the report filter for legend clicks.

```bash
npm install
npm run build                                  # -> dist/survBI2DEA05B69E66496F81B1676E5CEA7AFB.<version>.pbiviz
node build.mjs --esbuild /path/to/esbuild      # alternative: use a standalone esbuild binary
```

The project uses the standard `pbiviz.json` / `capabilities.json` layout. To switch to the official toolchain later, run `pbiviz new`, then copy over `src/`, `style/`, `capabilities.json` and `assets/`. `src/plugin.ts` stands in for the generated plugin entry point, so drop it when you switch.

## Tests

```bash
npx tsx tests/stats.test.ts      # 99 golden-fixture assertions (oracle fixtures, CI geometry, boundaries, invalid input)
python3 tests/crosscheck.py      # vs SciPy (KM, log-log CI, log-rank), reference oracle (KM, NA, risk sets), numpy (NA CI, K-sample log-rank)
node tests/harness.mjs           # headless render with a mock Power BI host -> tests/screens/*.png
```

See `TEST-STATUS.md` for what has and has not been verified.
