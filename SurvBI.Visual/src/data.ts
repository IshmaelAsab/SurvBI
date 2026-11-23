// Data adapter: Power BI table data view -> validated observation rows.
import { Settings, splitValues } from "./settings";

export interface ColumnInfo { index: number; displayName: string; queryName: string; isMeasure: boolean }

export interface Observation { time: number; event: 0 | 1; group: string; groupRaw: any; entry: number | null }

export interface ParsedData {
  ok: boolean;
  missingRoles: string[];
  roles: Partial<Record<"id" | "time" | "event" | "group" | "entry", ColumnInfo>>;
  obs: Observation[];
  totalRows: number;
  excludedTime: number;
  excludedEvent: number;
  excludedEntry: number;
  unknownEventSamples: string[];
  duplicateIds: number;
  groupIsEvent: boolean;
}

export const BLANK = "(Blank)";

export function parseTable(dataView: any, settings: Settings): ParsedData {
  const res: ParsedData = {
    ok: false, missingRoles: [], roles: {}, obs: [], totalRows: 0, excludedTime: 0, excludedEvent: 0, excludedEntry: 0,
    unknownEventSamples: [], duplicateIds: 0, groupIsEvent: false,
  };
  const table = dataView && dataView.table;
  const cols: any[] = (table && table.columns) || [];
  cols.forEach((c, index) => {
    for (const r of ["id", "time", "event", "group", "entry"] as const) {
      if (c.roles && c.roles[r] && !res.roles[r]) {
        res.roles[r] = { index, displayName: c.displayName, queryName: c.queryName || "", isMeasure: !!c.isMeasure };
      }
    }
  });
  for (const r of ["id", "time", "event"] as const) if (!res.roles[r]) res.missingRoles.push(r);
  if (res.missingRoles.length) return res;

  const { id, time, event, group, entry } = res.roles as Required<ParsedData["roles"]>;
  if (group && group.queryName && group.queryName === event.queryName) res.groupIsEvent = true;

  const evSet = new Set(splitValues(settings.eventCoding.eventValues));
  const ceSet = new Set(splitValues(settings.eventCoding.censorValues));
  const rows: any[][] = table.rows || [];
  res.totalRows = rows.length;
  const seen = new Set<string>();
  const unknown = new Set<string>();

  for (const row of rows) {
    const idv = row[id.index];
    const key = idv === null || idv === undefined ? "\u0000null" : String(idv);
    if (seen.has(key)) res.duplicateIds++; else seen.add(key);

    const tv = row[time.index];
    const t = typeof tv === "number" ? tv : (tv === null || tv === undefined || tv === "" ? NaN : Number(tv));
    if (!Number.isFinite(t) || t < 0) { res.excludedTime++; continue; }

    const ev = codeEvent(row[event.index], evSet, ceSet);
    if (ev === null) {
      res.excludedEvent++;
      if (unknown.size < 5) unknown.add(row[event.index] === null || row[event.index] === undefined ? "(blank)" : String(row[event.index]));
      continue;
    }
    let ent: number | null = null;
    if (entry) {
      const rawEnt = row[entry.index];
      ent = typeof rawEnt === "number" ? rawEnt : (rawEnt === null || rawEnt === undefined || rawEnt === "" ? NaN : Number(rawEnt));
      if (!Number.isFinite(ent) || ent < 0 || ent >= t) { res.excludedEntry++; continue; }
    }
    const gRaw = group ? row[group.index] : null;
    const g = group ? (gRaw === null || gRaw === undefined || gRaw === "" ? BLANK : String(gRaw)) : "All customers";
    res.obs.push({ time: t, event: ev, group: g, groupRaw: gRaw, entry: ent });
  }
  res.unknownEventSamples = [...unknown];
  res.ok = true;
  return res;
}

function codeEvent(v: any, ev: Set<string>, ce: Set<string>): 0 | 1 | null {
  if (v === null || v === undefined) return null;
  const k = (typeof v === "boolean" ? String(v) : String(v)).trim().toLowerCase();
  const isE = ev.has(k), isC = ce.has(k);
  if (isE && !isC) return 1;
  if (isC && !isE) return 0;
  return null; // unknown or ambiguous (listed in both)
}
