// ─────────────────────────────────────────────────────────────────────────────
// Synthetic pipe network for the City of Austin service area.
//
// DEMO DATA. The topology is generated deterministically from a fixed seed: a
// jittered lattice of junctions is clipped to the service-area boundary, wired
// into a looped distribution grid, and then two shortest-path trees are grown —
// one from the water treatment plants (pressurised mains) and one down-gradient
// into the wastewater plants (gravity sewers). Pipe diameters taper with the
// number of downstream junctions, which is what gives the map its trunk-and-
// branch look. Replace this whole module with a real GIS import.
// ─────────────────────────────────────────────────────────────────────────────

import {
  BOUNDS, FACILITIES, LNG_ASPECT, PRESSURE_ZONES, distMiles, elevationFt,
  inServiceArea, zoneFor,
} from "./austin";
import { pick, rng } from "./rand";

export type PipeKind = "potable" | "wastewater";
export type PipeMaterial = "Cast Iron" | "Asbestos Cement" | "Ductile Iron" | "PVC" | "HDPE" | "Concrete";

export interface Junction {
  id: number;
  lat: number;
  lng: number;
  elevFt: number;
  zoneId: string;
}

export interface Pipe {
  id: string;
  kind: PipeKind;
  a: number;
  b: number;
  diameterIn: number;
  material: PipeMaterial;
  installYear: number;
  lengthFt: number;
  zoneId: string;
  /** Junctions served downstream — drives diameter and map line weight. */
  downstream: number;
}

export type MeterKind = "district" | "distribution" | "wastewater" | "lift-station";

export interface Meter {
  id: string;
  tag: string;
  name: string;
  kind: MeterKind;
  junction: number;
  lat: number;
  lng: number;
  zoneId: string;
  diameterIn: number;
  installYear: number;
  model: string;
  /** Service connections behind this meter. */
  connections: number;
  /** Junctions downstream — a proxy for how much of the system it covers. */
  coverage: number;
}

// ─── Lattice ─────────────────────────────────────────────────────────────────

const LAT_STEP = 0.0125;
const LNG_STEP = LAT_STEP / LNG_ASPECT;
const LATTICE_COLS = Math.ceil((BOUNDS.lngMax - BOUNDS.lngMin) / LNG_STEP);
const LATTICE_ROWS = Math.ceil((BOUNDS.latMax - BOUNDS.latMin) / LAT_STEP);

// Maps lattice cell (j * LATTICE_COLS + i) → junction id, or -1 when the cell
// fell outside the service area. Filled in by buildJunctions().
const latticeIndex: number[] = [];

const r = rng("austin-network-v1");

function buildJunctions(): Junction[] {
  const out: Junction[] = [];
  for (let j = 0; j < LATTICE_ROWS; j++) {
    for (let i = 0; i < LATTICE_COLS; i++) {
      // Jitter each lattice point so the grid reads as a street network, not graph paper.
      const lat = BOUNDS.latMin + (j + 0.5) * LAT_STEP + (r() - 0.5) * LAT_STEP * 0.55;
      const lng = BOUNDS.lngMin + (i + 0.5) * LNG_STEP + (r() - 0.5) * LNG_STEP * 0.55;
      if (!inServiceArea(lng, lat)) { latticeIndex.push(-1); continue; }
      latticeIndex.push(out.length);
      out.push({ id: out.length, lat, lng, elevFt: elevationFt(lat, lng), zoneId: zoneFor(lat, lng).id });
    }
  }
  return out;
}

export const JUNCTIONS: Junction[] = buildJunctions();

function cellAt(i: number, j: number): number {
  if (i < 0 || i >= LATTICE_COLS || j < 0 || j >= LATTICE_ROWS) return -1;
  return latticeIndex[j * LATTICE_COLS + i] ?? -1;
}

// ─── Adjacency ───────────────────────────────────────────────────────────────

interface Edge { a: number; b: number; miles: number }

function buildEdges(): Edge[] {
  const edges: Edge[] = [];
  const add = (a: number, b: number) => {
    if (a < 0 || b < 0) return;
    const A = JUNCTIONS[a], B = JUNCTIONS[b];
    edges.push({ a, b, miles: distMiles(A.lat, A.lng, B.lat, B.lng) });
  };
  for (let j = 0; j < LATTICE_ROWS; j++) {
    for (let i = 0; i < LATTICE_COLS; i++) {
      const here = cellAt(i, j);
      if (here < 0) continue;
      // East and north neighbours only, so each pair is considered once.
      if (r() > 0.18) add(here, cellAt(i + 1, j));
      if (r() > 0.18) add(here, cellAt(i, j + 1));
      // A few diagonals — real grids have plenty of skewed blocks.
      if (r() < 0.14) add(here, cellAt(i + 1, j + 1));
    }
  }
  return edges;
}

