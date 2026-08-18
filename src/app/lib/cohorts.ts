// ─────────────────────────────────────────────────────────────────────────────
// Spatial peer cohorts.
//
// LEAK-NET scores a district's night flow against a peer baseline. Which peers
// you pick decides what the detector can and cannot see.
//
// The original baseline was every meter of the same class, city-wide. That is
// robust but blunt, because it assumes the whole city moves together. It does
// not. Irrigation surges on the north side and not the south; a cold front
// crosses one half of the service area; a school district returns from holiday.
// Against a city-wide median, every meter in the affected region looks
// anomalous at once — and if the affected region is large enough it drags the
// median far enough to hide a genuine leak somewhere else.
//
// A leak does something a demand shift does not: it lifts ONE district relative
// to its immediate neighbours. So the peer group should be the neighbours —
// nearest along the pipe network, not nearest in a straight line, because two
// meters either side of the Colorado River are half a mile apart and
// hydraulically unrelated.
//
// This is pure topology. It needs no training data, no labels and no inference
// infrastructure, and it uses the network model the product already has.
// ─────────────────────────────────────────────────────────────────────────────

import { METERS, METERS_BY_ID, PIPES, type Meter, type MeterKind, type PipeKind } from "./network";

export interface Neighbour {
  meterId: string;
  /** Shortest path along mains, miles. */
  distanceMiles: number;
}

/** Which system a meter sits on. Sewer meters never peer with potable ones. */
function systemOf(m: Meter): PipeKind {
  return m.kind === "wastewater" || m.kind === "lift-station" ? "wastewater" : "potable";
}

// ─── Graph ───────────────────────────────────────────────────────────────────

interface Edge { to: number; miles: number }

function buildAdjacency(kind: PipeKind): Map<number, Edge[]> {
  const adj = new Map<number, Edge[]>();
  const push = (from: number, to: number, miles: number) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push({ to, miles });
  };
  for (const p of PIPES) {
    if (p.kind !== kind) continue;
    const miles = p.lengthFt / 5280;
    push(p.a, p.b, miles);
    push(p.b, p.a, miles);
  }
  return adj;
}

const ADJACENCY: Record<PipeKind, Map<number, Edge[]>> = {
  potable: buildAdjacency("potable"),
  wastewater: buildAdjacency("wastewater"),
};

/** Meters sitting on each junction, per system. */
function buildMeterIndex(): Record<PipeKind, Map<number, string[]>> {
  const out: Record<PipeKind, Map<number, string[]>> = {
    potable: new Map(),
    wastewater: new Map(),
  };
  for (const m of METERS) {
    const sys = systemOf(m);
    const list = out[sys].get(m.junction) ?? [];
    list.push(m.id);
    out[sys].set(m.junction, list);
  }
  return out;
}

const METERS_AT_JUNCTION = buildMeterIndex();

/**
 * Network distance from one meter to every other meter on the same system.
 *
 * Dijkstra over ~476 junctions per meter, done once at module load. A binary
 * heap would be faster in principle; at this size the linear scan wins on
 * simplicity and the whole precompute is a few milliseconds.
 */
function distancesFrom(meter: Meter, maxMiles: number): Neighbour[] {
  const sys = systemOf(meter);
  const adj = ADJACENCY[sys];
  const meterAt = METERS_AT_JUNCTION[sys];

  const dist = new Map<number, number>([[meter.junction, 0]]);
  const visited = new Set<number>();
  const queue: { node: number; d: number }[] = [{ node: meter.junction, d: 0 }];
  const found: Neighbour[] = [];

  while (queue.length) {
    let bi = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].d < queue[bi].d) bi = i;
    const { node, d } = queue.splice(bi, 1)[0];
    if (visited.has(node)) continue;
    visited.add(node);
    // Everything beyond the radius is beyond it for every remaining node too.
    if (d > maxMiles) break;

    for (const id of meterAt.get(node) ?? []) {
      if (id !== meter.id) found.push({ meterId: id, distanceMiles: Math.round(d * 100) / 100 });
    }

    for (const e of adj.get(node) ?? []) {
      if (visited.has(e.to)) continue;
      const next = d + e.miles;
      if (next < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, next);
        queue.push({ node: e.to, d: next });
      }
    }
  }

  return found.sort((a, b) => a.distanceMiles - b.distanceMiles);
}

