// ─────────────────────────────────────────────────────────────────────────────
// Valve isolation and supply redundancy.
//
// "Where is the leak" is answered elsewhere, by the meter catchment. This
// answers the question that comes immediately after it: *what do I have to
// shut, and who loses water while I do it.*
//
// RESOLUTION, AND WHAT THAT MEANS HERE
//
// A real isolation study works on sub-pipe valve topology: valves sit a few
// hundred feet apart, and the segment that goes dry is usually shorter than a
// single block. This network is a lattice at ~0.0125°, so one pipe is already
// about 4,500 ft — longer than a real isolation segment. Modelling valves
// *within* a pipe would be inventing detail the geometry cannot carry.
//
// So the model here is one isolation segment per main: every pipe is assumed
// individually isolatable by the valves at its ends. That is the honest
// granularity, and it leaves the valuable half of the analysis fully intact —
//
//   Who loses supply.  Closing a main only cuts customers off if they have no
//   other path back to a treatment plant. On a looped grid most do; where they
//   do not, that main is a single point of failure and the utility needs to
//   know which ones those are. That is a connectivity question, and this
//   answers it exactly.
//
// Swapping in a real GIS valve layer means replacing buildValves() and letting
// a segment span several pipes; everything downstream of `outageFor` is already
// written against arbitrary closure sets and would not change.
//
// This reads topology only — no hydraulic solve. It says who is cut off, and
// deliberately says nothing about pressure at the ones still connected.
// ─────────────────────────────────────────────────────────────────────────────

import { FACILITIES } from "./austin";
import {
  JUNCTIONS, METERS, PIPES, type Meter, type Pipe,
} from "./network";
import { rng } from "./rand";

export interface Valve {
  id: string;
  pipeId: string;
  /** Junction the valve sits beside — where a crew opens the box. */
  junction: number;
  lat: number;
  lng: number;
  diameterIn: number;
  installYear: number;
  /** Stand-in for a valve exercising record, deterministic from seed. */
  lastExercisedYear: number;
}

const PIPES_BY_ID: Record<string, Pipe> = Object.fromEntries(PIPES.map((p) => [p.id, p]));
const POTABLE_PIPES = PIPES.filter((p) => p.kind === "potable");

/** Junction → potable pipes touching it. */
const INCIDENT = new Map<number, Pipe[]>();
for (const p of POTABLE_PIPES) {
  if (!INCIDENT.has(p.a)) INCIDENT.set(p.a, []);
  if (!INCIDENT.has(p.b)) INCIDENT.set(p.b, []);
  INCIDENT.get(p.a)!.push(p);
  INCIDENT.get(p.b)!.push(p);
}

/** Junctions that carry potable main at all — the rest were never in service. */
const SERVED_JUNCTIONS = JUNCTIONS.filter((j) => INCIDENT.has(j.id));

// ─── Valves ──────────────────────────────────────────────────────────────────
//
// A valve at each end of every main. Gravity sewers are plugged rather than
// valved, so they are out of scope.

function buildValves(): Valve[] {
  const r = rng("austin-valves-v2");
  const out: Valve[] = [];
  for (const p of POTABLE_PIPES) {
    for (const junction of [p.a, p.b]) {
      const j = JUNCTIONS[junction];
      out.push({
        id: `V-${String(out.length + 1).padStart(5, "0")}`,
        pipeId: p.id,
        junction,
        lat: j.lat,
        lng: j.lng,
        diameterIn: p.diameterIn,
        installYear: p.installYear,
        // Utilities are meant to exercise every valve on a cycle and are almost
        // universally behind. The spread is the realistic part.
        lastExercisedYear: 2017 + Math.floor(r() * 9),
      });
    }
  }
  return out;
}

export const VALVES: Valve[] = buildValves();

export const VALVES_BY_ID: Record<string, Valve> = Object.fromEntries(VALVES.map((v) => [v.id, v]));

const VALVES_BY_PIPE = new Map<string, Valve[]>();
for (const v of VALVES) {
  if (!VALVES_BY_PIPE.has(v.pipeId)) VALVES_BY_PIPE.set(v.pipeId, []);
  VALVES_BY_PIPE.get(v.pipeId)!.push(v);
}

export function valvesForPipe(pipeId: string): Valve[] {
  return VALVES_BY_PIPE.get(pipeId) ?? [];
}

// ─── Sources ─────────────────────────────────────────────────────────────────

function nearestJunction(lat: number, lng: number): number {
  let best = 0, bestD = Infinity;
  for (const j of JUNCTIONS) {
    const d = (j.lat - lat) ** 2 + (j.lng - lng) ** 2;
    if (d < bestD) { bestD = d; best = j.id; }
  }
  return best;
}

/** Junctions where treated water enters the system. */
export const SOURCE_JUNCTIONS: number[] = FACILITIES
  .filter((f) => f.kind === "wtp")
  .map((f) => nearestJunction(f.lat, f.lng));