const EDGES = buildEdges();

function adjacency(edges: Edge[]): Map<number, { to: number; miles: number }[]> {
  const adj = new Map<number, { to: number; miles: number }[]>();
  for (const e of edges) {
    if (!adj.has(e.a)) adj.set(e.a, []);
    if (!adj.has(e.b)) adj.set(e.b, []);
    adj.get(e.a)!.push({ to: e.b, miles: e.miles });
    adj.get(e.b)!.push({ to: e.a, miles: e.miles });
  }
  return adj;
}

const ADJ = adjacency(EDGES);

// ─── Shortest-path trees ─────────────────────────────────────────────────────

/**
 * Dijkstra from a set of source junctions. `cost` lets the wastewater pass
 * penalise uphill runs so its tree follows the terrain into the valleys.
 */
function shortestPathTree(
  sources: number[],
  cost: (from: Junction, to: Junction, miles: number) => number,
): { parent: Map<number, number>; order: number[] } {
  const dist = new Map<number, number>();
  const parent = new Map<number, number>();
  const visited = new Set<number>();
  const order: number[] = [];
  const queue: { node: number; d: number }[] = [];

  for (const s of sources) { dist.set(s, 0); queue.push({ node: s, d: 0 }); }

  while (queue.length) {
    // Small graph (~400 nodes): a linear scan beats the cost of a real heap.
    let bi = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].d < queue[bi].d) bi = i;
    const { node } = queue.splice(bi, 1)[0];
    if (visited.has(node)) continue;
    visited.add(node);
    order.push(node);

    for (const nb of ADJ.get(node) ?? []) {
      if (visited.has(nb.to)) continue;
      const d = (dist.get(node) ?? 0) + cost(JUNCTIONS[node], JUNCTIONS[nb.to], nb.miles);
      if (d < (dist.get(nb.to) ?? Infinity)) {
        dist.set(nb.to, d);
        parent.set(nb.to, node);
        queue.push({ node: nb.to, d });
      }
    }
  }
  return { parent, order };
}

/** Downstream junction counts, accumulated leaf → root over a spanning tree. */
function subtreeSizes(parent: Map<number, number>, order: number[]): Map<number, number> {
  const size = new Map<number, number>();
  for (const n of order) size.set(n, 1);
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i];
    const p = parent.get(n);
    if (p !== undefined) size.set(p, (size.get(p) ?? 1) + (size.get(n) ?? 1));
  }
  return size;
}

/** Junction nearest to a lat/lng — used to hang facilities off the lattice. */
function nearestJunction(lat: number, lng: number): number {
  let best = 0, bestD = Infinity;
  for (const j of JUNCTIONS) {
    const d = (j.lat - lat) ** 2 + (j.lng - lng) ** 2;
    if (d < bestD) { bestD = d; best = j.id; }
  }
  return best;
}

const WTP_ROOTS = FACILITIES.filter((f) => f.kind === "wtp").map((f) => nearestJunction(f.lat, f.lng));
const WWTP_ROOTS = FACILITIES.filter((f) => f.kind === "wwtp").map((f) => nearestJunction(f.lat, f.lng));

// Pressurised mains: plain distance — pumps make elevation a cost, not a barrier.
const potableTree = shortestPathTree(WTP_ROOTS, (_f, _t, miles) => miles);
const potableSize = subtreeSizes(potableTree.parent, potableTree.order);

// Gravity sewers: climbing is heavily penalised so the tree drains downhill.
const sewerTree = shortestPathTree(WWTP_ROOTS, (from, to, miles) => {
  const climbFt = Math.max(0, to.elevFt - from.elevFt);
  return miles + climbFt * 0.004;
});
const sewerSize = subtreeSizes(sewerTree.parent, sewerTree.order);

// ─── Pipes ───────────────────────────────────────────────────────────────────

const POTABLE_DIAMETERS = [6, 8, 12, 16, 20, 24, 30, 36, 48];
const SEWER_DIAMETERS = [8, 10, 12, 15, 18, 24, 30, 42, 54];

