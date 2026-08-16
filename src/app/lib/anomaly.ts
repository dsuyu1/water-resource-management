// ─────────────────────────────────────────────────────────────────────────────
// Anomaly detection.
//
// Two detectors run over the meter telemetry:
//
//   LEAK-NET   minimum-night-flow analysis on the potable side. A leak runs at
//              a constant rate around the clock, so it lifts the 03:00 trough
//              far more than it lifts the daily average. Comparing each
//              district's night ratio against its peer cohort finds losses that
//              are invisible in the headline consumption number.
//
//   INFLOW-RDII rainfall-derived inflow & infiltration on the wastewater side.
//              Correlates wet-weather flow against rainfall depth to size how
//              much stormwater is getting into the sanitary system through
//              cracked joints, bad laterals and illicit connections.
//
// IMPORTANT: these are deterministic statistical detectors over demo data, not
// trained ML models. They read only what a real deployment would have — the
// meter history — and never the injected ground truth in flow.ts, so they do
// produce the occasional false positive, which is what makes triage worth
// having. Swap in real model inference behind the same Finding interface.
// ─────────────────────────────────────────────────────────────────────────────

import { METERS, METERS_BY_ID, type Meter, type MeterKind } from "./network";
import { TODAY, baseGpm, meterHistory, rainfallFor, type MeterDay } from "./flow";
import { severityFor, type SeverityKey } from "./severity";

export type DetectorId = "LEAK-NET" | "INFLOW-RDII" | "SENSOR-QA";

export const DETECTORS: Record<DetectorId, { name: string; version: string; blurb: string }> = {
  "LEAK-NET": {
    name: "Leak Detection",
    version: "v2.4.1",
    blurb: "Minimum-night-flow residual analysis across the potable distribution network.",
  },
  "INFLOW-RDII": {
    name: "Excess & Inflow",
    version: "v1.8.0",
    blurb: "Rainfall-derived inflow & infiltration response on wastewater collection mains.",
  },
  "SENSOR-QA": {
    name: "Sensor Integrity",
    version: "v1.2.3",
    blurb: "Flatline, drift and dropout screening on incoming telemetry.",
  },
};

/** One explainable contribution to a score. */
export interface Feature {
  label: string;
  /** Human-readable observed value. */
  value: string;
  /** How much this pushed the score, 0–1. */
  weight: number;
}

export interface Finding {
  meterId: string;
  detector: DetectorId;
  /** 0–10. */
  score: number;
  severity: SeverityKey;
  /** 0–1 — how much history backs the call. */
  confidence: number;
  headline: string;
  features: Feature[];
  /** Estimated water lost or stormwater admitted, gallons per day. */
  impactGpd: number;
  /** Day the signal first crossed threshold. */
  firstSeen: Date;
}

const HISTORY_DAYS = 28;
const RDII_DAYS = 75;

// ─── Cohort statistics ───────────────────────────────────────────────────────

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Median absolute deviation — a robust spread that outliers can't inflate. */
function mad(xs: number[], med: number): number {
  return median(xs.map((x) => Math.abs(x - med)));
}

interface Cohort {
  medianNightRatio: number;
  sigma: number;
}

/**
 * Peer baseline per meter class. Using the cohort rather than each meter's own
 * past matters: a district that has been leaking for two years looks perfectly
 * stable against its own history.
 */
function buildCohorts(asOf: Date): Record<string, Cohort> {
  const out: Record<string, Cohort> = {};
  const kinds: MeterKind[] = ["district", "distribution", "wastewater", "lift-station"];
  for (const kind of kinds) {
    const ratios = METERS
      .filter((m) => m.kind === kind)
      .map((m) => median(meterHistory(m.id, asOf, 7).map((d) => d.nightRatio)));
    const med = median(ratios);
    out[kind] = {
      medianNightRatio: med,
      // 1.4826 rescales MAD to a normal-equivalent standard deviation.
      sigma: Math.max(0.012, mad(ratios, med) * 1.4826),
    };
  }
  return out;
}

// ─── LEAK-NET ────────────────────────────────────────────────────────────────

