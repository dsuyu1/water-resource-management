// ─────────────────────────────────────────────────────────────────────────────
// Flow-meter telemetry model.
//
// DEMO DATA. Every reading is a pure function of (meter, timestamp), so the
// timeline scrubs backwards and forwards without storing a thing. The model
// layers: base demand from connection count → diurnal profile → weekday and
// seasonal factors → measurement noise → an injected fault, if the meter has
// one. `expected` is the same stack with the fault left out, which is what the
// detectors in anomaly.ts difference against.
//
// Swap this module for a SCADA/historian client and the rest of the app is
// unchanged, as long as MeterDay / MeterHour keep their shape.
// ─────────────────────────────────────────────────────────────────────────────

import { PRESSURE_ZONES, elevationFt, zoneFor } from "./austin";
import { METERS, METERS_BY_ID, type Meter } from "./network";
import { noise, rng } from "./rand";
import { intensityAt, stormCells, type StormCell } from "./weather";

export type { StormCell };

// The model is pure, so results can be cached indefinitely. Without this the
// 30-day system rollup would recompute a few million hashes on every render.
const rainCache = new Map<string, RainDay>();
const dayCache = new Map<string, MeterDay>();
const hourCache = new Map<string, MeterHour[]>();

// ─── Calendar helpers ────────────────────────────────────────────────────────

export const TODAY = startOfDay(new Date());

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

export function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86400000);
}

function dayOfYear(d: Date): number {
  return Math.floor((d.getTime() - new Date(d.getFullYear(), 0, 0).getTime()) / 86400000);
}

// ─── Rainfall ────────────────────────────────────────────────────────────────

// Austin averages ~34 in/yr, with a spring peak in May and a second in autumn.
const MONTHLY_RAIN_IN = [2.0, 2.0, 2.7, 2.4, 5.0, 3.7, 2.0, 2.4, 3.0, 3.9, 2.8, 2.4];

export interface RainDay {
  date: Date;
  inches: number;
  /** Area-average peak intensity, in/hr — what actually drives inflow spikes. */
  peakIntensity: number;
  /** Hour of day the storm centred on. */
  peakHour: number;
  /** Duration parameter (1σ, hours) of the storm's hourly curve. */
  spreadHours: number;
}

/** Daily rainfall for the service area. Most days are dry; storms are punchy. */
export function rainfallFor(date: Date): RainDay {
  const key = dayKey(date);
  const hit = rainCache.get(key);
  if (hit) return hit;
  const built = buildRain(date, key);
  rainCache.set(key, built);
  return built;
}

function buildRain(date: Date, key: string): RainDay {
  const month = date.getMonth();
  const wetness = MONTHLY_RAIN_IN[month] / 5.0; // 0.4 – 1.0
  const p = noise(`rain-p-${key}`);
  const chance = 0.1 + wetness * 0.2; // 14 % – 30 % of days see rain
  if (p > chance) return { date, inches: 0, peakIntensity: 0, peakHour: 0, spreadHours: 0 };

  // Heavy-tailed depth: lots of light days, rare soakers. Tuned so the year
  // totals near Austin's ~34 in and a big storm tops out around 2 in.
  const u = noise(`rain-a-${key}`);
  const inches = Math.round(Math.pow(u, 3.4) * 2.2 * (0.4 + wetness * 0.6) * 100) / 100;
  const peakHour = Math.floor(noise(`rain-h-${key}`) * 24);
  const spreadHours = 1.6 + noise(`rain-w-${key}`) * 3;
  return {
    date,
    inches,
    // A gaussian of height h and width σ integrates to h·σ·√(2π), so pick the
    // height that makes the hourly curve add up to the day's actual depth.
    // Without this the hourly and daily figures disagree, which stays hidden
    // as long as nothing integrates the hourly curve — and then does not.
    peakIntensity: inches / (spreadHours * Math.sqrt(2 * Math.PI)),
    peakHour,
    spreadHours,
  };
}

/** Rain falling in a given hour, averaged over the service area — in/hr. */
export function rainAtHour(date: Date, hour: number): number {
  const day = rainfallFor(date);
  if (day.inches === 0) return 0;
  // Circular distance around the clock: a storm centred near midnight would
  // otherwise have half its curve fall outside the day and the hourly figures
  // would no longer add up to the daily depth.
  const raw = Math.abs(hour - day.peakHour);
  const dh = Math.min(raw, 24 - raw);
  return day.peakIntensity * Math.exp(-(dh * dh) / (2 * day.spreadHours * day.spreadHours));
}

