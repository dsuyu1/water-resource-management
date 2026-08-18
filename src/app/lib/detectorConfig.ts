// ─────────────────────────────────────────────────────────────────────────────
// Detector configuration.
//
// Every threshold and weight that decides whether a crew gets dispatched lives
// here rather than as a literal inside anomaly.ts. Two reasons:
//
//   Tuning     Austin's night-flow distribution is not El Paso's. A second
//              utility should be a config change, not a code change.
//
//   Reproducibility  A finding carries the version of the config that produced
//              it. Eighteen months later, "why did this alert fire" is
//              answerable, because the constants that produced the score are
//              still recoverable. A regulator will ask; so will a lawyer.
//
// The version is derived from the content, so any edit bumps it automatically —
// there is no way to change a threshold and forget to change the version.
// ─────────────────────────────────────────────────────────────────────────────

export interface LeakConfig {
  /** Days of history the detector reads. */
  historyDays: number;
  /** Recent window compared against the longer baseline. */
  recentDays: number;
  /** Baseline window, taken from the head of the history. */
  baselineDays: number;
  /** Days of history used to build each peer cohort. */
  cohortDays: number;
  /**
   * How peers are chosen.
   *
   * `spatial` compares a district against its nearest neighbours along the pipe
   * network, which cancels regional demand shifts — a heatwave over the north
   * side lifts a northern district and its northern neighbours together, so
   * none of them look anomalous, while a leak lifts one district alone.
   *
   * `class` is the older behaviour: every meter of the same class, city-wide.
   * Kept so the two can be compared, and as a fallback for a network that has
   * not been digitised well enough to supply neighbours.
   */
  cohortMode: "spatial" | "class";
  /**
   * Subtract the neighbourhood's common night-ratio movement from each meter's
   * own, so a regional demand shift cancels instead of scoring.
   */
  peerTrendCorrection: boolean;
  /**
   * Express a district's night-flow excess at a reference pressure before
   * scoring it. Leak flow goes with pressure to the N1 power, so an 88 psi
   * district loses more than a 58 psi one through an identical defect;
   * correcting for that scores condition rather than operating point.
   */
  pressureNormalise: boolean;
  /** Peers to aim for in a spatial cohort. */
  cohortSize: number;
  /** Below this many spatial peers, fall back to the class-wide baseline. */
  minCohortSize: number;
  /** Network distance beyond which a meter is not a neighbour, miles. */
  cohortRadiusMiles: number;
  /** Floor on cohort spread, so a tight cohort can't manufacture huge z-scores. */
  minSigma: number;
  /** Below this many sigma above cohort, nothing is reported. */
  minZ: number;
  /** Sigma multiple defining the "above threshold" night used for persistence. */
  persistenceSigma: number;
  /** z is normalised against this before weighting. */
  zCap: number;
  /** Loss at which the impact term saturates, gallons/day. */
  impactCapGpd: number;
  /** Trend at which the trend term saturates, night-ratio points. */
  trendSpan: number;
  /** Pipe age below which the age prior contributes nothing, years. */
  ageFloorYears: number;
  /** Years over which the age prior climbs from 0 to 1. */
  ageSpanYears: number;
  weights: { z: number; impact: number; persistence: number; trend: number; age: number };
  /** Raw 0–1 score is multiplied by this to reach the 0–10 scale. */
  scoreScale: number;
  /** Findings below this score are dropped. */
  minScore: number;
  /** Trend above this reads as a step change rather than background leakage. */
  suddenTrend: number;
  confidence: { base: number; persistence: number; z: number; zCap: number; max: number };
}

export interface RdiiConfig {
  historyDays: number;
  /** Daily rain over the basin at or above this counts as a wet day, inches. */
  wetThresholdIn: number;
  /** Below this counts as a dry day, inches. */
  dryThresholdIn: number;
  minWetDays: number;
  minDryDays: number;
  /** Response coefficient below this is normal infiltration, not a finding. */
  minResponse: number;
  /** Response at which the response term saturates. */
  responseCap: number;
  /** Peaking factor below which the peak term contributes nothing. */
  peakFloor: number;
  /** Range over which the peak term climbs from 0 to 1. */
  peakSpan: number;
  weights: { response: number; peak: number; consistency: number };
  scoreScale: number;
  minScore: number;
  /** Peaking factor above which the headline warns about overflow. */
  severePeakFactor: number;
  confidence: { base: number; consistency: number; wet: number; wetCap: number; max: number };
}

export interface SensorConfig {
  /** Days of recent history screened for a flatline. */
  recentDays: number;
  /** Fewer readings than this and the screen is skipped. */
  minDays: number;
  /** Diurnal spread below this share of average reads as a dead transmitter. */
  flatlineSpread: number;
  flatlineScore: number;
  flatlineConfidence: number;
  /** Days at the head of the history used as the drift baseline. */
  driftBaselineDays: number;
  /** Registration drift above this, with night flow unmoved, reads as calibration. */
  driftThreshold: number;
  /** Night-ratio movement below this is what rules out a real leak. */
  nightMoveMax: number;
  driftScoreBase: number;
  driftScoreScale: number;
  driftConfidence: number;
}

export interface DetectorConfig {
  leak: LeakConfig;
  rdii: RdiiConfig;
  sensor: SensorConfig;
}