function diameterFor(downstream: number, table: number[]): number {
  // Diameter grows with the log of the served area — the usual hydraulic scaling.
  const idx = Math.min(table.length - 1, Math.floor(Math.log2(downstream + 1)));
  return table[idx];
}

function materialFor(year: number, kind: PipeKind): PipeMaterial {
  if (kind === "wastewater") return year < 1975 ? "Concrete" : year < 1995 ? "Ductile Iron" : "PVC";
  if (year < 1955) return "Cast Iron";
  if (year < 1978) return "Asbestos Cement";
  if (year < 2000) return "Ductile Iron";
  if (year < 2012) return "PVC";
  return "HDPE";
}

/**
 * Older pipe downtown, newer pipe at the edges — the usual radial age gradient
 * around a historic core, with noise so it isn't a perfect bullseye.
 */
function installYearFor(lat: number, lng: number, rand: () => number): number {
  const milesFromCore = distMiles(lat, lng, 30.268, -97.743);
  const base = 1928 + Math.min(78, milesFromCore * 8.5);
  return Math.round(Math.min(2023, base + (rand() - 0.5) * 26));
}

function buildPipes(): Pipe[] {
  const pr = rng("austin-pipes-v1");
  const out: Pipe[] = [];

  const emit = (a: number, b: number, kind: PipeKind, downstream: number, seq: number) => {
    const A = JUNCTIONS[a], B = JUNCTIONS[b];
    const midLat = (A.lat + B.lat) / 2, midLng = (A.lng + B.lng) / 2;
    const year = installYearFor(midLat, midLng, pr);
    out.push({
      id: `${kind === "potable" ? "WM" : "SS"}-${String(seq).padStart(5, "0")}`,
      kind,
      a, b,
      diameterIn: diameterFor(downstream, kind === "potable" ? POTABLE_DIAMETERS : SEWER_DIAMETERS),
      material: materialFor(year, kind),
      installYear: year,
      lengthFt: Math.round(distMiles(A.lat, A.lng, B.lat, B.lng) * 5280),
      zoneId: zoneFor(midLat, midLng).id,
      downstream,
    });
  };

  // Every lattice edge carries a water main. Edges that are part of the supply
  // tree get the true downstream count; the remaining loop ties stay small.
  let seq = 1;
  for (const e of EDGES) {
    const onTree = potableTree.parent.get(e.b) === e.a || potableTree.parent.get(e.a) === e.b;
    const child = potableTree.parent.get(e.b) === e.a ? e.b : e.a;
    emit(e.a, e.b, "potable", onTree ? (potableSize.get(child) ?? 1) : 2, seq++);
  }

  // Sewers only follow the drainage tree — collectors, not a looped grid.
  seq = 1;
  for (const [child, parent] of sewerTree.parent) {
    emit(parent, child, "wastewater", sewerSize.get(child) ?? 1, seq++);
  }

  return out;
}

export const PIPES: Pipe[] = buildPipes();

// ─── Meters ──────────────────────────────────────────────────────────────────

const METER_MODELS = [
  "Sensus OMNI C2", "Badger M2000", "Netafim FM-8", "Krohne Waterflux 3070",
  "Siemens MAG 8000", "Endress+Hauser Promag W",
];

const ZONE_CODE: Record<string, string> = {
  "z-cen": "CEN", "z-nc": "NC", "z-nw": "NW", "z-fn": "FN",
  "z-sw": "SW", "z-sc": "SC", "z-e": "E", "z-se": "SE",
};

const STREETS = [
  "Lamar Blvd", "Congress Ave", "Burnet Rd", "Guadalupe St", "Manor Rd", "Riverside Dr",
  "Slaughter Ln", "William Cannon Dr", "Braker Ln", "Parmer Ln", "Anderson Ln", "Koenig Ln",
  "Airport Blvd", "Cesar Chavez St", "Barton Springs Rd", "Ben White Blvd", "Oltorf St",
  "Duval St", "Springdale Rd", "Cameron Rd", "Rundberg Ln", "Metric Blvd", "Howard Ln",
  "Dessau Rd", "Pleasant Valley Rd", "Menchaca Rd", "Bee Cave Rd", "Spicewood Springs Rd",
];

/** Intersection-style site name, e.g. "Burnet Rd & Koenig Ln". */
function siteName(rand: () => number): string {
  const a = pick(rand, STREETS);
  let b = pick(rand, STREETS);
  if (b === a) b = STREETS[(STREETS.indexOf(a) + 7) % STREETS.length];
  return `${a} & ${b}`;
}