/**
 * Storm cells over the city at a given hour. The field is scaled so its
 * area-average equals rainAtHour, so going spatial does not move any of the
 * aggregate figures the rest of the app was tuned against.
 */
export function stormCellsAt(date: Date, hour: number): StormCell[] {
  const day = rainfallFor(date);
  if (day.inches === 0) return [];
  return stormCells(dayKey(date), day.peakHour, hour, rainAtHour(date, hour));
}

/** Rainfall intensity at one point, in/hr. */
export function rainAtPoint(date: Date, hour: number, lat: number, lng: number): number {
  return intensityAt(stormCellsAt(date, hour), lat, lng);
}

/**
 * Most recent day at or before `from` with meaningful rain.
 *
 * Weather views are useless on a dry day, and hunting backwards through the
 * timeline to find a storm is a poor way to spend anybody's attention.
 */
export function lastStormOnOrBefore(from: Date, minInches = 0.35, lookbackDays = 200): Date | null {
  for (let i = 0; i < lookbackDays; i++) {
    const d = addDays(from, -i);
    if (rainfallFor(d).inches >= minInches) return d;
  }
  return null;
}

/**
 * Storm loading on the collection system at a given hour, 0–1 × storm depth.
 *
 * Runoff reaches the sewer a couple of hours behind the rain, so the response
 * curve is the storm's own shape shifted late.
 */
const RDII_LAG_HOURS = 2;

/**
 * Storm loading on a basin, in storm-depth units.
 *
 * Reads the rain falling on *this* meter rather than the city average, so a
 * cell tracking over the east side surcharges east-side collectors and leaves
 * the west alone — which is the whole point of putting radar on the same map.
 */
function stormLoad(date: Date, hour: number, lat: number, lng: number): number {
  let h = hour - RDII_LAG_HOURS;
  let d = date;
  if (h < 0) { h += 24; d = addDays(date, -1); }
  const day = rainfallFor(d);
  if (day.inches === 0 || day.peakIntensity === 0) return 0;
  const local = rainAtPoint(d, h, lat, lng);
  // Normalised against the day's peak intensity, then expressed as depth.
  return (local / day.peakIntensity) * day.inches;
}

const depthCache = new Map<string, number>();

/** Rainfall depth over one point across a whole day, inches. */
function localDepthOn(date: Date, lat: number, lng: number): number {
  const key = `${dayKey(date)}|${lat.toFixed(3)},${lng.toFixed(3)}`;
  const hit = depthCache.get(key);
  if (hit !== undefined) return hit;
  let sum = 0;
  for (let h = 0; h < 24; h++) sum += rainAtPoint(date, h, lat, lng);
  depthCache.set(key, sum);
  return sum;
}

/**
 * Wetted-ground loading from the preceding days, in inches of decayed depth.
 *
 * The "II" half of RDII. Inflow arrives within hours through bad lids and
 * illicit connections; infiltration keeps arriving for days afterwards as
 * saturated ground drains into cracked joints. Modelling only the fast half
 * gives a spike far sharper than any real hydrograph — the peaking factors
 * came out near 15× dry-weather flow, roughly triple what a genuinely bad
 * collection system produces.
 */
function antecedentLoad(date: Date, lat: number, lng: number): number {
  let sum = 0;
  for (let k = 0; k <= 3; k++) {
    const depth = localDepthOn(addDays(date, -k), lat, lng);
    if (depth <= 0) continue;
    sum += depth * Math.exp(-k / 1.6);
  }
  return sum;
}

// ─── Demand model ────────────────────────────────────────────────────────────

/** Gallons per connection per day, before seasonal and diurnal shaping. */
const POTABLE_GPCD = 305;
const SEWER_GPCD = 205;

/**
 * 24-hour demand shape, normalised to mean 1.
 *
 * The depth of the overnight trough is the whole ballgame for leak detection:
 * a healthy district bottoms out near a third of its daily average around
 * 03:00, so any district sitting well above that is losing water somewhere.
 */
