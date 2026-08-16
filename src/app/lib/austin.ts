// ─────────────────────────────────────────────────────────────────────────────
// City of Austin service-area geography.
//
// Everything here is static reference geometry: the service-area boundary, the
// Colorado River / creek centrelines, a coarse terrain model and the pressure
// zones. The boundary is a hand-simplified approximation of Austin's city
// limits — good enough to sample a halftone field against, not a survey source.
// ─────────────────────────────────────────────────────────────────────────────

export type LngLat = [number, number];

/** Service-area outline (lng, lat). Irregular on purpose — Austin's limits are. */
export const SERVICE_AREA: LngLat[] = [
  // north edge, west → east
  [-97.83, 30.50], [-97.79, 30.52], [-97.74, 30.51], [-97.70, 30.52], [-97.67, 30.49], [-97.64, 30.50],
  // east side, north → south
  [-97.62, 30.46], [-97.65, 30.43], [-97.61, 30.41], [-97.63, 30.38], [-97.59, 30.36], [-97.57, 30.33],
  [-97.60, 30.30], [-97.57, 30.27], [-97.61, 30.24], [-97.58, 30.21], [-97.63, 30.19],
  // south edge, east → west
  [-97.64, 30.16], [-97.71, 30.14], [-97.75, 30.13], [-97.79, 30.15], [-97.82, 30.14], [-97.85, 30.17],
  // west side, south → north
  [-97.86, 30.20], [-97.83, 30.23], [-97.86, 30.25], [-97.82, 30.27], [-97.80, 30.30], [-97.84, 30.31],
  [-97.87, 30.29], [-97.90, 30.32], [-97.87, 30.35], [-97.84, 30.36], [-97.86, 30.39], [-97.83, 30.41],
  [-97.85, 30.44], [-97.81, 30.45], [-97.84, 30.48], [-97.83, 30.50],
];

/** Bounding box of the service area, padded slightly. */
export const BOUNDS = { lngMin: -97.96, lngMax: -97.55, latMin: 30.11, latMax: 30.53 };