function buildMeters(): Meter[] {
  const mr = rng("austin-meters-v1");
  const out: Meter[] = [];
  const used = new Set<number>();

  const ranked = (size: Map<number, number>, tree: { order: number[] }) =>
    [...tree.order].sort((a, b) => (size.get(b) ?? 0) - (size.get(a) ?? 0));

  const push = (junction: number, kind: MeterKind, coverage: number, tag: string) => {
    used.add(junction);
    const j = JUNCTIONS[junction];
    out.push({
      id: `m-${out.length + 1}`,
      tag,
      name: siteName(mr),
      kind,
      junction,
      lat: j.lat,
      lng: j.lng,
      zoneId: j.zoneId,
      diameterIn: kind === "district" ? pick(mr, [12, 16, 20, 24]) : kind === "wastewater" ? pick(mr, [18, 24, 30]) : pick(mr, [6, 8, 10, 12]),
      // Meters get swapped out far more often than the pipe they sit on.
      installYear: 2006 + Math.floor(mr() * 19),
      model: pick(mr, METER_MODELS),
      connections: Math.round(coverage * (kind === "district" ? 210 : 70) * (0.7 + mr() * 0.6)),
      coverage,
    });
  };

  /** Walk candidates in priority order, keeping meters at least `minGapMiles` apart. */
  const place = (
    candidates: number[],
    kind: MeterKind,
    limit: number,
    minGapMiles: number,
    size: Map<number, number>,
    tagFor: (junction: number, seq: number) => string,
  ) => {
    const placed: Junction[] = [];
    let seq = 0;
    for (const n of candidates) {
      if (placed.length >= limit) break;
      if (used.has(n)) continue;
      const j = JUNCTIONS[n];
      if (placed.some((p) => distMiles(p.lat, p.lng, j.lat, j.lng) < minGapMiles)) continue;
      placed.push(j);
      push(n, kind, size.get(n) ?? 1, tagFor(n, ++seq));
    }
  };

  // District (DMA inlet) meters sit on the highest-flow supply junctions.
  // Numbering restarts per pressure zone, the way a utility would tag them.
  const dmaSeqByZone: Record<string, number> = {};
  const potableRanked = ranked(potableSize, potableTree);
  place(potableRanked, "district", 26, 1.6, potableSize, (n) => {
    const code = ZONE_CODE[JUNCTIONS[n].zoneId];
    dmaSeqByZone[code] = (dmaSeqByZone[code] ?? 0) + 1;
    return `DMA-${code}-${String(dmaSeqByZone[code]).padStart(2, "0")}`;
  });

  // Distribution meters sample the mid-sized mains left over.
  place(potableRanked.slice(25), "distribution", 34, 1.1, potableSize,
    (_n, seq) => `FM-${1041 + seq}`);

  // Wastewater flow monitors on the big interceptors.
  const sewerRanked = ranked(sewerSize, sewerTree);
  place(sewerRanked, "wastewater", 22, 1.4, sewerSize, (_n, seq) => `WWF-${300 + seq}`);

  // Lift stations — low points on the sewer tree that have to pump uphill.
  const lowFirst = [...sewerTree.order].sort((a, b) => JUNCTIONS[a].elevFt - JUNCTIONS[b].elevFt);
  place(lowFirst, "lift-station", 10, 1.8, sewerSize,
    (_n, seq) => `LS-${String(10 + seq).padStart(2, "0")}`);

  // Coverage counts are lattice junctions, not customers. Rescale each class so
  // the totals land near a real Austin-sized utility (~300k connections), while
  // keeping the relative sizing the tree produced.
  const TARGETS: Record<MeterKind, number> = {
    district: 212_000,
    distribution: 44_000,
    wastewater: 188_000,
    "lift-station": 17_000,
  };
  for (const kind of Object.keys(TARGETS) as MeterKind[]) {
    const group = out.filter((m) => m.kind === kind);
    const total = group.reduce((s, m) => s + m.connections, 0);
    if (!total) continue;
    const k = TARGETS[kind] / total;
    for (const m of group) m.connections = Math.max(120, Math.round(m.connections * k));
  }

  return out;
}

export const METERS: Meter[] = buildMeters();

export const METERS_BY_ID: Record<string, Meter> = Object.fromEntries(METERS.map((m) => [m.id, m]));

// ─── Hydraulic topology ──────────────────────────────────────────────────────
//
// The two spanning trees are what make the network navigable: they say which
// way water travels, so the map can answer "what is downstream of this meter"
// — which is the question a leak crew actually asks.