function rawDiurnal(hour: number, sewer: boolean): number {
  const shift = sewer ? 1.8 : 0; // sewage arrives after the tap runs
  const h = (hour - shift + 24) % 24;
  const bell = (centre: number, width: number) => Math.exp(-((h - centre) ** 2) / (2 * width * width));
  const morning = bell(7.2, 2.0) * (sewer ? 0.52 : 0.62);
  const evening = bell(19.0, 2.6) * (sewer ? 0.42 : 0.50);
  const night = bell(3.5, 3.2) * (sewer ? 0.62 : 0.78);
  return Math.max(0.08, 1 + morning + evening - night);
}

function mean24(f: (h: number) => number): number {
  let s = 0;
  for (let h = 0; h < 24; h++) s += f(h);
  return s / 24;
}

const DIURNAL_MEAN = {
  potable: mean24((h) => rawDiurnal(h, false)),
  sewer: mean24((h) => rawDiurnal(h, true)),
};

function diurnal(hour: number, sewer: boolean): number {
  return rawDiurnal(hour, sewer) / (sewer ? DIURNAL_MEAN.sewer : DIURNAL_MEAN.potable);
}

/** Austin irrigation makes summer potable demand jump ~45 % over winter. */
function seasonalFactor(date: Date, sewer: boolean): number {
  const doy = dayOfYear(date);
  const summer = Math.cos(((doy - 205) / 365) * Math.PI * 2);
  return sewer ? 1 + summer * 0.06 : 1 + summer * 0.22;
}

function weekdayFactor(date: Date, sewer: boolean): number {
  const dow = date.getDay();
  if (dow === 0 || dow === 6) return sewer ? 1.04 : 1.07; // weekend irrigation & laundry
  return 0.985;
}

function isSewer(m: Meter): boolean {
  return m.kind === "wastewater" || m.kind === "lift-station";
}

/** Dry-weather average flow in GPM, before any fault. */
export function baseGpm(m: Meter): number {
  const gpcd = isSewer(m) ? SEWER_GPCD : POTABLE_GPCD;
  return (m.connections * gpcd) / 1440;
}

// ─── Pressure ────────────────────────────────────────────────────────────────
//
// Pressure matters more than it first appears. Leakage is pressure-driven: flow
// through a defect goes with pressure to the power N1, which for a mixed
// network sits near 1.0 — so a district held at 88 psi genuinely loses more
// water than one at 58 psi through identical pipe. Comparing their night flows
// without accounting for that penalises the high-pressure district for its
// operating point rather than its condition.
//
// It also compounds: head loss through the mains rises with the square of flow,
// so pressure is *highest* in the small hours when demand is lowest — exactly
// when minimum night flow is measured. Night leakage therefore runs above the
// daily average for reasons that have nothing to do with a defect.

/** Feet of head per psi, for water at ordinary temperatures. */
const FT_PER_PSI = 2.31;

/**
 * Pressure sag at peak demand, psi. Head loss through the distribution mains
 * scales with the square of flow, so this is applied against the normalised
 * diurnal curve rather than linearly.
 */
const PEAK_SAG_PSI = 14;

/** Elevation the zone's nominal pressure is quoted at — its centroid. */
const ZONE_REF_ELEV: Record<string, number> = Object.fromEntries(
  PRESSURE_ZONES.map((z) => [z.id, elevationFt(z.lat, z.lng)]),
);

/**
 * How much of the raw elevation head survives into the delivered pressure.
 *
 * Taken literally, elevation would swing pressure by 80 psi across a zone here,
 * because these zones are assigned geographically while real pressure zones are
 * *elevation bands* — keeping delivered pressure inside a workable range is the
 * entire reason a utility draws them. A real system layers pressure-reducing
 * valves and booster pumps on top, so what a meter actually sees is the
 * residual the management does not remove. This damps the raw head to that
 * residual rather than pretending the zones are managed perfectly.
 */
const ELEVATION_PASSTHROUGH = 0.35;

/** Operating envelope a distribution system is held inside, PSI. */
const MIN_SERVICE_PSI = 38;
const MAX_SERVICE_PSI = 105;