const LEAK_RECENT_DAYS = 7;

function detectLeak(m: Meter, hist: MeterDay[], cohort: Cohort): Finding | null {
  // A short recent window against a longer baseline. Median over a fortnight
  // would half-swallow a main that failed last Tuesday.
  const recent = hist.slice(-LEAK_RECENT_DAYS);
  const ratios = recent.map((d) => d.nightRatio);
  const nightRatio = median(ratios);
  const z = (nightRatio - cohort.medianNightRatio) / cohort.sigma;
  if (z < 2) return null;

  // Trend against the older half of the window separates a main that just
  // failed from one that has been weeping for months.
  const baseline = median(hist.slice(0, 14).map((d) => d.nightRatio));
  const trend = nightRatio - baseline;

  // How consistently it sits above the cohort — one bad night is noise.
  const threshold = cohort.medianNightRatio + cohort.sigma * 2;
  const persistence = ratios.filter((r) => r > threshold).length / ratios.length;

  // Old, brittle pipe raises prior probability but never creates a finding by
  // itself — it only sharpens a signal the telemetry already shows.
  const age = TODAY.getFullYear() - m.installYear;
  const agePrior = Math.min(1, Math.max(0, (age - 8) / 30));

  const avgGpm = median(recent.map((d) => d.avgGpm));
  const excessGpm = Math.max(0, (nightRatio - cohort.medianNightRatio) * avgGpm);
  const impactGpd = Math.round(excessGpm * 1440);
  // Volume matters as much as statistical confidence: a crew dispatched to the
  // biggest loss beats a crew dispatched to the cleanest signal.
  const impactWeight = Math.min(1, impactGpd / 600_000);

  const zScore = Math.min(1, z / 9);
  const raw =
    zScore * 0.34 +
    impactWeight * 0.24 +
    persistence * 0.18 +
    Math.min(1, Math.max(0, trend / 0.09)) * 0.15 +
    agePrior * 0.09;
  const score = Math.round(Math.min(10, raw * 11.5) * 10) / 10;
  if (score < 2) return null;

  // Walk back to the first day the ratio broke the threshold.
  let firstSeen = hist[hist.length - 1].date;
  for (const d of hist) {
    if (d.nightRatio > threshold) { firstSeen = d.date; break; }
  }

  const sudden = trend > 0.04;
  return {
    meterId: m.id,
    detector: "LEAK-NET",
    score,
    severity: severityFor(score).key,
    confidence: Math.round(Math.min(0.98, 0.42 + persistence * 0.4 + Math.min(1, z / 8) * 0.18) * 100) / 100,
    headline: sudden
      ? `Step change in night flow — probable main break downstream of ${m.tag}`
      : `Sustained night-flow excess at ${m.tag} — background leakage`,
    features: [
      { label: "Night-flow z-score", value: `${z.toFixed(1)}σ above ${m.kind} cohort`, weight: zScore },
      { label: "Minimum night flow", value: `${(nightRatio * avgGpm).toFixed(0)} GPM (${(nightRatio * 100).toFixed(0)}% of ADF)`, weight: Math.min(1, nightRatio / 0.6) },
      { label: "Estimated loss", value: `${Math.round(impactGpd / 1000).toLocaleString()}k gal/day`, weight: impactWeight },
      { label: "Persistence", value: `${Math.round(persistence * 100)}% of last ${LEAK_RECENT_DAYS} nights`, weight: persistence },
      { label: "Trend vs baseline", value: `${trend >= 0 ? "+" : ""}${(trend * 100).toFixed(1)} pts`, weight: Math.min(1, Math.abs(trend) / 0.09) },
      { label: "Asset age prior", value: `${age} yr ${m.kind === "district" ? "district" : "branch"} main`, weight: agePrior },
    ],
    impactGpd,
    firstSeen,
  };
}

// ─── INFLOW-RDII ─────────────────────────────────────────────────────────────