const PIPE_BY_EDGE = new Map<string, Pipe>();
for (const p of PIPES) {
  PIPE_BY_EDGE.set(`${p.kind}:${Math.min(p.a, p.b)}-${Math.max(p.a, p.b)}`, p);
}

function childrenOf(parent: Map<number, number>): Map<number, number[]> {
  const kids = new Map<number, number[]>();
  for (const [child, par] of parent) {
    if (!kids.has(par)) kids.set(par, []);
    kids.get(par)!.push(child);
  }
  return kids;
}

const POTABLE_CHILDREN = childrenOf(potableTree.parent);
const SEWER_CHILDREN = childrenOf(sewerTree.parent);

function systemOf(m: Meter): PipeKind {
  return m.kind === "wastewater" || m.kind === "lift-station" ? "wastewater" : "potable";
}

// Junctions that carry a meter, per system. Walking downstream stops at these:
// nested district metering means each meter is accountable only as far as the
// next meter below it, and everything past that belongs to a different district.
const METERED_JUNCTIONS: Record<PipeKind, Set<number>> = {
  potable: new Set(METERS.filter((m) => systemOf(m) === "potable").map((m) => m.junction)),
  wastewater: new Set(METERS.filter((m) => systemOf(m) === "wastewater").map((m) => m.junction)),
};

/**
 * Pipes fed from `junction`, down to the next metered junction on each branch.
 *
 * This is the district a meter is actually accountable for, and — when that
 * meter is reporting excess night flow — the length of main a crew has to
 * survey to find the leak. Walking the whole subtree instead would hand them
 * hundreds of miles that a downstream meter has already cleared.
 */
export function downstreamPipes(junction: number, kind: PipeKind, bounded = true): Pipe[] {
  const kids = kind === "potable" ? POTABLE_CHILDREN : SEWER_CHILDREN;
  const stopAt = bounded ? METERED_JUNCTIONS[kind] : null;
  const out: Pipe[] = [];
  const stack = [junction];
  const seen = new Set<number>([junction]);
  while (stack.length) {
    const node = stack.pop()!;
    for (const child of kids.get(node) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      const pipe = PIPE_BY_EDGE.get(`${kind}:${Math.min(node, child)}-${Math.max(node, child)}`);
      if (pipe) out.push(pipe);
      // The main *reaching* a downstream meter is this district's to maintain;
      // everything beyond it is that meter's problem.
      if (stopAt?.has(child)) continue;
      stack.push(child);
    }
  }
  return out;
}

/** The district a meter is accountable for, bounded by downstream meters. */
export function meterCatchment(meter: Meter): Pipe[] {
  return downstreamPipes(meter.junction, systemOf(meter));
}

// Flow carried by each pipe, estimated from how many junctions sit downstream
// of it. Loop ties in the distribution grid carry little; trunk mains out of a
// plant carry nearly everything.
const POTABLE_SYSTEM_GPM = 84_700; // ≈ 122 MGD
const SEWER_SYSTEM_GPM = 37_000;   // ≈ 53 MGD

const potableTreeJunctions = Math.max(1, potableTree.order.length);
const sewerTreeJunctions = Math.max(1, sewerTree.order.length);

export const PIPE_FLOW_GPM: Record<string, number> = Object.fromEntries(
  PIPES.map((p) => [
    p.id,
    p.kind === "potable"
      ? (p.downstream / potableTreeJunctions) * POTABLE_SYSTEM_GPM
      : (p.downstream / sewerTreeJunctions) * SEWER_SYSTEM_GPM,
  ]),
);

export const MAX_PIPE_FLOW_GPM = Math.max(...Object.values(PIPE_FLOW_GPM));

/** Total mains length in miles, by kind — used on the overview tiles. */
export function networkMiles(kind?: PipeKind): number {
  return PIPES
    .filter((p) => !kind || p.kind === kind)
    .reduce((sum, p) => sum + p.lengthFt, 0) / 5280;
}

/** Average install year weighted by length — the "how old is our system" number. */
export function meanPipeAge(kind?: PipeKind, year = new Date().getFullYear()): number {
  const list = PIPES.filter((p) => !kind || p.kind === kind);
  const total = list.reduce((s, p) => s + p.lengthFt, 0);
  if (!total) return 0;
  return list.reduce((s, p) => s + p.lengthFt * (year - p.installYear), 0) / total;
}