/** Static pressure at a meter with no demand — the hydraulic grade line. */
export function staticPsi(m: Meter): number {
  const zone = zoneFor(m.lat, m.lng);
  const ref = ZONE_REF_ELEV[zone.id] ?? elevationFt(zone.lat, zone.lng);
  // Ground higher than the zone reference costs head; lower gains it.
  const rise = elevationFt(m.lat, m.lng) - ref;
  const raw = zone.nominalPsi - (rise / FT_PER_PSI) * ELEVATION_PASSTHROUGH;
  return Math.min(MAX_SERVICE_PSI, Math.max(MIN_SERVICE_PSI, raw));
}

/**
 * Pressure at a meter for one hour, psi.
 *
 * A burst pulls pressure down locally — that drop alongside a flow rise is what
 * separates a main break from a demand surge, which raises flow and lowers
 * pressure far less.
 */
function pressureAt(m: Meter, date: Date, hour: number, faultDropPsi: number): number {
  const shape = diurnal(hour, false); // ~1 at mean demand, higher at peaks
  // Quadratic in flow, referenced to mean demand so the daily mean sag is modest.
  const sag = PEAK_SAG_PSI * (shape * shape - 1) * 0.5;
  const jitter = (noise(`p-${m.id}-${dayKey(date)}-${hour}`) - 0.5) * 1.6;
  // A burst can pull a district below normal service pressure — that is what a
  // low-pressure complaint is — but not below zero.
  return Math.max(5, staticPsi(m) - sag - faultDropPsi + jitter);
}

/**
 * Leakage exponent from the FAVAD relationship: leak flow ∝ pressure^N1.
 * Round holes in rigid pipe sit near 0.5, longitudinal splits in flexible pipe
 * near 1.5; a mixed distribution network is conventionally taken near 1.0.
 */
export const LEAK_EXPONENT_N1 = 1.15;

/** Reference pressure that pressure-corrected figures are expressed at, psi. */
export const REFERENCE_PSI = 70;

/**
 * Scale a leakage figure measured at `psi` to what it would be at the reference
 * pressure, so two districts held at different pressures can be compared on
 * condition rather than on operating point.
 */
export function normaliseToReferencePressure(value: number, psi: number): number {
  if (psi <= 0) return value;
  return value * Math.pow(REFERENCE_PSI / psi, LEAK_EXPONENT_N1);
}

/**
 * Leakage remaining after a pressure reduction, as a share of the original.
 *
 * The same FAVAD relationship read the other way round, and the reason pressure
 * management is a leakage-reduction programme in its own right: dropping night
 * pressure reduces what every existing defect loses, without repairing any of
 * them. Utilities buy this — it is usually the cheapest megalitre available.
 */
export function leakageAfterPressureChange(fromPsi: number, toPsi: number): number {
  if (fromPsi <= 0 || toPsi <= 0) return 1;
  return Math.pow(toPsi / fromPsi, LEAK_EXPONENT_N1);
}

// ─── Faults ──────────────────────────────────────────────────────────────────

export type FaultKind = "leak" | "burst" | "excess-inflow" | "sensor-drift" | "sensor-stuck";

export interface Fault {
  meterId: string;
  kind: FaultKind;
  /** Day the condition began. */
  onset: Date;
  /**
   * Leak/burst: continuous loss in GPM.
   * Excess inflow: RDII coefficient — extra flow per inch/hr of rain, as a
   *   multiple of the meter's dry-weather average.
   * Sensor drift: fractional error accrued per 30 days.
   * Sensor stuck: unused.
   */
  magnitude: number;
}

/**
 * Which pipe is most likely to fail: old, brittle material, high pressure.
 * Used to bias where faults land so the map tells a coherent story instead of
 * scattering leaks at random.
 */
function vulnerability(m: Meter): number {
  const age = TODAY.getFullYear() - m.installYear;
  return Math.min(1, age / 25) * 0.4 + noise(`vuln-${m.id}`) * 0.6;
}