function detectInflow(m: Meter, asOf: Date): Finding | null {
  const hist = meterHistory(m.id, asOf, RDII_DAYS);
  // Wet/dry is judged on rain over this basin, not city-wide: a storm cell that
  // tracked across the north side tells you nothing about a southern collector,
  // and averaging it in is how real RDII studies get the response wrong.
  const wet = hist.filter((d) => d.localRainIn >= 0.12);
  const dry = hist.filter((d) => d.localRainIn < 0.02);
  if (wet.length < 3 || dry.length < 10) return null;

  const dryAvg = median(dry.map((d) => d.avgGpm));
  if (dryAvg <= 0) return null;

  // Response coefficient: extra flow per inch of rain, as a multiple of dry-
  // weather average. Above ~0.4 the collection system is taking on real water.
  const responses = wet.map((d) => (d.avgGpm - dryAvg) / dryAvg / Math.max(0.12, d.localRainIn));
  const response = median(responses);
  if (response < 0.25) return null;

  // Peaking factor is what actually overflows a manhole.
  const peakFactor = Math.max(...wet.map((d) => d.peakGpm)) / dryAvg;
  // Total stormwater admitted over the window, expressed as a daily rate.
  const excessGal = wet.reduce((s, d) => s + Math.max(0, d.residualGallons), 0);
  const impactGpd = Math.round(excessGal / Math.max(1, wet.length));

  const respN = Math.min(1, response / 2.6);
  const peakN = Math.min(1, Math.max(0, (peakFactor - 1.6) / 3.4));
  const consistency = responses.filter((r) => r > 0.25).length / responses.length;

  const raw = respN * 0.5 + peakN * 0.28 + consistency * 0.22;
  const score = Math.round(Math.min(10, raw * 11) * 10) / 10;
  if (score < 2) return null;

  // Inflow is a chronic condition, not an event: the finding is dated from the
  // most recent storm that demonstrated it, which is also the evidence a crew
  // would go and look at.
  const lastWet = [...wet].sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  return {
    meterId: m.id,
    detector: "INFLOW-RDII",
    score,
    severity: severityFor(score).key,
    confidence: Math.round(Math.min(0.97, 0.4 + consistency * 0.38 + Math.min(1, wet.length / 10) * 0.2) * 100) / 100,
    headline: peakFactor > 3.5
      ? `Severe wet-weather surcharge at ${m.tag} — overflow risk during storms`
      : `Rainfall-derived inflow at ${m.tag} — stormwater entering sanitary main`,
    features: [
      { label: "Inflow response", value: `${response.toFixed(2)}× dry-weather flow per inch`, weight: respN },
      { label: "Wet-weather peaking", value: `${peakFactor.toFixed(1)}× dry-weather average`, weight: peakN },
      { label: "Storm consistency", value: `${Math.round(consistency * 100)}% of ${wet.length} rain events`, weight: consistency },
      { label: "Rain over basin", value: `${wet.reduce((s, d) => s + d.localRainIn, 0).toFixed(1)} in across ${wet.length} storms`, weight: Math.min(1, wet.length / 12) },
    ],
    impactGpd,
    firstSeen: lastWet.date,
  };
}

// ─── SENSOR-QA ───────────────────────────────────────────────────────────────