export const DEFAULT_DETECTOR_CONFIG: DetectorConfig = {
  leak: {
    historyDays: 28,
    recentDays: 7,
    baselineDays: 14,
    cohortDays: 7,
    // City-wide for the level. Spatial baselines get contaminated here because
    // deterioration is spatially clustered — see buildCohortsFrom.
    cohortMode: "class",
    peerTrendCorrection: true,
    pressureNormalise: true,
    cohortSize: 10,
    minCohortSize: 6,
    cohortRadiusMiles: 12,
    minSigma: 0.012,
    minZ: 2,
    persistenceSigma: 2,
    zCap: 9,
    impactCapGpd: 600_000,
    trendSpan: 0.09,
    ageFloorYears: 8,
    ageSpanYears: 30,
    weights: { z: 0.34, impact: 0.24, persistence: 0.18, trend: 0.15, age: 0.09 },
    scoreScale: 11.5,
    minScore: 2,
    suddenTrend: 0.04,
    confidence: { base: 0.42, persistence: 0.4, z: 0.18, zCap: 8, max: 0.98 },
  },
  rdii: {
    historyDays: 75,
    wetThresholdIn: 0.12,
    dryThresholdIn: 0.02,
    minWetDays: 3,
    minDryDays: 10,
    minResponse: 0.25,
    responseCap: 2.6,
    peakFloor: 1.6,
    peakSpan: 3.4,
    weights: { response: 0.5, peak: 0.28, consistency: 0.22 },
    scoreScale: 11,
    minScore: 2,
    severePeakFactor: 3.5,
    confidence: { base: 0.4, consistency: 0.38, wet: 0.2, wetCap: 10, max: 0.97 },
  },
  sensor: {
    recentDays: 10,
    minDays: 5,
    flatlineSpread: 0.25,
    flatlineScore: 7.4,
    flatlineConfidence: 0.93,
    driftBaselineDays: 7,
    driftThreshold: 0.07,
    nightMoveMax: 0.02,
    driftScoreBase: 3,
    driftScoreScale: 26,
    driftConfidence: 0.81,
  },
};

// ─── Versioning ──────────────────────────────────────────────────────────────

/** Key-sorted JSON, so the same config always hashes the same regardless of edit order. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/** FNV-1a, 32-bit. Short, stable, and good enough to fingerprint a config blob. */
export function fingerprint(value: unknown): string {
  const text = stableStringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * The version stamped onto every finding. Base version is bumped by hand when
 * the detector *logic* changes; the suffix tracks the tuning automatically.
 */
export const DETECTOR_BASE_VERSION = "3.0.0";

export function configVersion(config: DetectorConfig): string {
  return `${DETECTOR_BASE_VERSION}+${fingerprint(config)}`;
}

export const DEFAULT_CONFIG_VERSION = configVersion(DEFAULT_DETECTOR_CONFIG);

export function isDefaultConfig(config: DetectorConfig): boolean {
  return fingerprint(config) === fingerprint(DEFAULT_DETECTOR_CONFIG);
}

// ─── Editing surface ─────────────────────────────────────────────────────────
//
// The fields Settings exposes. Not every constant above is worth putting in
// front of an administrator — these are the ones a utility actually retunes,
// with the range each is sane within.

export interface TunableField {
  path: [keyof DetectorConfig, string];
  label: string;
  help: string;
  min: number;
  max: number;
  step: number;
  /** Rendered as a percentage rather than a bare number. */
  asPercent?: boolean;
}

export const TUNABLE_FIELDS: TunableField[] = [
  {
    path: ["leak", "minZ"], label: "Leak · minimum z-score", min: 0.5, max: 6, step: 0.1,
    help: "How far above its peer cohort a district's night ratio must sit before anything is reported. Lower finds more, and dispatches more crews to nothing.",
  },
  {
    path: ["leak", "minScore"], label: "Leak · reporting floor", min: 0, max: 6, step: 0.1,
    help: "Findings scoring below this are dropped rather than queued.",
  },
  {
    path: ["leak", "impactCapGpd"], label: "Leak · impact saturation", min: 100_000, max: 2_000_000, step: 50_000,
    help: "Estimated daily loss at which the volume term stops growing. Set near the largest loss you would still call routine.",
  },
  {
    path: ["leak", "suddenTrend"], label: "Leak · step-change threshold", min: 0.01, max: 0.2, step: 0.005,
    help: "Night-ratio jump above which a finding is described as a probable main break rather than background leakage.",
  },
  {
    path: ["rdii", "wetThresholdIn"], label: "Inflow · wet-day rainfall", min: 0.02, max: 0.5, step: 0.01,
    help: "Rain over the basin, in inches, that makes a day count as a storm response.",
  },
  {
    path: ["rdii", "minResponse"], label: "Inflow · minimum response", min: 0.05, max: 1.5, step: 0.05,
    help: "Extra flow per inch of rain, as a multiple of dry-weather average, below which the basin is considered tight.",
  },
  {
    path: ["rdii", "severePeakFactor"], label: "Inflow · overflow warning", min: 2, max: 8, step: 0.1,
    help: "Wet-weather peaking factor above which the finding warns about surcharge and overflow risk.",
  },
  {
    path: ["sensor", "flatlineSpread"], label: "Sensor · flatline spread", min: 0.05, max: 0.6, step: 0.01,
    help: "Diurnal swing, as a share of average flow, below which a meter is called dead rather than quiet.",
  },
  {
    path: ["sensor", "driftThreshold"], label: "Sensor · drift threshold", min: 0.02, max: 0.3, step: 0.01, asPercent: true,
    help: "Registration drift against the demand model, with night flow unmoved, that flags a meter for calibration.",
  },
];

export function readTunable(config: DetectorConfig, field: TunableField): number {
  const group = config[field.path[0]] as unknown as Record<string, number>;
  return group[field.path[1]];
}

export function writeTunable(config: DetectorConfig, field: TunableField, value: number): DetectorConfig {
  const [groupKey, key] = field.path;
  return {
    ...config,
    [groupKey]: { ...(config[groupKey] as object), [key]: value },
  } as DetectorConfig;
}