function buildFaults(): Fault[] {
  const fr = rng("austin-faults-v1");
  const out: Fault[] = [];
  const potable = METERS.filter((m) => m.kind === "district" || m.kind === "distribution");
  const sewer = METERS.filter((m) => m.kind === "wastewater" || m.kind === "lift-station");

  // Leaks — background losses on the potable side, ranked by vulnerability.
  const leakOrder = [...potable].sort((a, b) => vulnerability(b) - vulnerability(a));
  for (const m of leakOrder.slice(0, 17)) {
    const daysAgo = 3 + Math.floor(fr() * 74);
    const burst = fr() < 0.18;
    // Loss is a share of the district's own throughput: 3–20 % for a background
    // leak, more for a burst. Big enough to move minimum night flow, small
    // enough that nobody spots it without analytics.
    const frac = burst ? 0.14 + fr() * 0.22 : 0.03 + fr() * 0.17;
    out.push({
      meterId: m.id,
      kind: burst ? "burst" : "leak",
      onset: addDays(TODAY, -(burst ? 1 + Math.floor(fr() * 9) : daysAgo)),
      magnitude: Math.max(4, Math.round(baseGpm(m) * frac * 10) / 10),
    });
  }

  // Rainfall-derived inflow & infiltration on the wastewater side.
  const iiOrder = [...sewer].sort((a, b) => vulnerability(b) - vulnerability(a));
  for (const m of iiOrder.slice(0, 9)) {
    out.push({
      meterId: m.id,
      kind: "excess-inflow",
      onset: addDays(TODAY, -(20 + Math.floor(fr() * 160))),
      magnitude: Math.round((0.9 + fr() * 3.4) * 100) / 100,
    });
  }

  // A couple of instrument problems, so triage has to distinguish "the pipe is
  // broken" from "the meter is lying".
  const unfaulted = METERS.filter((m) => !out.some((f) => f.meterId === m.id));
  const drift = unfaulted[Math.floor(fr() * unfaulted.length)];
  out.push({ meterId: drift.id, kind: "sensor-drift", onset: addDays(TODAY, -41), magnitude: 0.18 });
  const stuckPool = unfaulted.filter((m) => m.id !== drift.id);
  const stuck = stuckPool[Math.floor(fr() * stuckPool.length)];
  out.push({ meterId: stuck.id, kind: "sensor-stuck", onset: addDays(TODAY, -6), magnitude: 0 });

  return out;
}

export const FAULTS: Fault[] = buildFaults();
const FAULT_BY_METER: Record<string, Fault> = Object.fromEntries(FAULTS.map((f) => [f.meterId, f]));

export function faultFor(meterId: string): Fault | undefined {
  return FAULT_BY_METER[meterId];
}

// ─── Hourly readings ─────────────────────────────────────────────────────────

export interface MeterHour {
  hour: number;
  /** What the meter reported, GPM. */
  observed: number;
  /** What the demand model says it should have been, GPM. */
  expected: number;
  /** Rainfall in this hour, in/hr. */
  rainIn: number;
  /** Line pressure at the meter, PSI. Zero on the wastewater side. */
  pressurePsi: number;
}

export function meterHours(meterId: string, date: Date): MeterHour[] {
  const key = `${meterId}|${dayKey(date)}`;
  const hit = hourCache.get(key);
  if (hit) return hit;
  const built = buildMeterHours(meterId, date);
  hourCache.set(key, built);
  return built;
}

