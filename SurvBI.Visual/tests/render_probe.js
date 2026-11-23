// Browser-side probe for render_check.mts (kept as plain JS so it is not transformed by tsx).
(function ({ js, guid, rows, withEntry, W, H }) {
  window.powerbi = { visuals: { plugins: {} } }; (0, eval)(js);
  const host = { locale: "en-US", colorPalette: { isHighContrast: false, getColor: (k) => ({ value: "#" + (Math.abs([...k].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 0xffffff).toString(16).padStart(6, "0") }) },
    createSelectionManager: () => ({}), eventService: {}, fetchMoreData: () => false, persistProperties() {}, applyJsonFilter() {} };
  const cols = [{ displayName: "id", queryName: "t.id", roles: { id: true } }, { displayName: "tenure_in_months", queryName: "t.t", roles: { time: true } },
    { displayName: "churn", queryName: "t.c", roles: { event: true } }, { displayName: "contract", queryName: "t.g", roles: { group: true } }];
  if (withEntry) cols.splice(3, 0, { displayName: "entry", queryName: "t.e", roles: { entry: true } });
  const v = window.powerbi.visuals.plugins[guid].create({ element: document.getElementById("v"), host });
  v.update({ viewport: { width: W, height: H }, type: 2, jsonFilters: [], dataViews: [{ metadata: { columns: cols, objects: { support: { fadeTail: false } } }, table: { columns: cols, rows } }] });
  const grid = [...document.querySelectorAll("line.ts-grid")].map(l => +l.getAttribute("y1"));
  const ticks = [...document.querySelectorAll("text.ts-tick")].map(t => ({ txt: t.textContent, x: +t.getAttribute("x"), y: +t.getAttribute("y"), anchor: t.getAttribute("text-anchor") }));
  const linesD = [...document.querySelectorAll("path.ts-line")].map(p => p.getAttribute("d"));
  const censor = [...document.querySelectorAll("g.ts-cohort")].map(g => { const p = g.querySelector("path.ts-censor"); return p ? p.getAttribute("d") : ""; });
  const bands = [...document.querySelectorAll("g.ts-cohort")].map(g => [...g.querySelectorAll("path.ts-band")].map(p => p.getAttribute("d")));
  const legend = [...document.querySelectorAll(".ts-legend-name")].map(e => e.textContent);
  const riskRows = [...document.querySelectorAll("g.ts-risk")].flatMap(g => [...g.querySelectorAll("text.ts-risk-val")].map(t => ({ x: +t.getAttribute("x"), y: +t.getAttribute("y"), n: t.textContent })));
  return { grid, ticks, linesD, censor, bands, legend, riskRows };
})
