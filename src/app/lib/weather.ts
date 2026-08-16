// ─────────────────────────────────────────────────────────────────────────────
// Spatial rainfall.
//
// The flow model originally treated rainfall as one number for the whole
// service area, which is fine for daily totals and useless for a radar view: a
// storm painted over West Austin while East Austin basins surcharge would be
// obviously wrong. So storms are modelled as discrete cells that track across
// the city, and the inflow response at each meter reads the rain falling on
// *that* meter.
//
// The field is normalised so its area-average still matches the daily depth in
// flow.ts — system totals, the rainfall chart and the detector's per-event
// normalisation all keep the numbers they were tuned against.
// ─────────────────────────────────────────────────────────────────────────────

import { BOUNDS } from "./austin";
import { noise } from "./rand";

export interface StormCell {
  /** Centre at the requested hour. */
  lat: number;
  lng: number;
  /** Radius in degrees (1 sigma of the gaussian). */
  radius: number;
  /** Peak intensity at the centre, in/hr. */
  intensity: number;
}

const LNG_SPAN = BOUNDS.lngMax - BOUNDS.lngMin;
const LAT_SPAN = BOUNDS.latMax - BOUNDS.latMin;
const DOMAIN_AREA = LNG_SPAN * LAT_SPAN;

interface CellTrack {
  /** Longitude at hour 0 of the crossing. */
  lng0: number;
  lat0: number;
  /** Degrees per hour. */
  dLng: number;
  dLat: number;
  radius: number;
  weight: number;
}

/**
 * Storm tracks for a day. Central Texas convection generally moves off the
 * Hill Country to the west and tracks east–northeast, so cells enter on the
 * west edge and clear the city over several hours.
 */
function tracksFor(key: string, peakHour: number): CellTrack[] {
  const count = 1 + Math.floor(noise(`cells-${key}`) * 2.6); // 1–3 cells
  const out: CellTrack[] = [];
  for (let i = 0; i < count; i++) {
    const s = `${key}-${i}`;
    // Hours the cell takes to cross the domain, and therefore its speed.
    const crossHours = 4 + noise(`dur-${s}`) * 7;
    const margin = LNG_SPAN * 0.35;
    const dLng = (LNG_SPAN + margin * 2) / crossHours;
    // Slight northward or southward component.
    const dLat = (noise(`drift-${s}`) - 0.45) * 0.012;
    // Positioned so the cell sits mid-domain at the day's peak hour.
    const lng0 = BOUNDS.lngMin - margin - dLng * (peakHour - crossHours / 2);
    const latMid = BOUNDS.latMin + (0.18 + noise(`lat-${s}`) * 0.64) * LAT_SPAN;
    const lat0 = latMid - dLat * peakHour;
    out.push({
      lng0,
      lat0,
      dLng,
      dLat,
      radius: (0.055 + noise(`rad-${s}`) * 0.075) * (LAT_SPAN / 0.42),
      weight: 0.5 + noise(`wt-${s}`),
    });
  }
  return out;
}

const SAMPLE_N = 12;
const cellCache = new Map<string, StormCell[]>();

/**
 * Where each cell sits at a given hour, scaled so the field's mean *over the
 * service area* equals `targetMean`.
 *
 * The analytic 2π·σ²·peak integral is over the infinite plane, which
 * over-counts whatever has drifted off the edge of the city — basins ended up
 * averaging two thirds of the city figure. Sampling the domain instead keeps
 * the books balanced whether the storm is overhead or halfway to Bastrop.
 */
export function stormCells(key: string, peakHour: number, hour: number, targetMean: number): StormCell[] {
  if (targetMean <= 0) return [];
  const cacheKey = `${key}|${hour}|${targetMean.toFixed(4)}`;
  const hit = cellCache.get(cacheKey);
  if (hit) return hit;

  const tracks = tracksFor(key, peakHour);
  const placed = tracks.map((t) => ({
    lng: t.lng0 + t.dLng * hour,
    lat: t.lat0 + t.dLat * hour,
    radius: t.radius,
    intensity: t.weight,
  }));

  // Mean of the unit-weight field over the domain.
  let sum = 0;
  for (let i = 0; i < SAMPLE_N; i++) {
    const lng = BOUNDS.lngMin + ((i + 0.5) / SAMPLE_N) * LNG_SPAN;
    for (let j = 0; j < SAMPLE_N; j++) {
      const lat = BOUNDS.latMin + ((j + 0.5) / SAMPLE_N) * LAT_SPAN;
      sum += intensityAt(placed, lat, lng);
    }
  }
  const unitMean = sum / (SAMPLE_N * SAMPLE_N);

  // Storm entirely outside the city: no rain here, which is the right answer.
  const out = unitMean <= 1e-6
    ? []
    : placed.map((c) => ({ ...c, intensity: c.intensity * (targetMean / unitMean) }));

  cellCache.set(cacheKey, out);
  return out;
}

/** Local rainfall intensity, in/hr, from a set of cells. */
export function intensityAt(cells: StormCell[], lat: number, lng: number): number {
  let sum = 0;
  for (const c of cells) {
    const dx = (lng - c.lng) / c.radius;
    const dy = (lat - c.lat) / c.radius;
    sum += c.intensity * Math.exp(-(dx * dx + dy * dy) / 2);
  }
  return sum;
}
