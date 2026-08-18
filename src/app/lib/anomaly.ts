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
// Every threshold and weight comes from lib/detectorConfig.ts rather than being
// written into the arithmetic here, and each finding carries the version of the
// config that produced it — so a score can still be explained long after the
// tuning has moved on.
//
// IMPORTANT: these are deterministic statistical detectors over demo data, not
// trained ML models. They read only what a real deployment would have — the
// meter history — and never the injected ground truth in flow.ts, so they do
// produce the occasional false positive, which is what makes triage worth
// having. Swap in real model inference behind the same Finding interface.
// ─────────────────────────────────────────────────────────────────────────────

import { METERS, METERS_BY_ID, type Meter, type MeterKind } from "./network";
import {
  LEAK_EXPONENT_N1, REFERENCE_PSI, TODAY, baseGpm, meterHistory,
  normaliseToReferencePressure, type MeterDay,
} from "./flow";
import { severityFor, type SeverityKey } from "./severity";
import { selectCohort } from "./cohorts";
import {
  DEFAULT_DETECTOR_CONFIG, configVersion, fingerprint,
  type DetectorConfig, type LeakConfig, type RdiiConfig, type SensorConfig,
} from "./detectorConfig";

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
  /** Tuning in force when this score was produced. */
  configVersion: string;
}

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

export interface Cohort {
  /** Level baseline the z-score is measured against. */
  medianNightRatio: number;
  sigma: number;
  /** Peers used for the level baseline. */
  basis: "spatial" | "class";
  size: number;
  spanMiles: number;
  /**
   * Common-mode night-ratio movement across this meter's network neighbours.
   * Subtracted from the meter's own movement so regional demand cancels.
   */
  peerTrend: number;
  peerTrendCount: number;
  peerTrendSpanMiles: number;
}

/** Classes LEAK-NET scores. Sewer meters are handled by INFLOW-RDII instead. */
const LEAK_KINDS: MeterKind[] = ["district", "distribution"];

/**
 * Each meter's night ratio, medianed over the cohort window.
 *
 * Separated from cohort construction so tests can feed synthetic ratios through
 * the same statistics the detector uses — which is how the regional-shift
 * behaviour below is proven rather than asserted.
 */
export function cohortRatios(asOf: Date, cfg: LeakConfig): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of METERS) {
    if (!LEAK_KINDS.includes(m.kind)) continue;
    out[m.id] = median(meterHistory(m.id, asOf, cfg.cohortDays).map((d) => d.nightRatio));
  }
  return out;
}

/**
 * How far each meter's night ratio has moved — recent window against the older
 * baseline window, the same two windows detectLeak uses.
 *
 * This is the quantity a regional demand shift moves in common across a
 * neighbourhood, and the quantity a new leak moves for one district alone.
 */
export function meterTrends(asOf: Date, cfg: LeakConfig): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of METERS) {
    if (!LEAK_KINDS.includes(m.kind)) continue;
    const hist = meterHistory(m.id, asOf, cfg.historyDays);
    const recent = median(hist.slice(-cfg.recentDays).map((d) => d.nightRatio));
    const baseline = median(hist.slice(0, cfg.baselineDays).map((d) => d.nightRatio));
    out[m.id] = recent - baseline;
  }
  return out;
}

/**
 * Peer baselines per meter — two of them, doing two different jobs.
 *
 * LEVEL BASELINE — how high is this district's night flow, in absolute terms.
 * This uses the whole class, city-wide, and it deliberately does NOT use
 * neighbours. Pipe deterioration is spatially clustered: mains laid in the same
 * decade from the same material in the same soil fail together, so a leaking
 * district's neighbours are disproportionately leaking too. Measured on this
 * network, a faulted district's nearest ten peers are a median 50 % faulted
 * against a 28 % base rate — enough to drag the local median above the meter
 * being scored and hide it. A 69 GPM leak that reads 8.3σ against the class
 * baseline reads 1.5σ against its neighbours and disappears. Local baselines
 * get contaminated by exactly the thing they are meant to detect.
 *
 * TREND CORRECTION — how much has it moved lately, relative to its
 * neighbourhood. Here locality is the right instrument, because what
 * contaminates the level does not contaminate the change: chronic clustered
 * leakage is already in everyone's baseline, so it cancels out of the
 * difference. What a regional demand shift does — irrigation, a heatwave, a
 * school term — is move a whole neighbourhood's night ratio together, and
 * subtracting the neighbours' common movement removes it. A new leak moves one
 * district and not its neighbours, so it survives.
 *
 * That split is the point: city-wide for level, local for change.
 */
