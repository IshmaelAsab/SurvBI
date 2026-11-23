// Reads {datasets:[{groups:[{times,events}], conf}]} from stdin, writes fits as JSON (used by crosscheck.py).
import { fitCohort, logRank } from "../src/stats";
let buf = "";
process.stdin.on("data", c => (buf += c));
process.stdin.on("end", () => {
  const input = JSON.parse(buf);
  const out = input.datasets.map((ds: any) => ({
    fits: ds.groups.map((g: any) => {
      const f = fitCohort(g.times, g.events, ds.conf, g.entries || null);
      return { steps: f.steps, median: f.median, medianLo: f.medianLo, medianHi: f.medianHi };
    }),
    logrank: logRank(ds.groups),
  }));
  process.stdout.write(JSON.stringify(out));
});