function buildMeterHours(meterId: string, date: Date): MeterHour[] {
  const m = METERS_BY_ID[meterId];
  if (!m) return [];
  const sewer = isSewer(m);
  const base = baseGpm(m);
  const season = seasonalFactor(date, sewer);
  const week = weekdayFactor(date, sewer);
  const fault = FAULT_BY_METER[meterId];
  const key = dayKey(date);
  const out: MeterHour[] = [];

  for (let h = 0; h < 24; h++) {
    const shape = diurnal(h, sewer);
    // Measurement noise: ±3 %, deterministic per meter-hour.
    const jitter = 1 + (noise(`n-${meterId}-${key}-${h}`) - 0.5) * 0.06;
    const expected = base * shape * season * week * jitter;

    // Pressure with no fault applied. Used to size the leak, which keeps the
    // relationship one-directional: pressure drives leak flow, and the leak's
    // own local drawdown is applied afterwards to what the meter reports.
    const cleanPsi = sewer ? 0 : pressureAt(m, date, h, 0);
    // Leak flow follows pressure — Q ∝ P^N1 — so the same defect loses more
    // water in a high-pressure district, and more at 03:00 than at 18:00 when
    // demand has pulled the mains down. That second effect is why minimum night
    // flow is the sensitive window, and why pressure management reduces
    // leakage without repairing anything.
    const leakPressureFactor = sewer ? 1 : Math.pow(cleanPsi / REFERENCE_PSI, LEAK_EXPONENT_N1);

    let observed = expected;
    if (fault && date >= fault.onset) {
      const daysIn = daysBetween(fault.onset, date);
      switch (fault.kind) {
        case "leak":
          // A leak does not follow the demand curve, which is exactly why it
          // shows up hardest at 3 a.m. — the loss is steady while consumption
          // collapses, and the rising night pressure makes it steadier still.
          observed = expected + fault.magnitude * Math.min(1, 0.35 + daysIn / 22) * leakPressureFactor;
          break;
        case "burst":
          // Bursts open fast and stay open, and are pressure-driven the same way.
          observed = expected + fault.magnitude * Math.min(1, 0.15 + daysIn / 3) * leakPressureFactor;
          break;
        case "excess-inflow": {
          // Rain gets into the sewer through bad joints and illicit connections.
          // A badly compromised basin peaks around 4–5× dry-weather flow in a
          // serious storm, which is where sanitary overflows start.
          // Fast inflow rides the storm; slow infiltration trails it for days.
          observed = expected + base * fault.magnitude * (
            stormLoad(date, h, m.lat, m.lng) * 0.17 +
            antecedentLoad(date, m.lat, m.lng) * 0.115
          );
          break;
        }
        case "sensor-drift":
          observed = expected * (1 + fault.magnitude * (daysIn / 30));
          break;
        case "sensor-stuck":
          // Frozen at whatever it read the hour the transmitter died.
          observed = base * diurnal(9, sewer) * season;
          break;
      }
    }
    // A burst pulls the local main down; a slow weep barely moves it. Scaled
    // against the district's own throughput so the drop means the same thing on
    // a trunk main as on a branch.
    const dropPsi = fault && date >= fault.onset && (fault.kind === "leak" || fault.kind === "burst")
      ? Math.min(18, (fault.magnitude / Math.max(1, base)) * (fault.kind === "burst" ? 26 : 9))
      : 0;

    out.push({
      hour: h,
      observed: Math.max(0, Math.round(observed * 10) / 10),
      expected: Math.max(0, Math.round(expected * 10) / 10),
      pressurePsi: sewer ? 0 : Math.round(Math.max(5, cleanPsi - dropPsi) * 10) / 10,
      // Rain over this meter, not the city average — the equivalent of reading
      // the gauge nearest the basin.
      rainIn: Math.round(rainAtPoint(date, h, m.lat, m.lng) * 1000) / 1000,
    });
  }
  return out;
}

// ─── Daily rollup ────────────────────────────────────────────────────────────

export interface MeterDay {
  meterId: string;
  date: Date;
  avgGpm: number;
  peakGpm: number;
  /** Minimum night flow, 02:00–04:00 — the classic leak indicator. */
  minNightGpm: number;
  /** MNF as a share of average flow. Healthy districts sit near 0.5–0.65. */
  nightRatio: number;
  totalGallons: number;
  expectedGallons: number;
  /** Observed minus expected, in gallons for the day. */
  residualGallons: number;
  /** Service-area rainfall for the day, inches. */
  rainIn: number;
  /** Rainfall over this meter specifically, inches — what its basin actually got. */
  localRainIn: number;
  /** Mean line pressure across the day, PSI. Zero on the wastewater side. */
  avgPsi: number;
  /**
   * Mean pressure across the 02:00–04:00 window, PSI. Higher than the daily
   * average because demand is lowest then, which is why night leakage runs
   * above the daily rate.
   */
  nightPsi: number;
  /** Lowest pressure seen, PSI — the number a customer complaint is about. */
  minPsi: number;
}

export function meterDay(meterId: string, date: Date): MeterDay {
  const cacheKey = `${meterId}|${dayKey(date)}`;
  const hit = dayCache.get(cacheKey);
  if (hit) return hit;
  const built = buildMeterDay(meterId, date);
  dayCache.set(cacheKey, built);
  return built;
}