export function buildCohortsFrom(
  ratios: Record<string, number>,
  trends: Record<string, number>,
  cfg: LeakConfig,
): Record<string, Cohort> {
  const out: Record<string, Cohort> = {};

  for (const kind of LEAK_KINDS) {
    const group = METERS.filter((m) => m.kind === kind);
    const ids = group.map((m) => m.id);

    for (const m of group) {
      // Level baseline. A meter is never in its own baseline either way — the
      // original version let a leaking district inflate the median it was then
      // scored against.
      const levelPeers = cfg.cohortMode === "spatial"
        ? selectCohort(m.id, ids, {
            size: cfg.cohortSize,
            minSize: cfg.minCohortSize,
            radiusMiles: cfg.cohortRadiusMiles,
            sameKindOnly: true,
          })
        : { peerIds: ids.filter((id) => id !== m.id), basis: "class" as const, spanMiles: 0 };

      const peerRatios = levelPeers.peerIds
        .map((id) => ratios[id])
        .filter((v): v is number => Number.isFinite(v));
      const med = median(peerRatios);

      // Trend correction, always from network neighbours.
      const trendPeers = selectCohort(m.id, ids, {
        size: cfg.cohortSize,
        minSize: cfg.minCohortSize,
        radiusMiles: cfg.cohortRadiusMiles,
        sameKindOnly: true,
      });
      const peerTrendValues = trendPeers.peerIds
        .map((id) => trends[id])
        .filter((v): v is number => Number.isFinite(v));

      out[m.id] = {
        medianNightRatio: med,
        // 1.4826 rescales MAD to a normal-equivalent standard deviation.
        sigma: Math.max(cfg.minSigma, mad(peerRatios, med) * 1.4826),
        basis: levelPeers.basis,
        size: peerRatios.length,
        spanMiles: levelPeers.spanMiles,
        // Only correct where there are real neighbours to correct against.
        peerTrend: cfg.peerTrendCorrection && trendPeers.basis === "spatial"
          ? median(peerTrendValues)
          : 0,
        peerTrendCount: trendPeers.basis === "spatial" ? peerTrendValues.length : 0,
        peerTrendSpanMiles: trendPeers.spanMiles,
      };
    }
  }
  return out;
}

function buildCohorts(asOf: Date, cfg: LeakConfig): Record<string, Cohort> {
  return buildCohortsFrom(cohortRatios(asOf, cfg), meterTrends(asOf, cfg), cfg);
}

// ─── LEAK-NET ────────────────────────────────────────────────────────────────