/**
 * Radius the precompute walks out to. Austin's service area is roughly 25 miles
 * across, so this reaches far enough to always fill a cohort where the network
 * is connected, and stops early where it is not.
 */
const PRECOMPUTE_RADIUS_MILES = 30;

const NEIGHBOURS: Map<string, Neighbour[]> = new Map(
  METERS.map((m) => [m.id, distancesFrom(m, PRECOMPUTE_RADIUS_MILES)]),
);

/** Every reachable peer on the same system, nearest first. */
export function neighboursOf(meterId: string): Neighbour[] {
  return NEIGHBOURS.get(meterId) ?? [];
}

// ─── Cohort selection ────────────────────────────────────────────────────────

export interface CohortSelection {
  meterId: string;
  peerIds: string[];
  /** How the peers were chosen. */
  basis: "spatial" | "class";
  /** Network distance to the furthest peer included, miles. */
  spanMiles: number;
}

export interface CohortOptions {
  /** Peers to aim for. */
  size: number;
  /** Below this many spatial peers, fall back to the class-wide cohort. */
  minSize: number;
  /** Peers further than this along the network are not peers. */
  radiusMiles: number;
  /** Peer only with meters of the same class. */
  sameKindOnly: boolean;
}

export const DEFAULT_COHORT_OPTIONS: CohortOptions = {
  size: 10,
  minSize: 6,
  radiusMiles: 12,
  sameKindOnly: true,
};

/**
 * Peers for one meter.
 *
 * Falls back to the class-wide group where the network cannot supply enough
 * neighbours — an isolated branch, or a system that has not been fully
 * digitised. The fallback is reported rather than hidden: a score computed
 * against a city-wide baseline means something different from one computed
 * against six neighbours, and the operator should be able to see which they
 * are looking at.
 */
export function selectCohort(
  meterId: string,
  candidateIds: string[],
  options: CohortOptions = DEFAULT_COHORT_OPTIONS,
): CohortSelection {
  const meter = METERS_BY_ID[meterId];
  const candidates = new Set(candidateIds.filter((id) => id !== meterId));

  const spatial = neighboursOf(meterId)
    .filter((n) => {
      if (!candidates.has(n.meterId)) return false;
      if (n.distanceMiles > options.radiusMiles) return false;
      if (options.sameKindOnly && METERS_BY_ID[n.meterId]?.kind !== meter?.kind) return false;
      return true;
    })
    .slice(0, options.size);

  if (spatial.length >= options.minSize) {
    return {
      meterId,
      peerIds: spatial.map((n) => n.meterId),
      basis: "spatial",
      spanMiles: spatial[spatial.length - 1].distanceMiles,
    };
  }

  return {
    meterId,
    peerIds: [...candidates],
    basis: "class",
    spanMiles: 0,
  };
}

// ─── Reporting ───────────────────────────────────────────────────────────────

export interface CohortCoverage {
  kind: MeterKind;
  total: number;
  spatial: number;
  fallback: number;
  medianSpanMiles: number;
}

/** How much of the network can be scored against real neighbours. */
export function cohortCoverage(options: CohortOptions = DEFAULT_COHORT_OPTIONS): CohortCoverage[] {
  const kinds: MeterKind[] = ["district", "distribution", "wastewater", "lift-station"];
  return kinds.map((kind) => {
    const group = METERS.filter((m) => m.kind === kind);
    const ids = group.map((m) => m.id);
    const selections = group.map((m) => selectCohort(m.id, ids, options));
    const spans = selections
      .filter((s) => s.basis === "spatial")
      .map((s) => s.spanMiles)
      .sort((a, b) => a - b);
    return {
      kind,
      total: group.length,
      spatial: selections.filter((s) => s.basis === "spatial").length,
      fallback: selections.filter((s) => s.basis === "class").length,
      medianSpanMiles: spans.length ? spans[spans.length >> 1] : 0,
    };
  });
}