function buildMeterDay(meterId: string, date: Date): MeterDay {
  const hours = meterHours(meterId, date);
  let total = 0, expected = 0, peak = 0, night = Infinity, localRain = 0;
  let psiSum = 0, nightPsiSum = 0, nightPsiCount = 0, minPsi = Infinity;
  for (const h of hours) {
    total += h.observed * 60;
    expected += h.expected * 60;
    // Hourly intensity summed over 24 h is the day's depth at this point.
    localRain += h.rainIn;
    if (h.observed > peak) peak = h.observed;
    if (h.hour >= 2 && h.hour <= 4 && h.observed < night) night = h.observed;
    psiSum += h.pressurePsi;
    if (h.pressurePsi > 0 && h.pressurePsi < minPsi) minPsi = h.pressurePsi;
    // Same window minimum night flow is taken over, so the two line up.
    if (h.hour >= 2 && h.hour <= 4) { nightPsiSum += h.pressurePsi; nightPsiCount++; }
  }
  const avg = total / 60 / 24;
  return {
    meterId,
    date,
    avgGpm: round1(avg),
    peakGpm: round1(peak),
    minNightGpm: round1(night === Infinity ? 0 : night),
    nightRatio: avg > 0 ? round2((night === Infinity ? 0 : night) / avg) : 0,
    totalGallons: Math.round(total),
    expectedGallons: Math.round(expected),
    residualGallons: Math.round(total - expected),
    rainIn: rainfallFor(date).inches,
    localRainIn: round2(localRain),
    avgPsi: round1(psiSum / 24),
    nightPsi: round1(nightPsiCount ? nightPsiSum / nightPsiCount : 0),
    minPsi: round1(minPsi === Infinity ? 0 : minPsi),
  };
}

/** `days` daily rollups ending on `end` (inclusive). */
export function meterHistory(meterId: string, end: Date, days: number): MeterDay[] {
  const out: MeterDay[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(meterDay(meterId, addDays(end, -i)));
  return out;
}

// ─── System rollup ───────────────────────────────────────────────────────────

export interface SystemDay {
  date: Date;
  /** Treated water put into supply, million gallons per day. */
  producedMgd: number;
  /** Metered consumption, MGD. */
  billedMgd: number;
  /** Producedminus billed, as a share — the industry's headline loss figure. */
  nonRevenuePct: number;
  /** Loss attributable to detected leaks, gallons per day. */
  leakLossGpd: number;
  /** Wastewater treated, MGD. */
  wastewaterMgd: number;
  /** Wastewater above the dry-weather baseline, MGD. */
  inflowExcessMgd: number;
  rainIn: number;
}

export function systemDay(date: Date): SystemDay {
  let potableObs = 0, potableExp = 0, sewerObs = 0, sewerExp = 0, leakGpd = 0;

  for (const m of METERS) {
    const d = meterDay(m.id, date);
    if (isSewer(m)) {
      sewerObs += d.totalGallons;
      sewerExp += d.expectedGallons;
    } else {
      potableObs += d.totalGallons;
      potableExp += d.expectedGallons;
      const f = FAULT_BY_METER[m.id];
      if (f && (f.kind === "leak" || f.kind === "burst") && date >= f.onset) {
        leakGpd += Math.max(0, d.residualGallons);
      }
    }
  }

  // District and distribution meters overlap, so scale to a plausible city
  // production figure rather than summing them naively. Austin Water treats
  // roughly 120–150 MGD across a hot summer.
  const SCALE = 1.15;
  const produced = (potableObs * SCALE) / 1e6;
  // What the billing system actually captures. The gap covers everything a
  // water audit decomposes separately — unbilled authorised use, apparent
  // losses and real losses — so this is deliberately a single crude capture
  // rate here, and lib/compliance.ts splits it into components. Large US
  // utilities typically bill 84–90 % of what they put into supply.
  const BILLING_CAPTURE = 0.885;
  const billed = (potableExp * SCALE * BILLING_CAPTURE) / 1e6;

  return {
    date,
    producedMgd: round1(produced),
    billedMgd: round1(billed),
    nonRevenuePct: produced > 0 ? round1(((produced - billed) / produced) * 100) : 0,
    leakLossGpd: Math.round(leakGpd * SCALE),
    wastewaterMgd: round1((sewerObs * SCALE) / 1e6),
    inflowExcessMgd: round1(Math.max(0, ((sewerObs - sewerExp) * SCALE) / 1e6)),
    rainIn: rainfallFor(date).inches,
  };
}

export function systemHistory(end: Date, days: number): SystemDay[] {
  const out: SystemDay[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(systemDay(addDays(end, -i)));
  return out;
}

function round1(n: number) { return Math.round(n * 10) / 10; }
function round2(n: number) { return Math.round(n * 100) / 100; }