function detectLeak(m: Meter, hist: MeterDay[], cohort: Cohort, cfg: LeakConfig, version: string): Finding | null {
  // A short recent window against a longer baseline. Median over a fortnight
  // would half-swallow a main that failed last Tuesday.
  const recent = hist.slice(-cfg.recentDays);
  const ratios = recent.map((d) => d.nightRatio);
  const nightRatio = median(ratios);

  // Excess above the peer baseline is the part attributable to a defect, and
  // it is the part that scales with pressure — the consumption underneath it
  // does not. So the correction is applied to the excess rather than to the
  // whole ratio, which would over-correct every district's legitimate night use.
  const nightPsi = median(recent.map((d) => d.nightPsi));
  const rawExcess = nightRatio - cohort.medianNightRatio;
  const excess = cfg.pressureNormalise && nightPsi > 0
    ? normaliseToReferencePressure(rawExcess, nightPsi)
    : rawExcess;

  const z = excess / cohort.sigma;
  if (z < cfg.minZ) return null;

  // Trend against the older half of the window separates a main that just
  // failed from one that has been weeping for months.
  const baseline = median(hist.slice(0, cfg.baselineDays).map((d) => d.nightRatio));
  const rawTrend = nightRatio - baseline;
  // Subtract whatever this meter's neighbourhood did in common. A heatwave
  // lifts the district and its neighbours together and nets to nothing here; a
  // leak lifts one district and survives.
  const trend = rawTrend - cohort.peerTrend;

  // How consistently it sits above the cohort — one bad night is noise.
  const threshold = cohort.medianNightRatio + cohort.sigma * cfg.persistenceSigma;
  const persistence = ratios.filter((r) => r > threshold).length / ratios.length;

  // Old, brittle pipe raises prior probability but never creates a finding by
  // itself — it only sharpens a signal the telemetry already shows.
  const age = TODAY.getFullYear() - m.installYear;
  const agePrior = Math.min(1, Math.max(0, (age - cfg.ageFloorYears) / cfg.ageSpanYears));

  const avgGpm = median(recent.map((d) => d.avgGpm));
  const excessGpm = Math.max(0, (nightRatio - cohort.medianNightRatio) * avgGpm);
  const impactGpd = Math.round(excessGpm * 1440);
  // Volume matters as much as statistical confidence: a crew dispatched to the
  // biggest loss beats a crew dispatched to the cleanest signal.
  const impactWeight = Math.min(1, impactGpd / cfg.impactCapGpd);

  const zScore = Math.min(1, z / cfg.zCap);
  const raw =
    zScore * cfg.weights.z +
    impactWeight * cfg.weights.impact +
    persistence * cfg.weights.persistence +
    Math.min(1, Math.max(0, trend / cfg.trendSpan)) * cfg.weights.trend +
    agePrior * cfg.weights.age;
  const score = Math.round(Math.min(10, raw * cfg.scoreScale) * 10) / 10;
  if (score < cfg.minScore) return null;

  // Walk back to the first day the ratio broke the threshold.
  let firstSeen = hist[hist.length - 1].date;
  for (const d of hist) {
    if (d.nightRatio > threshold) { firstSeen = d.date; break; }
  }

  const sudden = trend > cfg.suddenTrend;
  const conf = cfg.confidence;
  return {
    meterId: m.id,
    detector: "LEAK-NET",
    score,
    severity: severityFor(score).key,
    confidence: Math.round(
      Math.min(conf.max, conf.base + persistence * conf.persistence + Math.min(1, z / conf.zCap) * conf.z) * 100,
    ) / 100,
    headline: sudden
      ? `Step change in night flow — probable main break downstream of ${m.tag}`
      : `Sustained night-flow excess at ${m.tag} — background leakage`,
    features: [
      {
        label: "Night-flow z-score",
        value: cohort.basis === "spatial"
          ? `${z.toFixed(1)}σ above ${cohort.size} neighbouring ${m.kind}s within ${cohort.spanMiles.toFixed(1)} mi`
          : `${z.toFixed(1)}σ above ${cohort.size} ${m.kind} meters city-wide`,
        weight: zScore,
      },
      { label: "Minimum night flow", value: `${(nightRatio * avgGpm).toFixed(0)} GPM (${(nightRatio * 100).toFixed(0)}% of ADF)`, weight: Math.min(1, nightRatio / 0.6) },
      { label: "Estimated loss", value: `${Math.round(impactGpd / 1000).toLocaleString()}k gal/day`, weight: impactWeight },
      { label: "Persistence", value: `${Math.round(persistence * 100)}% of last ${cfg.recentDays} nights`, weight: persistence },
      {
        label: "Trend vs baseline",
        value: cohort.peerTrendCount > 0
          ? `${trend >= 0 ? "+" : ""}${(trend * 100).toFixed(1)} pts after removing ${(cohort.peerTrend * 100 >= 0 ? "+" : "")}${(cohort.peerTrend * 100).toFixed(1)} common to ${cohort.peerTrendCount} neighbours`
          : `${trend >= 0 ? "+" : ""}${(trend * 100).toFixed(1)} pts`,
        weight: Math.min(1, Math.abs(trend) / cfg.trendSpan),
      },
      { label: "Asset age prior", value: `${age} yr ${m.kind === "district" ? "district" : "branch"} main`, weight: agePrior },
      {
        label: "Night pressure",
        value: cfg.pressureNormalise
          ? `${nightPsi.toFixed(0)} psi — excess restated at ${REFERENCE_PSI} psi for comparison`
          : `${nightPsi.toFixed(0)} psi`,
        // Context for the score rather than a contribution to it: pressure
        // scales the loss, it does not by itself indicate a defect.
        weight: 0,
      },
    ],
    impactGpd,
    firstSeen,
    configVersion: version,
  };
}

// ─── INFLOW-RDII ─────────────────────────────────────────────────────────────