// ─── Connections attribution ─────────────────────────────────────────────────
//
// Meters carry a connection count for the district behind them. To say how many
// customers an outage touches, those counts have to land on junctions. Each
// meter's connections are spread evenly across the junctions in its own bounded
// catchment — crude next to a parcel layer, but it uses the real topology and
// it is stable, which is what makes two isolation plans comparable.

const POTABLE_METERS = METERS.filter((m) => m.kind === "district" || m.kind === "distribution");
const POTABLE_METER_JUNCTIONS = new Set(POTABLE_METERS.map((m) => m.junction));

/** Junctions inside a meter's catchment, bounded by the next metered junction. */
function catchmentJunctions(meter: Meter): number[] {
  const seen = new Set<number>([meter.junction]);
  const stack = [meter.junction];
  while (stack.length) {
    const node = stack.pop()!;
    for (const pipe of INCIDENT.get(node) ?? []) {
      const next = pipe.a === node ? pipe.b : pipe.a;
      if (seen.has(next)) continue;
      seen.add(next);
      // Everything past the next meter belongs to that meter's district.
      if (POTABLE_METER_JUNCTIONS.has(next)) continue;
      stack.push(next);
    }
  }
  return [...seen];
}

function buildConnectionsByJunction(): Map<number, number> {
  const out = new Map<number, number>();
  for (const m of POTABLE_METERS) {
    const junctions = catchmentJunctions(m);
    if (!junctions.length) continue;
    const share = m.connections / junctions.length;
    for (const j of junctions) out.set(j, (out.get(j) ?? 0) + share);
  }
  return out;
}

let connectionsByJunction: Map<number, number> | null = null;

function connectionsAt(junction: number): number {
  if (!connectionsByJunction) connectionsByJunction = buildConnectionsByJunction();
  return connectionsByJunction.get(junction) ?? 0;
}

/** Total connections the attribution accounts for — used to sanity-check shares. */
export function attributedConnections(): number {
  if (!connectionsByJunction) connectionsByJunction = buildConnectionsByJunction();
  let total = 0;
  for (const v of connectionsByJunction.values()) total += v;
  return Math.round(total);
}

// ─── Outage computation ──────────────────────────────────────────────────────

