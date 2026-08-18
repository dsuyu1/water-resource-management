/**
 * What the map paints onto the network. All four encode data onto the pipes or
 * onto real district boundaries — never interpolated across open ground, since
 * a distribution system holds no water outside its own mains.
 */
export type MapMode = "risk" | "flow" | "age" | "district" | "pressure";

/** Risk scores run 0–10 everywhere in the app. */
export const RISK_MAX = 10;

// 6-band palette — green (nothing to see) → red (send a crew). Same ramp the
// original dashboard used; only the thresholds and labels changed.
export const SEVERITY_BANDS = [
  { min: 0,    max: 1.67, color: "#5BA834", label: "0–1.7"  },
  { min: 1.67, max: 3.33, color: "#94C13D", label: "1.7–3.3" },
  { min: 3.33, max: 5,    color: "#E0C53C", label: "3.3–5"  },
  { min: 5,    max: 6.67, color: "#F0A02E", label: "5–6.7"  },
  { min: 6.67, max: 8.33, color: "#E8662A", label: "6.7–8.3" },
  { min: 8.33, max: 10,   color: "#D6342A", label: "8.3–10" },
] as const;

const BAND_COLORS = SEVERITY_BANDS.map((b) => b.color);

/** Discrete band colour for a 0–10 risk score. */
export function bandColor(value: number): string {
  const v = Math.max(0, Math.min(RISK_MAX, value));
  return BAND_COLORS[Math.min(5, Math.floor((v / RISK_MAX) * 6))];
}

// Gradient stops for smooth interpolation across the same ramp.
const GRADIENT_STOPS = [
  { v: 0,    r: 91,  g: 168, b: 52 },
  { v: 2.5,  r: 148, g: 193, b: 61 },
  { v: 5,    r: 224, g: 197, b: 60 },
  { v: 6.7,  r: 240, g: 160, b: 46 },
  { v: 8.3,  r: 232, g: 102, b: 42 },
  { v: 10,   r: 214, g: 52,  b: 42 },
];

/** Smoothly interpolated colour for a 0–10 risk score. */
export function continuousColor(value: number): string {
  const v = Math.max(0, Math.min(RISK_MAX, value));
  let lo = 0;
  for (let i = 1; i < GRADIENT_STOPS.length; i++) {
    if (GRADIENT_STOPS[i].v <= v) lo = i;
    else break;
  }
  const hi = Math.min(lo + 1, GRADIENT_STOPS.length - 1);
  if (lo === hi) {
    const s = GRADIENT_STOPS[lo];
    return `rgb(${s.r},${s.g},${s.b})`;
  }
  const a = GRADIENT_STOPS[lo], b = GRADIENT_STOPS[hi];
  const t = (v - a.v) / (b.v - a.v);
  return `rgb(${Math.round(a.r + t * (b.r - a.r))},${Math.round(a.g + t * (b.g - a.g))},${Math.round(a.b + t * (b.b - a.b))})`;
}

/** Colour for a pipe's installation year — old runs hot, new runs cool. */
export function ageColor(installYear: number, now = new Date().getFullYear()): string {
  return continuousColor(Math.max(0, Math.min(10, ((now - installYear) / 95) * 10)));
}

// ─── Named levels ────────────────────────────────────────────────────────────

export type SeverityKey = "info" | "low" | "moderate" | "high" | "critical";

export interface Severity {
  key: SeverityKey;
  label: string;
  color: string;
  /** Target response time, in hours — drives the SLA clock on alerts. */
  slaHours: number;
}

export const SEVERITY_LEVELS: Severity[] = [
  { key: "info",     label: "Info",     color: "#5BA834", slaHours: 336 },
  { key: "low",      label: "Low",      color: "#94C13D", slaHours: 168 },
  { key: "moderate", label: "Moderate", color: "#E0C53C", slaHours: 72 },
  { key: "high",     label: "High",     color: "#F0A02E", slaHours: 24 },
  { key: "critical", label: "Critical", color: "#D6342A", slaHours: 4 },
];

export function severityFor(score: number): Severity {
  if (score < 2) return SEVERITY_LEVELS[0];
  if (score < 4) return SEVERITY_LEVELS[1];
  if (score < 6) return SEVERITY_LEVELS[2];
  if (score < 8) return SEVERITY_LEVELS[3];
  return SEVERITY_LEVELS[4];
}

export function severityByKey(key: SeverityKey): Severity {
  return SEVERITY_LEVELS.find((s) => s.key === key) ?? SEVERITY_LEVELS[0];
}

/** Rank for sorting — critical first. */
export function severityRank(key: SeverityKey): number {
  return SEVERITY_LEVELS.findIndex((s) => s.key === key);
}