function detectInflow(m: Meter, asOf: Date, cfg: RdiiConfig, version: string): Finding | null {
  const hist = meterHistory(m.id, asOf, cfg.historyDays);
  // Wet/dry is judged on rain over this basin, not city-wide: a storm cell that
  // tracked across the north side tells you nothing about a southern collector,
  // and averaging it in is how real RDII studies get the response wrong.
  const wet = hist.filter((d) => d.localRainIn >= cfg.wetThresholdIn);
  const dry = hist.filter((d) => d.localRainIn < cfg.dryThresholdIn);
  if (wet.length < cfg.minWetDays || dry.length < cfg.minDryDays) return null;

  const dryAvg = median(dry.map((d) => d.avgGpm));
  if (dryAvg <= 0) return null;

  // Response coefficient: extra flow per inch of rain, as a multiple of dry-
  // weather average. Above ~0.4 the collection system is taking on real water.
  const responses = wet.map((d) => (d.avgGpm - dryAvg) / dryAvg / Math.max(cfg.wetThresholdIn, d.localRainIn));
  const response = median(responses);
  if (response < cfg.minResponse) return null;

  // Peaking factor is what actually overflows a manhole.
  const peakFactor = Math.max(...wet.map((d) => d.peakGpm)) / dryAvg;
  // Total stormwater admitted over the window, expressed as a daily rate.
  const excessGal = wet.reduce((s, d) => s + Math.max(0, d.residualGallons), 0);
  const impactGpd = Math.round(excessGal / Math.max(1, wet.length));

  const respN = Math.min(1, response / cfg.responseCap);
  const peakN = Math.min(1, Math.max(0, (peakFactor - cfg.peakFloor) / cfg.peakSpan));
  const consistency = responses.filter((r) => r > cfg.minResponse).length / responses.length;

  const raw = respN * cfg.weights.response + peakN * cfg.weights.peak + consistency * cfg.weights.consistency;
  const score = Math.round(Math.min(10, raw * cfg.scoreScale) * 10) / 10;
  if (score < cfg.minScore) return null;

  // Inflow is a chronic condition, not an event: the finding is dated from the
  // most recent storm that demonstrated it, which is also the evidence a crew
  // would go and look at.
  const lastWet = [...wet].sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  const conf = cfg.confidence;
  return {
    meterId: m.id,
    detector: "INFLOW-RDII",
    score,
    severity: severityFor(score).key,
    confidence: Math.round(
      Math.min(conf.max, conf.base + consistency * conf.consistency + Math.min(1, wet.length / conf.wetCap) * conf.wet) * 100,
    ) / 100,
    headline: peakFactor > cfg.severePeakFactor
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
    configVersion: version,
  };
}

// ─── SENSOR-QA ───────────────────────────────────────────────────────────────

function detectSensor(m: Meter, hist: MeterDay[], cfg: SensorConfig, historyDays: number, version: string): Finding | null {
  const recent = hist.slice(-cfg.recentDays);
  if (recent.length < cfg.minDays) return null;

  // Flatline: a healthy meter swings between night and peak every single day.
  const spreads = recent.map((d) => (d.avgGpm > 0 ? (d.peakGpm - d.minNightGpm) / d.avgGpm : 0));
  const spread = median(spreads);
  if (spread < cfg.flatlineSpread) {
    return {
      meterId: m.id,
      detector: "SENSOR-QA",
      score: cfg.flatlineScore,
      severity: severityFor(cfg.flatlineScore).key,
      confidence: cfg.flatlineConfidence,
      headline: `${m.tag} reporting a flatline — transmitter or sensor fault`,
      features: [
        { label: "Diurnal spread", value: `${(spread * 100).toFixed(0)}% of average (expect 90–160%)`, weight: 1 },
        { label: "Days affected", value: `${recent.filter((_, i) => spreads[i] < cfg.flatlineSpread).length} of last ${cfg.recentDays}`, weight: 0.8 },
        { label: "Downstream impact", value: `${m.connections.toLocaleString()} connections unmonitored`, weight: 0.6 },
      ],
      impactGpd: 0,
      firstSeen: recent[0].date,
      configVersion: version,
    };
  }

  // Drift: totals creeping away from the demand model with no matching change
  // in night flow — the signature of a miscalibrated meter, not a leak.
  const early = median(hist.slice(0, cfg.driftBaselineDays).map((d) => d.totalGallons / Math.max(1, d.expectedGallons)));
  const late = median(recent.map((d) => d.totalGallons / Math.max(1, d.expectedGallons)));
  const drift = late - early;
  const nightMoved = Math.abs(
    median(recent.map((d) => d.nightRatio)) - median(hist.slice(0, cfg.driftBaselineDays).map((d) => d.nightRatio)),
  );
  if (drift > cfg.driftThreshold && nightMoved < cfg.nightMoveMax) {
    const score = Math.round(Math.min(10, cfg.driftScoreBase + drift * cfg.driftScoreScale) * 10) / 10;
    return {
      meterId: m.id,
      detector: "SENSOR-QA",
      score,
      severity: severityFor(score).key,
      confidence: cfg.driftConfidence,
      headline: `${m.tag} drifting against demand model — calibration due`,
      features: [
        { label: "Registration drift", value: `+${(drift * 100).toFixed(1)}% over ${historyDays} days`, weight: Math.min(1, drift / 0.2) },
        { label: "Night flow unchanged", value: `${(nightMoved * 100).toFixed(1)} pts — rules out leakage`, weight: 0.7 },
        { label: "Last calibration", value: `${TODAY.getFullYear() - m.installYear} yr since install`, weight: 0.4 },
      ],
      impactGpd: 0,
      firstSeen: recent[0].date,
      configVersion: version,
    };
  }

  return null;
}