/** Junctions still connected to a treatment plant with `closed` removed. */
function reachableFromSources(closed: Set<string>): Set<number> {
  const seen = new Set<number>();
  const stack: number[] = [];
  for (const s of SOURCE_JUNCTIONS) {
    if (!seen.has(s)) { seen.add(s); stack.push(s); }
  }
  while (stack.length) {
    const node = stack.pop()!;
    for (const pipe of INCIDENT.get(node) ?? []) {
      if (closed.has(pipe.id)) continue;
      const next = pipe.a === node ? pipe.b : pipe.a;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return seen;
}

export interface Outage {
  /** Junctions with no remaining path to a source. */
  junctions: number[];
  customers: number;
  /** Main taken out of service, feet. */
  lengthFt: number;
}

/**
 * Who loses supply when `closedPipeIds` are shut. Written against an arbitrary
 * closure set so a real multi-pipe valve segment drops straight in.
 */
export function outageFor(closedPipeIds: Iterable<string>): Outage {
  const closed = new Set(closedPipeIds);
  const reachable = reachableFromSources(closed);
  const junctions: number[] = [];
  let customers = 0;
  for (const j of SERVED_JUNCTIONS) {
    if (reachable.has(j.id)) continue;
    junctions.push(j.id);
    customers += connectionsAt(j.id);
  }
  let lengthFt = 0;
  for (const pid of closed) lengthFt += PIPES_BY_ID[pid]?.lengthFt ?? 0;
  return { junctions, customers: Math.round(customers), lengthFt };
}

// ─── Isolation plans ─────────────────────────────────────────────────────────

export interface IsolationPlan {
  pipeId: string;
  /** Valves a crew has to find and close. */
  valves: Valve[];
  /** Main taken out of service, feet. */
  isolatedLengthFt: number;
  /** Junctions left with no path to a plant. */
  outOfServiceJunctions: number[];
  customersAffected: number;
  /** Meters that stop reading meaningfully during the shutdown. */
  metersAffected: Meter[];
  /** True when the grid can feed round the closure and nobody goes dry. */
  hasRedundantFeed: boolean;
  /** Valves overdue for exercising, which is what turns a small job into a big one. */
  staleValves: Valve[];
}

const STALE_AFTER_YEARS = 5;

const planCache = new Map<string, IsolationPlan>();

export function isolationFor(pipeId: string): IsolationPlan | null {
  const cached = planCache.get(pipeId);
  if (cached) return cached;

  const pipe = PIPES_BY_ID[pipeId];
  if (!pipe || pipe.kind !== "potable") return null;

  const outage = outageFor([pipeId]);
  const valves = valvesForPipe(pipeId);
  const thisYear = new Date().getFullYear();
  const affected = new Set(outage.junctions);

  const plan: IsolationPlan = {
    pipeId,
    valves,
    isolatedLengthFt: pipe.lengthFt,
    outOfServiceJunctions: outage.junctions,
    customersAffected: outage.customers,
    metersAffected: POTABLE_METERS.filter((m) => affected.has(m.junction)),
    hasRedundantFeed: outage.customers === 0,
    staleValves: valves.filter((v) => thisYear - v.lastExercisedYear > STALE_AFTER_YEARS),
  };

  planCache.set(pipeId, plan);
  return plan;
}

/** The shutdown a break at this meter's district would need, for alert detail. */
export function isolationForMeter(meter: Meter): IsolationPlan | null {
  const candidates = INCIDENT.get(meter.junction) ?? [];
  if (!candidates.length) return null;
  // The largest main at the junction is the one a crew would be shutting.
  const biggest = candidates.reduce((a, b) => (b.diameterIn > a.diameterIn ? b : a));
  return isolationFor(biggest.id);
}

// ─── Criticality ─────────────────────────────────────────────────────────────

export interface CriticalMain {
  pipe: Pipe;
  customersAffected: number;
  /** Junctions cut off. */
  junctionsAffected: number;
  /** Valves on this main that are overdue for exercising. */
  staleValves: number;
  /** Meters that would go blind. */
  metersAffected: number;
}

let criticalCache: CriticalMain[] | null = null;

/**
 * Mains with no redundant feed, worst first — the single points of failure in
 * the distribution grid. This is the list that justifies a looping project, and
 * the list a dispatcher wants sorted before a planned shutdown.
 */
export function criticalMains(limit = 25): CriticalMain[] {
  if (!criticalCache) {
    const thisYear = new Date().getFullYear();
    const rows: CriticalMain[] = [];
    for (const pipe of POTABLE_PIPES) {
      const outage = outageFor([pipe.id]);
      if (outage.customers <= 0) continue;
      const affected = new Set(outage.junctions);
      rows.push({
        pipe,
        customersAffected: outage.customers,
        junctionsAffected: outage.junctions.length,
        staleValves: valvesForPipe(pipe.id).filter((v) => thisYear - v.lastExercisedYear > STALE_AFTER_YEARS).length,
        metersAffected: POTABLE_METERS.filter((m) => affected.has(m.junction)).length,
      });
    }
    rows.sort((a, b) => b.customersAffected - a.customersAffected);
    criticalCache = rows;
  }
  return criticalCache.slice(0, limit);
}

// ─── Valve exercising programme ──────────────────────────────────────────────

export interface ValveProgrammeRow {
  valve: Valve;
  yearsSinceExercised: number;
  /** Customers who lose supply if this valve is needed and will not close. */
  exposure: number;
  pipe: Pipe;
}

/**
 * Valves ranked by what their failure would cost, not by geography. Most
 * utilities exercise on a map sweep; this is the order that actually reduces
 * risk, and the overdue column is why it is not simply the criticality list.
 */
export function valveProgramme(limit = 25): ValveProgrammeRow[] {
  const thisYear = new Date().getFullYear();
  const exposureByPipe = new Map<string, number>();
  for (const row of criticalMains(Number.MAX_SAFE_INTEGER)) {
    exposureByPipe.set(row.pipe.id, row.customersAffected);
  }

  const rows: ValveProgrammeRow[] = VALVES.map((valve) => ({
    valve,
    pipe: PIPES_BY_ID[valve.pipeId],
    yearsSinceExercised: thisYear - valve.lastExercisedYear,
    exposure: exposureByPipe.get(valve.pipeId) ?? 0,
  })).filter((r) => r.exposure > 0);

  // Exposure weighted by how overdue it is.
  rows.sort((a, b) =>
    b.exposure * Math.max(1, b.yearsSinceExercised) - a.exposure * Math.max(1, a.yearsSinceExercised));
  return rows.slice(0, limit);
}

// ─── Headline statistics ─────────────────────────────────────────────────────

export interface IsolationStats {
  valveCount: number;
  mainsCount: number;
  /** Mains whose closure cuts somebody off. */
  criticalMainsCount: number;
  /** Share of mains with a redundant feed, 0–1. */
  redundancy: number;
  /** Customers exposed to the worst single main failure. */
  worstCaseCustomers: number;
  staleValves: number;
}

let statsCache: IsolationStats | null = null;

export function isolationStats(): IsolationStats {
  if (statsCache) return statsCache;
  const thisYear = new Date().getFullYear();
  const critical = criticalMains(Number.MAX_SAFE_INTEGER);
  statsCache = {
    valveCount: VALVES.length,
    mainsCount: POTABLE_PIPES.length,
    criticalMainsCount: critical.length,
    redundancy: POTABLE_PIPES.length ? 1 - critical.length / POTABLE_PIPES.length : 0,
    worstCaseCustomers: critical[0]?.customersAffected ?? 0,
    staleValves: VALVES.filter((v) => thisYear - v.lastExercisedYear > STALE_AFTER_YEARS).length,
  };
  return statsCache;
}
