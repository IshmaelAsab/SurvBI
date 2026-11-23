// Visual settings: defaults, parsing from dataView.metadata.objects, and the Format-pane model.
// Written without powerbi-visuals-utils-formattingmodel (npm was unavailable); the JSON shape
// follows the API 5.x FormattingModel contract (cards -> groups -> slices).

export type Measure = "S" | "F" | "H";

export interface Settings {
  survival: { measure: Measure; showCI: boolean; confLevel: string; showCensor: boolean; zoomY: boolean; showMedian: boolean };
  eventCoding: { eventValues: string; censorValues: string };
  riskTable: { show: boolean; tickInterval: number };
  support: { minAtRisk: number; fadeTail: boolean; landmark: number };
  axes: { timeUnit: string; maxTime: number };
  cohorts: { maxCohorts: number; showLogRank: boolean };
  text: { textSize: number; autoScale: boolean };
}

export function defaultSettings(): Settings {
  return {
    survival: { measure: "S", showCI: true, confLevel: "0.95", showCensor: true, zoomY: false, showMedian: true },
    eventCoding: { eventValues: "Yes, 1, True", censorValues: "No, 0, False" },
    riskTable: { show: true, tickInterval: 0 },
    support: { minAtRisk: 20, fadeTail: true, landmark: 0 },
    axes: { timeUnit: "", maxTime: 0 },
    cohorts: { maxCohorts: 8, showLogRank: true },
    text: { textSize: 12, autoScale: true },
  };
}

export function parseSettings(objects: any): Settings {
  const s = defaultSettings() as any;
  if (objects) {
    for (const card of Object.keys(s)) {
      const o = objects[card];
      if (!o) continue;
      for (const prop of Object.keys(s[card])) {
        const v = o[prop];
        if (v === undefined || v === null) continue;
        if (typeof s[card][prop] === typeof v) s[card][prop] = v;
      }
    }
  }
  // sanitise
  if (!["S", "F", "H"].includes(s.survival.measure)) s.survival.measure = "S";
  if (!["0.9", "0.95", "0.99"].includes(s.survival.confLevel)) s.survival.confLevel = "0.95";
  s.support.minAtRisk = clampInt(s.support.minAtRisk, 0, 100000, 20);
  s.cohorts.maxCohorts = clampInt(s.cohorts.maxCohorts, 1, 20, 8);
  s.riskTable.tickInterval = Number.isFinite(s.riskTable.tickInterval) && s.riskTable.tickInterval > 0 ? s.riskTable.tickInterval : 0;
  s.text.textSize = Number.isFinite(s.text.textSize) ? Math.max(6, Math.min(40, s.text.textSize)) : 12;
  s.support.landmark = Number.isFinite(s.support.landmark) && s.support.landmark > 0 ? s.support.landmark : 0;
  s.axes.maxTime = Number.isFinite(s.axes.maxTime) && s.axes.maxTime > 0 ? s.axes.maxTime : 0;
  return s as Settings;
}

function clampInt(v: number, lo: number, hi: number, dflt: number) {
  if (!Number.isFinite(v)) return dflt;
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

// ---------- Format pane ----------
type Slice = { uid: string; displayName: string; description?: string; control: { type: string; properties: any } };
const d = (objectName: string, propertyName: string) => ({ objectName, propertyName });
const toggle = (o: string, p: string, name: string, value: boolean, description?: string): Slice =>
  ({ uid: `${o}-${p}`, displayName: name, description, control: { type: "ToggleSwitch", properties: { descriptor: d(o, p), value } } });
const dropdown = (o: string, p: string, name: string, value: string): Slice =>
  ({ uid: `${o}-${p}`, displayName: name, control: { type: "Dropdown", properties: { descriptor: d(o, p), value } } });
const text = (o: string, p: string, name: string, value: string, placeholder: string, description?: string): Slice =>
  ({ uid: `${o}-${p}`, displayName: name, description, control: { type: "TextInput", properties: { descriptor: d(o, p), value, placeholder } } });
const num = (o: string, p: string, name: string, value: number, min: number, max: number, description?: string): Slice =>
  ({ uid: `${o}-${p}`, displayName: name, description, control: { type: "NumUpDown", properties: { descriptor: d(o, p), value, options: { minValue: { type: 0, value: min }, maxValue: { type: 1, value: max } } } } });

function card(name: string, displayName: string, slices: Slice[], description?: string) {
  return {
    uid: `${name}-card`, displayName, description,
    groups: [{ uid: `${name}-group`, displayName: undefined as any, slices }],
    revertToDefaultDescriptors: slices.map(s => s.control.properties.descriptor),
  };
}

export function formattingModel(s: Settings) {
  return {
    cards: [
      card("text", "Text", [
        num("text", "textSize", "Text size (pt)", s.text.textSize, 6, 40,
          "Base size of all text in the visual."),
        toggle("text", "autoScale", "Scale with visual size", s.text.autoScale,
          "Grows text, lines and spacing when the visual is large and shrinks them (to a readable minimum) when it is small."),
      ]),
      card("survival", "Survival curve", [
        dropdown("survival", "measure", "Display", s.survival.measure),
        toggle("survival", "showCI", "Confidence band", s.survival.showCI),
        dropdown("survival", "confLevel", "Confidence level", s.survival.confLevel),
        toggle("survival", "showCensor", "Censor marks", s.survival.showCensor),
        toggle("survival", "showMedian", "Median marker", s.survival.showMedian),
        toggle("survival", "zoomY", "Zoom y-axis to data", s.survival.zoomY),
      ]),
      card("eventCoding", "Churn coding", [
        text("eventCoding", "eventValues", "Churn (event) values", s.eventCoding.eventValues, "Yes, 1, True",
          "Comma-separated values of the churn field that mean the customer churned."),
        text("eventCoding", "censorValues", "Not churned (censored) values", s.eventCoding.censorValues, "No, 0, False",
          "Comma-separated values meaning the customer is still active at their tenure (right-censored)."),
      ]),
      card("riskTable", "Numbers at risk", [
        toggle("riskTable", "show", "Show table", s.riskTable.show),
        num("riskTable", "tickInterval", "Tick interval (0 = auto)", s.riskTable.tickInterval, 0, 100000),
      ]),
      card("support", "Tail support", [
        num("support", "minAtRisk", "Warn below N at risk", s.support.minAtRisk, 0, 100000,
          "Report policy, not a statistical constant: the curve is faded where fewer customers remain at risk."),
        toggle("support", "fadeTail", "Fade low-support stretches", s.support.fadeTail),
        num("support", "landmark", "Landmark: condition on tenure > (0 = off)", s.support.landmark, 0, 1e9,
          "Estimate survival conditional on remaining a customer beyond this tenure. Recommended with delayed entry, where early risk sets are small."),
      ]),
      card("axes", "Time axis", [
        text("axes", "timeUnit", "Time unit label", s.axes.timeUnit, "months"),
        num("axes", "maxTime", "Axis max (0 = observed)", s.axes.maxTime, 0, 1e9,
          "Truncates the display only; curves never extend beyond their observed follow-up."),
      ]),
      card("cohorts", "Cohorts", [
        num("cohorts", "maxCohorts", "Max cohorts shown", s.cohorts.maxCohorts, 1, 20),
        toggle("cohorts", "showLogRank", "Log-rank test", s.cohorts.showLogRank),
      ]),
    ],
  };
}

export function splitValues(list: string): string[] {
  return list.split(",").map(x => x.trim().toLowerCase()).filter(x => x.length > 0);
}