// ─── Runner ──────────────────────────────────────────────────────────────────

// Keyed by date *and* config fingerprint, so retuning invalidates the cache
// rather than serving stale scores. Capped: the timeline scrubber would
// otherwise grow this for the life of the session.
const FINDINGS_CACHE_LIMIT = 64;
const findingsCache = new Map<string, Finding[]>();

function cacheGet(key: string): Finding[] | undefined {
  const hit = findingsCache.get(key);
  if (hit) {
    // Refresh recency — Map preserves insertion order, so re-inserting moves it
    // to the end and keeps the oldest key at the front for eviction.
    findingsCache.delete(key);
    findingsCache.set(key, hit);
  }
  return hit;
}

function cacheSet(key: string, value: Finding[]): void {
  findingsCache.set(key, value);
  while (findingsCache.size > FINDINGS_CACHE_LIMIT) {
    const oldest = findingsCache.keys().next().value;
    if (oldest === undefined) break;
    findingsCache.delete(oldest);
  }
}

/** Drop everything — used by tests, and after a config reset. */
export function clearFindingsCache(): void {
  findingsCache.clear();
}

/** Run every detector across every meter, as of `asOf`. */
export function runDetectors(
  asOf: Date = TODAY,
  config: DetectorConfig = DEFAULT_DETECTOR_CONFIG,
): Finding[] {
  const key = `${asOf.toDateString()}|${fingerprint(config)}`;
  const hit = cacheGet(key);
  if (hit) return hit;

  const version = configVersion(config);
  const cohorts = buildCohorts(asOf, config.leak);
  const out: Finding[] = [];

  for (const m of METERS) {
    const hist = meterHistory(m.id, asOf, config.leak.historyDays);
    const sensor = detectSensor(m, hist, config.sensor, config.leak.historyDays, version);
    if (sensor) {
      // A meter that is lying gets reported as a meter that is lying — running
      // the hydraulic detectors on bad data just manufactures phantom leaks.
      out.push(sensor);
      continue;
    }
    if (m.kind === "district" || m.kind === "distribution") {
      const leak = detectLeak(m, hist, cohorts[m.id], config.leak, version);
      if (leak) out.push(leak);
    } else {
      const inflow = detectInflow(m, asOf, config.rdii, version);
      if (inflow) out.push(inflow);
    }
  }

  out.sort((a, b) => b.score - a.score);
  cacheSet(key, out);
  return out;
}

/** Risk score per meter, 0 when nothing was flagged — used to paint the map. */
export function riskByMeter(asOf: Date = TODAY, config?: DetectorConfig): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of METERS) out[m.id] = 0;
  for (const f of runDetectors(asOf, config)) {
    out[f.meterId] = Math.max(out[f.meterId] ?? 0, f.score);
  }
  return out;
}

/** Total estimated loss across all open leak findings, gallons per day. */
export function totalLeakLossGpd(asOf: Date = TODAY, config?: DetectorConfig): number {
  return runDetectors(asOf, config)
    .filter((f) => f.detector === "LEAK-NET")
    .reduce((s, f) => s + f.impactGpd, 0);
}

/** Total estimated stormwater inflow across RDII findings, gallons per day. */
export function totalInflowGpd(asOf: Date = TODAY, config?: DetectorConfig): number {
  return runDetectors(asOf, config)
    .filter((f) => f.detector === "INFLOW-RDII")
    .reduce((s, f) => s + f.impactGpd, 0);
}

/** Convenience for detail views. */
export function findingsForMeter(meterId: string, asOf: Date = TODAY, config?: DetectorConfig): Finding[] {
  return runDetectors(asOf, config).filter((f) => f.meterId === meterId);
}

export function meterOf(finding: Finding): Meter {
  return METERS_BY_ID[finding.meterId];
}

/** Baseline flow for a meter, for "expected vs observed" copy. */
export function expectedGpm(meterId: string): number {
  return baseGpm(METERS_BY_ID[meterId]);
}