export function pointInPoly(lng: number, lat: number, poly: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const hit = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

export function inServiceArea(lng: number, lat: number): boolean {
  return pointInPoly(lng, lat, SERVICE_AREA);
}

// ─── Surface water ───────────────────────────────────────────────────────────

export interface Waterway {
  name: string;
  /** "river" draws heavier than "creek". */
  kind: "river" | "creek";
  path: LngLat[];
}

export const WATERWAYS: Waterway[] = [
  {
    name: "Colorado River",
    kind: "river",
    path: [
      [-97.90, 30.37], [-97.87, 30.35], [-97.84, 30.33], [-97.81, 30.31], [-97.79, 30.29],
      [-97.77, 30.27], [-97.75, 30.26], [-97.72, 30.25], [-97.68, 30.24], [-97.64, 30.23],
      [-97.60, 30.21], [-97.57, 30.20],
    ],
  },
  { name: "Shoal Creek",  kind: "creek", path: [[-97.74, 30.40], [-97.75, 30.36], [-97.74, 30.32], [-97.75, 30.29], [-97.75, 30.27]] },
  { name: "Waller Creek", kind: "creek", path: [[-97.71, 30.33], [-97.72, 30.30], [-97.73, 30.28], [-97.74, 30.26]] },
  { name: "Boggy Creek",  kind: "creek", path: [[-97.68, 30.31], [-97.70, 30.28], [-97.71, 30.26], [-97.72, 30.25]] },
  { name: "Walnut Creek", kind: "creek", path: [[-97.73, 30.46], [-97.70, 30.42], [-97.67, 30.38], [-97.65, 30.35], [-97.63, 30.32], [-97.62, 30.29]] },
  { name: "Bull Creek",   kind: "creek", path: [[-97.83, 30.42], [-97.81, 30.38], [-97.80, 30.34], [-97.80, 30.31]] },
  { name: "Barton Creek", kind: "creek", path: [[-97.88, 30.29], [-97.84, 30.27], [-97.80, 30.26], [-97.77, 30.26]] },
  { name: "Onion Creek",  kind: "creek", path: [[-97.89, 30.20], [-97.84, 30.17], [-97.78, 30.15], [-97.72, 30.15], [-97.67, 30.17], [-97.64, 30.19]] },
  { name: "Williamson Creek", kind: "creek", path: [[-97.85, 30.23], [-97.80, 30.21], [-97.74, 30.20], [-97.69, 30.20]] },
];

// ─── Terrain ─────────────────────────────────────────────────────────────────

/**
 * Coarse ground elevation in feet. Austin drops from the Hill Country in the
 * west (~1000 ft) to the Blackland Prairie in the east (~420 ft); creek valleys
 * cut into that. Used for pressure zones and for routing gravity sewers.
 */
export function elevationFt(lat: number, lng: number): number {
  const west = (-lng - 97.55) / 0.41; // 0 at east edge → 1 at west edge
  const north = (lat - 30.11) / 0.42;
  const base = 420 + west * 560 + north * 70;
  // Valley incision near the river corridor.
  const riverLat = 30.20 + (-lng - 97.55) * 0.42;
  const dRiver = Math.abs(lat - riverLat);
  const incision = Math.exp(-(dRiver * dRiver) / (2 * 0.018 * 0.018)) * 110;
  const ripple = Math.sin(lat * 190) * Math.cos(lng * 165) * 14;
  return Math.round(base - incision + ripple);
}

// ─── Pressure zones ──────────────────────────────────────────────────────────

export interface PressureZone {
  id: string;
  name: string;
  /** Centroid used for nearest-zone assignment. */
  lat: number;
  lng: number;
  /** Nominal service pressure, PSI. */
  nominalPsi: number;
  /** Households + commercial connections served. */
  connections: number;
}

export const PRESSURE_ZONES: PressureZone[] = [
  { id: "z-cen", name: "Central",        lat: 30.271, lng: -97.743, nominalPsi: 68, connections: 41200 },
  { id: "z-nc",  name: "North Central",  lat: 30.353, lng: -97.727, nominalPsi: 72, connections: 53800 },
  { id: "z-nw",  name: "Northwest B",    lat: 30.412, lng: -97.795, nominalPsi: 84, connections: 36400 },
  { id: "z-fn",  name: "Far North",      lat: 30.472, lng: -97.716, nominalPsi: 79, connections: 28900 },
  { id: "z-sw",  name: "Southwest",      lat: 30.243, lng: -97.836, nominalPsi: 88, connections: 31500 },
  { id: "z-sc",  name: "South Central",  lat: 30.212, lng: -97.762, nominalPsi: 65, connections: 44700 },
  { id: "z-e",   name: "East",           lat: 30.290, lng: -97.669, nominalPsi: 61, connections: 38300 },
  { id: "z-se",  name: "Southeast",      lat: 30.183, lng: -97.660, nominalPsi: 58, connections: 22600 },
];

export function zoneFor(lat: number, lng: number): PressureZone {
  let best = PRESSURE_ZONES[0];
  let bestD = Infinity;
  for (const z of PRESSURE_ZONES) {
    const d = (z.lat - lat) ** 2 + (z.lng - lng) ** 2;
    if (d < bestD) { bestD = d; best = z; }
  }
  return best;
}

// ─── Facilities ──────────────────────────────────────────────────────────────

export type FacilityKind = "wtp" | "wwtp" | "pump" | "reservoir";

export interface Facility {
  id: string;
  name: string;
  kind: FacilityKind;
  lat: number;
  lng: number;
  /** Rated capacity, million gallons per day. */
  capacityMgd: number;
}

export const FACILITIES: Facility[] = [
  { id: "f-ullrich", name: "Ullrich WTP",           kind: "wtp",       lat: 30.291, lng: -97.785, capacityMgd: 167 },
  { id: "f-davis",   name: "Davis WTP",             kind: "wtp",       lat: 30.340, lng: -97.787, capacityMgd: 118 },
  { id: "f-handcox", name: "Handcox WTP",           kind: "wtp",       lat: 30.424, lng: -97.827, capacityMgd: 50 },
  { id: "f-sar",     name: "South Austin Regional", kind: "wwtp",      lat: 30.164, lng: -97.649, capacityMgd: 75 },
  { id: "f-walnut",  name: "Walnut Creek WWTP",     kind: "wwtp",      lat: 30.317, lng: -97.624, capacityMgd: 75 },
  { id: "f-ps-mesa", name: "Mesa Pump Station",     kind: "pump",      lat: 30.383, lng: -97.771, capacityMgd: 42 },
  { id: "f-ps-jol",  name: "Jollyville Pump Sta.",  kind: "pump",      lat: 30.442, lng: -97.762, capacityMgd: 30 },
  { id: "f-ps-onion",name: "Onion Creek Pump Sta.", kind: "pump",      lat: 30.176, lng: -97.771, capacityMgd: 24 },
  { id: "f-r-forest",name: "Forest Ridge Reservoir",kind: "reservoir", lat: 30.401, lng: -97.842, capacityMgd: 20 },
  { id: "f-r-mont",  name: "Montopolis Reservoir",  kind: "reservoir", lat: 30.235, lng: -97.700, capacityMgd: 15 },
];

// ─── Distance helper ─────────────────────────────────────────────────────────

const KM_PER_DEG_LAT = 110.9;
const KM_PER_DEG_LNG = 96.5; // at ~30°N

/** Great-circle-ish distance in miles between two lng/lat points. */
export function distMiles(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const dy = (aLat - bLat) * KM_PER_DEG_LAT;
  const dx = (aLng - bLng) * KM_PER_DEG_LNG;
  return Math.hypot(dx, dy) * 0.621371;
}

/** Aspect correction so a degree of longitude draws narrower than a degree of latitude. */
export const LNG_ASPECT = KM_PER_DEG_LNG / KM_PER_DEG_LAT;
