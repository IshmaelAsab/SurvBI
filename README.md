# SurvBI

**Survival Analysis for Business Intelligence**: a native Power BI custom visual that turns customer-level churn data into survival curves. Report authors don't need to write any statistical code.

To try it, open the demo report (no install), or import the visual into your own report: see [Getting started](#getting-started). You bind a customer ID, a tenure and a churn flag. The visual then estimates how long customers stay subscribed, compares cohorts, and shows the uncertainty around each estimate.

![SurvBI visual: Kaplan–Meier curves by contract type with confidence bands, hover tooltip and numbers-at-risk table](images/survival-preview.png)

---

## Why survival analysis?

A simple "% churned" KPI ignores *when* customers leave and treats active customers as if they will never churn. Survival analysis uses both kinds of record:

| Churn status | Statistical meaning |
|---|---|
| **Yes** | Churn happened at the recorded tenure (an **event**) |
| **No** | The customer was still subscribed at that tenure (**right-censored**). This only says they stayed *at least* this long. |

> We observe churn events to estimate how long customers remain unchurned.
> **Do not filter the data to `Churn = No`**: the estimate needs both groups.

---

## Features

**Three views, one click apart**

- **Still subscribed S(t)**: Kaplan–Meier step curve with a Greenwood log–log confidence band (90 / 95 / 99%), censor ticks, a 50% reference line and median markers.
- **Churned 1 − S(t)**: the same estimate on the cumulative-churn scale.
- **Cumulative hazard H(t)**: unsmoothed Nelson–Aalen estimate with a log-transformed CI.

**Reporting details**

- **Numbers-at-risk table** aligned to the tenure axis.
- **Legend** showing n, churned and median survival (with CI) per cohort. "Not reached" is shown when a curve never drops to 50%.
- **Log-rank test** across the cohorts on screen (unadjusted, not causal).
- **Hover tooltip** with S / 1−S / H, its CI, number at risk, cumulative churned and censored at the hovered tenure.
- **Delayed entry (left truncation)**: an optional *Entry time* field, plus a **landmark** setting to condition on tenure beyond a chosen point.

**Statistical safeguards**

- Estimates are drawn only after **all** rows have loaded. If Power BI stops supplying data early, the visual shows an error instead of a partial curve.
- Warnings for an all-churned or no-churn selection, duplicated customer IDs, unrecognised churn values and invalid tenures.
- The tail fades where fewer than *N* customers remain at risk (default 20).
- Curves stop at each cohort's last observed tenure, with no extrapolation.
- Binding the churn flag as *Compare by* is refused.

**Power BI integration**

- Click a legend item to cross-filter the report to that cohort (Ctrl+click adds more).
- Slicers and filters recompute every estimate for the filtered population.
- The selected tab is saved with the report.

---

## Responsive layout

The visual adapts to tile size. On large tiles, text and lines scale up (up to 2.4×). On narrow or short tiles it switches to a compact layout with short tab labels and a trimmed legend, and the smallest tiles drop the risk table so the curves stay readable.

![Responsive layout: the same visual rendered in six tiles of different sizes on a 1920×1080 report page](images/responsive-page-preview.png)

---

## Field wells

| Field well | Example column | Required | Notes |
|---|---|:---:|---|
| **Customer ID** | `customer_id` | ✅ | Keeps each customer as a separate observation |
| **Tenure (survival time)** | `tenure_in_months` | ✅ | Time to churn, or to the cutoff for active customers. Never summed. |
| **Churn flag** | `churn_label` | ✅ | `Yes / 1 / True` = churn, `No / 0 / False` = censored (editable under *Format › Churn coding*) |
| **Entry time** | `entry_months` | | Delayed-entry time on the tenure scale. Leave empty if everyone is observed from activation. |
| **Compare by** | `contract`, `offer`, `internet_service` | | Baseline cohort to compare |

### Format pane

| Card | Settings |
|---|---|
| Text | Text size (pt), scale with visual size |
| Survival curve | Display (S / 1−S / H), confidence band and level, censor marks, median marker, zoom y-axis |
| Churn coding | Values that mean churned / not churned |
| Numbers at risk | Show table, tick interval |
| Tail support | Warn-below-N threshold, fade low-support tail, landmark tenure |
| Time axis | Unit label, axis max (display only) |
| Cohorts | Max cohorts shown, log-rank test |

---

## Example results (telecom churn, 7,043 customers by contract)

| Contract | n | Churned | Still subscribed at 24 months | Median tenure |
|---|---:|---:|---:|---|
| Month-to-Month | 3,610 | 1,655 | 55.5% | 31 months (95% CI 29–33) |
| One Year | 1,550 | 166 | 97.9% | Not reached (S(60) = 83.5%) |
| Two Year | 1,883 | 48 | 100.0% | Not reached (S(60) = 98.7%) |

Log-rank χ²(2) = 2769, p < 0.001. Month-to-month customers lose about a third of the cohort in the first year (S(12) = 68.1%).

---

## Repository layout

```
SurvBI/
├── SurvBI.Visual/              # Custom visual source (API 5.3, TypeScript)
│   ├── src/                    #   visual.ts (rendering), stats.ts (KM / NA / log-rank),
│   │                           #   data.ts (row parsing), settings.ts (format pane)
│   ├── capabilities.json       #   Field wells and format objects
│   ├── pbiviz.json             #   Visual metadata (v1.2.0.2)
│   ├── build.mjs               #   esbuild-based packager -> dist/*.pbiviz
│   ├── tests/                  #   Golden fixtures, SciPy cross-checks, render harnesses
│   └── TEST-STATUS.md          #   What has and has not been verified
├── SurvBI.pbip                 # Demo Power BI project (open in Power BI Desktop)
├── SurvBI.Report/              #   Pages: Survival by Contract, Survival Overview, Left Truncation
├── SurvBI.SemanticModel/       #   telecom_churn_model table (TMDL), DataFile parameter, cached data
├── data/                       # telecom_churn_model.csv (7,043 customers) used by the demo
├── images/                     # Screenshots used in this README
├── PRIVACY.md                  # Privacy policy for the visual
└── LICENSE                     # MIT
```

---

## Getting started

You need **Power BI Desktop** (Windows). There are two ways to use SurvBI. Both contain the same SurvBI visual, so pick the one that fits what you want to do:

| | **Option A: the demo report** | **Option B: the visual file** |
|---|---|---|
| **Best for** | Seeing SurvBI working in a minute, on sample data | Using SurvBI on your own data, in your own reports |
| **File** | `SurvBI.pbip` in this repository | `SurvBI-1.2.0.2.pbiviz` from [Releases](https://github.com/IshmaelAsab/SurvBI/releases) |
| **What it is** | A complete Power BI report: three pages, a data model and 7,043 sample customers, with SurvBI already on every page | The visual on its own, like adding a new chart type to Power BI. It isn't a report. |
| **How to open it** | Double-click it, or *File › Open* in Power BI Desktop | Import it into a report from the **Visualizations** pane. *File › Open* doesn't work for a visual. |
| **Download needed** | The repository (ZIP or clone). No separate visual download. | Only the `.pbiviz` file |

### Option A: open the demo report

1. Get the repository, either way:
   - On GitHub, select **Code › Download ZIP**, unzip it, and rename the folder to `C:\SurvBI`; or
   - clone it:

     ```bash
     git clone https://github.com/IshmaelAsab/SurvBI.git C:\SurvBI
     ```

2. In that folder, double-click **`SurvBI.pbip`** (or use *File › Open* in Power BI Desktop). The data and the visual are already inside, so the report opens fully loaded.
3. The report has three pages:
   - **Survival by Contract**: one full-page visual comparing contract types.
   - **Survival Overview**: six tiles of different sizes showing S(t), 1 − S(t) and H(t) and the responsive layout.
   - **Left Truncation**: the same data with and without delayed entry (entry = tenure − 3). Ignoring delayed entry gives narrow but biased curves. Accounting for it gives wider bands, because only a few dozen customers are at risk at each tenure.
4. Switch between S(t), 1 − S(t) and H(t), and use slicers or click legend items to see the estimates recompute.

**Refreshing the data** is optional, because the report opens with the data already loaded. The model reads [`data/telecom_churn_model.csv`](data/telecom_churn_model.csv) from the path in the **DataFile** parameter, which defaults to `C:\SurvBI\data\telecom_churn_model.csv`. If the repository is somewhere else, go to **Home › Transform data › Edit parameters**, set **DataFile** to the full path of `data\telecom_churn_model.csv`, then select **Refresh**. A wrong path gives a "DataFile not found" message saying which setting to change.

### Option B: add SurvBI to your own report

1. **[⬇ Download SurvBI-1.2.0.2.pbiviz](https://github.com/IshmaelAsab/SurvBI/releases/download/v1.2.0.2/SurvBI-1.2.0.2.pbiviz)**.
2. Open your own report in Power BI Desktop, or start a new one and load your data.
3. In the **Visualizations** pane, select **… (Get more visuals) › Import a visual from a file**, choose the `.pbiviz`, and confirm.
4. The SurvBI icon appears in the Visualizations pane. Select it, then bind **Customer ID**, **Tenure** and **Churn flag** (optionally **Compare by** and **Entry time**).

> **Don't double-click the `.pbiviz` or open it with *File › Open*.** Power BI opens only reports that way, and shows *"does not have a valid file extension"*. A visual must be imported from the Visualizations pane, as in step 3.

Your organisation's settings may block custom visuals that aren't certified.

### Build the visual from source

```bash
cd SurvBI.Visual
npm install
npm run build
```

This writes `dist/survBI2DEA05B69E66496F81B1676E5CEA7AFB.<version>.pbiviz`. In Power BI Desktop, go to **Visualizations › … › Import a visual from a file** and select it.

> `build.mjs` packages the visual without `powerbi-visuals-tools`. To move to the official toolchain, run `pbiviz new` and copy over `src/`, `style/`, `capabilities.json` and `assets/`.

### Run the tests

The statistics tests need only Node.js. The cross-check needs Python with `numpy` and `scipy`. The render harnesses need Playwright (`npm install --no-save playwright`, then `npx playwright install chromium`).

```bash
cd SurvBI.Visual
npx tsx tests/stats.test.ts       # golden-fixture assertions
python3 tests/crosscheck.py       # cross-check against SciPy and numpy
node tests/harness.mjs            # headless render with a mock Power BI host
node tests/page_harness.mjs       # 1920×1080 responsive page render
```

---

## Validation

- **154,532** numerical comparisons across 61 datasets against SciPy, numpy and a reference oracle (max abs error 4.6e-13).
- Imported and rendered in **Power BI Desktop**, with field bindings kept through version updates.

**Not yet verified:** Power BI Service publishing, RLS, mobile layout, high-contrast mode and keyboard navigation. The visual is **not certified** and is not on AppSource. See [TEST-STATUS.md](SurvBI.Visual/TEST-STATUS.md) for details.

**Out of scope for v1:** Cox regression, competing-risk cumulative incidence and RMST. Fit these upstream and display the validated results.

---

## Data

The demo uses IBM's **Telco Customer Churn** sample dataset (7,043 customers), reshaped into `data/telecom_churn_model.csv`. The original data is published by IBM: [Telco customer churn (11.1.3+)](https://community.ibm.com/community/user/blogs/steven-macko/2019/07/11/telco-customer-churn-1113). IBM's terms apply to the data. The MIT licence in this repository covers the code only.

---

## Support and privacy

- Questions and bug reports: [GitHub Issues](https://github.com/IshmaelAsab/SurvBI/issues).
- The visual collects no data and makes no network requests. See [PRIVACY.md](PRIVACY.md).

---

## License

See [LICENSE](LICENSE).