function detectSensor(m: Meter, hist: MeterDay[]): Finding | null {
  const recent = hist.slice(-10);
  if (recent.length < 5) return null;

  // Flatline: a healthy meter swings between night and peak every single day.
  const spreads = recent.map((d) => (d.avgGpm > 0 ? (d.peakGpm - d.minNightGpm) / d.avgGpm : 0));
  const spread = median(spreads);
  if (spread < 0.25) {
    return {
      meterId: m.id,
      detector: "SENSOR-QA",
      score: 7.4,
      severity: severityFor(7.4).key,
      confidence: 0.93,
      headline: `${m.tag} reporting a flatline — transmitter or sensor fault`,
      features: [
        { label: "Diurnal spread", value: `${(spread * 100).toFixed(0)}% of average (expect 90–160%)`, weight: 1 },
        { label: "Days affected", value: `${recent.filter((_, i) => spreads[i] < 0.25).length} of last 10`, weight: 0.8 },
        { label: "Downstream impact", value: `${m.connections.toLocaleString()} connections unmonitored`, weight: 0.6 },
      ],
      impactGpd: 0,
      firstSeen: recent[0].date,
    };
  }

  // Drift: totals creeping away from the demand model with no matching change
  // in night flow — the signature of a miscalibrated meter, not a leak.
  const early = median(hist.slice(0, 7).map((d) => d.totalGallons / Math.max(1, d.expectedGallons)));
  const late = median(recent.map((d) => d.totalGallons / Math.max(1, d.expectedGallons)));
  const drift = late - early;
  const nightMoved = Math.abs(median(recent.map((d) => d.nightRatio)) - median(hist.slice(0, 7).map((d) => d.nightRatio)));
  if (drift > 0.07 && nightMoved < 0.02) {
    const score = Math.round(Math.min(10, 3 + drift * 26) * 10) / 10;
    return {
      meterId: m.id,
      detector: "SENSOR-QA",
      score,
      severity: severityFor(score).key,
      confidence: 0.81,
      headline: `${m.tag} drifting against demand model — calibration due`,
      features: [
        { label: "Registration drift", value: `+${(drift * 100).toFixed(1)}% over ${HISTORY_DAYS} days`, weight: Math.min(1, drift / 0.2) },
        { label: "Night flow unchanged", value: `${(nightMoved * 100).toFixed(1)} pts — rules out leakage`, weight: 0.7 },
        { label: "Last calibration", value: `${TODAY.getFullYear() - m.installYear} yr since install`, weight: 0.4 },
      ],
      impactGpd: 0,
      firstSeen: recent[0].date,
    };
  }

  return null;
}

// ─── Runner ──────────────────────────────────────────────────────────────────

const findingsCache = new Map<string, Finding[]>();

/** Run every detector across every meter, as of `asOf`. */
export function runDetectors(asOf: Date = TODAY): Finding[] {
  const key = asOf.toDateString();
  const hit = findingsCache.get(key);
  if (hit) return hit;

  const cohorts = buildCohorts(asOf);
  const out: Finding[] = [];

  for (const m of METERS) {
    const hist = meterHistory(m.id, asOf, HISTORY_DAYS);
    const sensor = detectSensor(m, hist);
    if (sensor) {
      // A meter that is lying gets reported as a meter that is lying — running
      // the hydraulic detectors on bad data just manufactures phantom leaks.
      out.push(sensor);
      continue;
    }
    if (m.kind === "district" || m.kind === "distribution") {
      const leak = detectLeak(m, hist, cohorts[m.kind]);
      if (leak) out.push(leak);
    } else {
      const inflow = detectInflow(m, asOf);
      if (inflow) out.push(inflow);
    }
  }

  out.sort((a, b) => b.score - a.score);
  findingsCache.set(key, out);
  return out;
}

/** Risk score per meter, 0 when nothing was flagged — used to paint the map. */
export function riskByMeter(asOf: Date = TODAY): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of METERS) out[m.id] = 0;
  for (const f of runDetectors(asOf)) {
    out[f.meterId] = Math.max(out[f.meterId] ?? 0, f.score);
  }
  return out;
}

/** Total estimated loss across all open leak findings, gallons per day. */
export function totalLeakLossGpd(asOf: Date = TODAY): number {
  return runDetectors(asOf)
    .filter((f) => f.detector === "LEAK-NET")
    .reduce((s, f) => s + f.impactGpd, 0);
}

/** Total estimated stormwater inflow across RDII findings, gallons per day. */
export function totalInflowGpd(asOf: Date = TODAY): number {
  return runDetectors(asOf)
    .filter((f) => f.detector === "INFLOW-RDII")
    .reduce((s, f) => s + f.impactGpd, 0);
}

/** Convenience for detail views. */
export function findingsForMeter(meterId: string, asOf: Date = TODAY): Finding[] {
  return runDetectors(asOf).filter((f) => f.meterId === meterId);
}

export function meterOf(finding: Finding): Meter {
  return METERS_BY_ID[finding.meterId];
}

/** Baseline flow for a meter, for "expected vs observed" copy. */
export function expectedGpm(meterId: string): number {
  return baseGpm(METERS_BY_ID[meterId]);
}
