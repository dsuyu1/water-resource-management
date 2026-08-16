// Austin service-area map.
//
// The original dashboard drew an interpolated halftone field, which suited
// pollen: an atmospheric quantity genuinely exists everywhere and diffuses, so
// interpolating between sensors is meaningful. A distribution system holds no
// water outside its own mains, so that encoding is physically wrong here — it
// implies leak risk in a park with no pipe under it, and it buries the asset
// the whole product is about.
//
// So the network is the picture. Every mode paints onto pipe segments or onto
// real district boundaries. Kept from the original: the projection, the stepped
// boundary raster, the dot-grid card, the chrome, and the severity palette.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BOUNDS, FACILITIES, PRESSURE_ZONES, SERVICE_AREA, WATERWAYS, inServiceArea,
} from "../../lib/austin";
import {
  JUNCTIONS, METERS_BY_ID, PIPES, PIPE_FLOW_GPM, MAX_PIPE_FLOW_GPM,
  meterCatchment, type Meter, type Pipe,
} from "../../lib/network";
import { PIPE_RISK } from "../../lib/assetRisk";
import { riskByMeter } from "../../lib/anomaly";
import { lastStormOnOrBefore, meterDay, meterHours, rainfallFor, stormCellsAt } from "../../lib/flow";
import { ageColor, bandColor, continuousColor, SEVERITY_BANDS, type MapMode } from "../../lib/severity";
import { TimeBar, type Range } from "./TimeBar";
import { ZoomScrubber } from "./ZoomScrubber";
import { FONT_LABEL } from "./Primitives";
import type { DigitizedSegment } from "../../lib/ingest";

export type { MapMode };
export type Viewport = "mobile" | "tablet" | "desktop";

export interface MapLayers {
  potable: boolean;
  wastewater: boolean;
  meters: boolean;
  facilities: boolean;
  radar: boolean;
  candidates: boolean;
}

export const DEFAULT_LAYERS: MapLayers = {
  potable: true, wastewater: true, meters: true, facilities: true, radar: false, candidates: false,
};

/** Weather overlay reads cool and translucent so it never fights the risk ramp. */
const RADAR_COLOR = "#4A93C9";

export const MODE_META: Record<MapMode, { label: string; legend: string; tip: string }> = {
  risk: {
    label: "Risk",
    legend: "Failure Risk",
    tip: "Likelihood × consequence per segment: material, age, diameter and pressure weighed against carried flow and customers served.",
  },
  flow: {
    label: "Flow",
    legend: "Carried Flow",
    tip: "Line weight follows the flow each main carries, so trunk mains out of the plants read heavy and branches taper away.",
  },
  age: {
    label: "Age",
    legend: "Install Year",
    tip: "Installation year per segment. The historic core went in first, so age falls off roughly with distance from downtown.",
  },
  district: {
    label: "Districts",
    legend: "Night-Flow Excess",
    tip: "Pressure zones shaded by the worst night-flow excess any district meter inside them is reporting today.",
  },
};

interface Props {
  date: Date;
  onChangeDate: (d: Date) => void;
  range: Range;
  onChangeRange: (r: Range) => void;
  mode: MapMode;
  onChangeMode: (m: MapMode) => void;
  layers: MapLayers;
  onChangeLayers: (l: MapLayers) => void;
  theme: "light" | "dark";
  selectedMeterId: string | null;
  onSelectMeter: (id: string | null) => void;
  /** Meters this role is allowed to see. */
  visibleMeters: Meter[];
  /** Candidate segments from a digitization job, drawn as a review overlay. */
  candidates?: DigitizedSegment[];
  viewport?: Viewport;
  isDocked?: boolean;
}

// ─── Projection ──────────────────────────────────────────────────────────────

const W = 640;
const H = 720;
// Map box inside the viewBox. Sized so a degree of longitude draws 0.87× a
// degree of latitude, matching the ground truth at 30°N.
const MX0 = 31, MX1 = 609;
const MY0 = 20, MY1 = 700;

export function project(lat: number, lng: number) {
  return {
    x: ((lng - BOUNDS.lngMin) / (BOUNDS.lngMax - BOUNDS.lngMin)) * (MX1 - MX0) + MX0,
    y: (1 - (lat - BOUNDS.latMin) / (BOUNDS.latMax - BOUNDS.latMin)) * (MY1 - MY0) + MY0,
  };
}

function unproject(x: number, y: number) {
  return {
    lng: ((x - MX0) / (MX1 - MX0)) * (BOUNDS.lngMax - BOUNDS.lngMin) + BOUNDS.lngMin,
    lat: BOUNDS.latMin + (1 - (y - MY0) / (MY1 - MY0)) * (BOUNDS.latMax - BOUNDS.latMin),
  };
}

const BORDER_STEP = 5;
const ZONE_STEP = 10;
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 6;
const CONTENT_X0 = 20, CONTENT_X1 = 620, CONTENT_Y0 = 10, CONTENT_Y1 = 710;

// ─── Static raster geometry ──────────────────────────────────────────────────

interface RasterCell {
  i: number; j: number;
  x: number; y: number;
  inside: boolean;
  zoneId: string;
}

/** Sample the service area on a square lattice. Geometry only — built once. */
function raster(step: number, withZones: boolean): { cells: RasterCell[]; cols: number; rows: number } {
  const cols = Math.floor((MX1 - MX0) / step);
  const rows = Math.floor((MY1 - MY0) / step);
  const cells: RasterCell[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = MX0 + (i + 0.5) * step;
      const y = MY0 + (j + 0.5) * step;
      const { lat, lng } = unproject(x, y);
      const inside = inServiceArea(lng, lat);
      let zoneId = "";
      if (inside && withZones) {
        let bestD = Infinity;
        for (const z of PRESSURE_ZONES) {
          const d = (z.lat - lat) ** 2 + (z.lng - lng) ** 2;
          if (d < bestD) { bestD = d; zoneId = z.id; }
        }
      }
      cells.push({ i, j, x, y, inside, zoneId });
    }
  }
  return { cells, cols, rows };
}

/** Stepped boundary edges — the halftone "coastline" from the original map. */
const BORDER_SEGMENTS = (() => {
  const { cells, cols, rows } = raster(BORDER_STEP, false);
  const at = (i: number, j: number) => (i >= 0 && i < cols && j >= 0 && j < rows ? cells[j * cols + i] : null);
  const half = BORDER_STEP / 2;
  const segs: [number, number, number, number][] = [];
  for (const c of cells) {
    if (!c.inside) continue;
    const left = c.x - half, right = c.x + half, top = c.y - half, bot = c.y + half;
    if (!at(c.i - 1, c.j)?.inside) segs.push([left, top, left, bot]);
    if (!at(c.i + 1, c.j)?.inside) segs.push([right, top, right, bot]);
    if (!at(c.i, c.j - 1)?.inside) segs.push([left, top, right, top]);
    if (!at(c.i, c.j + 1)?.inside) segs.push([left, bot, right, bot]);
  }
  return segs;
})();

/** Zone-assigned cells, so districts can be shaded without polygon boundaries. */
const ZONE_RASTER = raster(ZONE_STEP, true).cells.filter((c) => c.inside);

const SERVICE_AREA_PATH = (() => {
  const pts = SERVICE_AREA.map(([lng, lat]) => project(lat, lng));
  return `M${pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" L")} Z`;
})();

const WATERWAY_PATHS = WATERWAYS.map((w) => ({
  ...w,
  d: `M${w.path.map(([lng, lat]) => { const p = project(lat, lng); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" L")}`,
}));

// ─── Pipe geometry, with everything the renderer needs baked in ──────────────

const THIS_YEAR = new Date().getFullYear();

interface DrawnPipe {
  id: string;
  x1: number; y1: number; x2: number; y2: number;
  cx: number; cy: number;
  kind: Pipe["kind"];
  /** Normalised diameter, 0–1. */
  bore: number;
  /** Failure risk, 0–10. */
  risk: number;
  /** Normalised carried flow, perceptually eased. */
  flow: number;
  installYear: number;
}

const DRAWN_PIPES: DrawnPipe[] = PIPES.map((p) => {
  const A = JUNCTIONS[p.a], B = JUNCTIONS[p.b];
  const a = project(A.lat, A.lng), b = project(B.lat, B.lng);
  const flowRaw = (PIPE_FLOW_GPM[p.id] ?? 0) / MAX_PIPE_FLOW_GPM;
  return {
    id: p.id,
    x1: a.x, y1: a.y, x2: b.x, y2: b.y,
    cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2,
    kind: p.kind,
    bore: Math.min(1, Math.max(0, (p.diameterIn - 6) / 42)),
    risk: PIPE_RISK[p.id].score,
    // Flow spans several orders of magnitude; a power curve keeps the branches
    // visible instead of collapsing everything but the trunks to a hairline.
    flow: Math.pow(flowRaw, 0.36),
    installYear: p.installYear,
  };
});

const ZONE_CENTROIDS = PRESSURE_ZONES.map((z) => ({ ...z, ...project(z.lat, z.lng) }));
const DRAWN_FACILITIES = FACILITIES.map((f) => ({ ...f, ...project(f.lat, f.lng) }));

const METER_RADIUS: Record<Meter["kind"], number> = {
  district: 4.2, distribution: 2.8, wastewater: 3.6, "lift-station": 3.2,
};

/** Stroke, weight and opacity for one pipe under the active mode. */
function pipeStyle(p: DrawnPipe, mode: MapMode, dimmed: boolean) {
  let stroke = "var(--strata-ink)";
  let width: number;
  let opacity: number;

  switch (mode) {
    case "risk": {
      const t = p.risk / 10;
      stroke = continuousColor(p.risk);
      width = 0.35 + p.bore * 1.5 + t * 0.5;
      opacity = 0.28 + t * 0.68;
      break;
    }
    case "flow":
      width = 0.22 + p.flow * 2.9;
      opacity = 0.16 + p.flow * 0.62;
      break;
    case "age":
      stroke = ageColor(p.installYear, THIS_YEAR);
      width = 0.35 + p.bore * 1.5;
      opacity = 0.5 + p.bore * 0.3;
      break;
    case "district":
      // Districts lead; the network recedes to context.
      width = 0.3 + p.bore * 1.2;
      opacity = 0.18 + p.bore * 0.22;
      break;
  }

  if (dimmed) opacity *= 0.28;
  return { stroke, width, opacity };
}

// ─── Legends ─────────────────────────────────────────────────────────────────

const LEGEND_BANDS_HI_LO = [...SEVERITY_BANDS].slice().reverse();
const LEGEND_CX = [12, 36, 60, 84, 108, 132] as const;

function MapLegend({ mode }: { mode: MapMode }) {
  if (mode === "flow") {
    const tiers = [1, 0.72, 0.5, 0.32, 0.18, 0.07];
    return (
      <svg width={148} height={20} viewBox="0 0 148 20" fill="none" style={{ display: "block" }}>
        {tiers.map((t, i) => (
          <line
            key={i}
            x1={LEGEND_CX[i] - 9} y1={10} x2={LEGEND_CX[i] + 9} y2={10}
            stroke="var(--strata-ink)"
            strokeOpacity={0.22 + t * 0.7}
            strokeWidth={0.6 + t * 4.4}
            strokeLinecap="round"
          />
        ))}
      </svg>
    );
  }

  if (mode === "age") {
    const decades = [1930, 1950, 1970, 1985, 2000, 2015];
    return (
      <svg width={148} height={20} viewBox="0 0 148 20" fill="none" style={{ display: "block" }}>
        {decades.map((y, i) => (
          <rect key={y} x={LEGEND_CX[i] - 9} y={6} width={18} height={8} rx={1} fill={ageColor(y, THIS_YEAR)} />
        ))}
      </svg>
    );
  }

  // Risk and districts both read on the severity ramp.
  return (
    <svg width={148} height={20} viewBox="0 0 148 20" fill="none" style={{ display: "block" }}>
      {LEGEND_BANDS_HI_LO.map((band, i) => (
        <rect
          key={i} x={LEGEND_CX[i] - 9} y={6} width={18} height={8} rx={1}
          fill={continuousColor((band.min + band.max) / 2)}
        />
      ))}
    </svg>
  );
}

function legendEnds(mode: MapMode): [string, string] {
  switch (mode) {
    case "flow": return ["Trunk", "Branch"];
    case "age": return ["1930s", "2010s"];
    default: return ["High", "Low"];
  }
}

// ─── Component ───────────────────────────────────────────────────────────────

const HEALTHY_NIGHT_RATIO = 0.29;

interface PopupState {
  containerX: number; containerY: number;
  meter: Meter; risk: number;
}

export function MapPanel({
  date, onChangeDate, range, onChangeRange, mode, onChangeMode, layers, onChangeLayers,
  theme, selectedMeterId, onSelectMeter, visibleMeters, candidates = [],
  viewport = "desktop", isDocked = false,
}: Props) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState<{ x: number; y: number; px: number; py: number } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [popup, setPopup] = useState<PopupState | null>(null);
  const [directManip, setDirectManip] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [showCatchment, setShowCatchment] = useState(true);
  const [radarHour, setRadarHour] = useState<number | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const didDragRef = useRef(false);
  const clickStartRef = useRef<{ x: number; y: number } | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchInitRef = useRef<{ dist: number; zoom: number } | null>(null);
  const netGroupRef = useRef<SVGGElement>(null);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const wheelAccumRef = useRef(0);
  const wheelRafRef = useRef<number | null>(null);

  useEffect(() => { panRef.current = pan; }, [pan]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);

  function groupTransform(px: number, py: number, z: number) {
    return `translate(${(px + (W / 2) * (1 - z)).toFixed(2)} ${(py + (H / 2) * (1 - z)).toFixed(2)}) scale(${z})`;
  }

  function clampPan(p: { x: number; y: number }, z: number) {
    const xMin = z * (W / 2 - CONTENT_X1), xMax = z * (W / 2 - CONTENT_X0);
    const yMin = z * (H / 2 - CONTENT_Y1), yMax = z * (H / 2 - CONTENT_Y0);
    return { x: Math.max(xMin, Math.min(xMax, p.x)), y: Math.max(yMin, Math.min(yMax, p.y)) };
  }

  useEffect(() => {
    setPan((p) => {
      const c = clampPan(p, zoom);
      return c.x === p.x && c.y === p.y ? p : c;
    });
  }, [zoom]);

  useEffect(() => {
    if (!selectedMeterId) return;
    const m = METERS_BY_ID[selectedMeterId];
    if (!m) return;
    const p = project(m.lat, m.lng);
    const z = Math.max(zoomRef.current, 1.8);
    setZoom(z);
    setPan(clampPan({ x: z * (W / 2 - p.x), y: z * (H / 2 - p.y) }, z));
  }, [selectedMeterId]);

  useEffect(() => {
    if (!playing) return;
    let frameId: number;
    let last = performance.now();
    // Move at a speed of 1 day per 400ms, making it smooth.
    const speed = 86400000 / 400; 

    function frame(now: number) {
      const dt = now - last;
      last = now;
      onChangeDate((prev) => {
        const next = new Date(prev.getTime() + dt * speed);
        if (next.getTime() > Date.now()) {
          setPlaying(false);
          return prev;
        }
        return next;
      });
      frameId = requestAnimationFrame(frame);
    }
    frameId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(frameId);
  }, [playing, onChangeDate]);

  const risk = useMemo(() => riskByMeter(date), [date]);

  // ── Weather ────────────────────────────────────────────────────────────────
  // Rain radar and flow anomalies on one canvas is the point: cross-referencing
  // a weather tool against a metering tool is exactly the silo this replaces.
  const rain = useMemo(() => rainfallFor(date), [date]);
  const isWet = rain.inches > 0;
  const lastStorm = useMemo(() => (isWet ? null : lastStormOnOrBefore(date)), [date, isWet]);
  // Snap to the storm's peak when the day changes, so turning the layer on
  // lands on the interesting hour rather than an empty 00:00.
  useEffect(() => { setRadarHour(isWet ? rain.peakHour : null); }, [date, isWet, rain.peakHour]);
  const activeHour = radarHour ?? rain.peakHour;

  const cells = useMemo(
    () => (layers.radar && isWet ? stormCellsAt(date, activeHour) : []),
    [layers.radar, isWet, date, activeHour],
  );

  /** Wet-weather surcharge per sewer meter at the scrubbed hour, 0–1. */
  const surcharge = useMemo(() => {
    if (!layers.radar || !isWet) return null;
    const out: Record<string, number> = {};
    for (const m of visibleMeters) {
      if (m.kind !== "wastewater" && m.kind !== "lift-station") continue;
      const h = meterHours(m.id, date)[activeHour];
      if (!h || h.expected <= 0) continue;
      // 1× is normal; 4× and above is the kind of surcharge that lifts covers.
      out[m.id] = Math.max(0, Math.min(1, (h.observed / h.expected - 1) / 3));
    }
    return out;
  }, [layers.radar, isWet, visibleMeters, date, activeHour]);

  // ── Leak search area ───────────────────────────────────────────────────────
  // Selecting a meter shows the subnetwork it feeds. That is the honest answer
  // to "where is the leak": not a point, but the length of main the loss has to
  // be hiding in — which is exactly the crew's survey scope.
  const catchment = useMemo(() => {
    if (!showCatchment || !selectedMeterId) return null;
    const m = METERS_BY_ID[selectedMeterId];
    if (!m) return null;
    const pipes = meterCatchment(m);
    if (pipes.length < 2) return null;
    return {
      ids: new Set(pipes.map((p) => p.id)),
      miles: pipes.reduce((s, p) => s + p.lengthFt, 0) / 5280,
      count: pipes.length,
      flagged: (risk[m.id] ?? 0) >= 2,
      tag: m.tag,
    };
  }, [selectedMeterId, showCatchment, risk]);

  // ── Zone shading ───────────────────────────────────────────────────────────
  const zoneExcess = useMemo(() => {
    if (mode !== "district") return {} as Record<string, number>;
    const out: Record<string, number> = {};
    for (const z of PRESSURE_ZONES) out[z.id] = 0;
    for (const m of visibleMeters) {
      if (m.kind !== "district" && m.kind !== "distribution") continue;
      const excess = (meterDay(m.id, date).nightRatio - HEALTHY_NIGHT_RATIO) / 0.22;
      out[m.zoneId] = Math.max(out[m.zoneId] ?? 0, Math.max(0, Math.min(1, excess)));
    }
    return out;
  }, [mode, visibleMeters, date]);

  const visibleRect = useMemo(() => {
    const halfPad = 20 + (Math.max(W, H) * 0.3) / zoom;
    const vx0 = ((W / 2) * (zoom - 1) - pan.x) / zoom - halfPad;
    const vy0 = ((H / 2) * (zoom - 1) - pan.y) / zoom - halfPad;
    return { x0: vx0, y0: vy0, x1: vx0 + W / zoom + halfPad * 2, y1: vy0 + H / zoom + halfPad * 2 };
  }, [zoom, pan.x, pan.y]);

  function inView(x: number, y: number) {
    return x >= visibleRect.x0 && x <= visibleRect.x1 && y >= visibleRect.y0 && y <= visibleRect.y1;
  }

  // ── Pipe elements ──────────────────────────────────────────────────────────
  const pipeElements = useMemo(() => {
    const out: React.ReactNode[] = [];
    for (const p of DRAWN_PIPES) {
      if (p.kind === "potable" && !layers.potable) continue;
      if (p.kind === "wastewater" && !layers.wastewater) continue;
      if (!inView(p.cx, p.cy)) continue;
      const inCatchment = catchment?.ids.has(p.id) ?? false;
      const s = pipeStyle(p, mode, catchment !== null && !inCatchment);
      out.push(
        <line
          key={p.id}
          x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2}
          stroke={s.stroke}
          strokeOpacity={s.opacity}
          strokeWidth={s.width}
          strokeLinecap="round"
          strokeDasharray={p.kind === "wastewater" && mode !== "flow" ? "2.6 2" : undefined}
          vectorEffect="non-scaling-stroke"
          style={{ transition: "stroke 420ms ease, stroke-opacity 420ms ease" }}
        />,
      );
    }
    return out;
  }, [layers.potable, layers.wastewater, visibleRect, mode, catchment]);

  // Drawn again on top so the search area reads through the dimmed network.
  const catchmentElements = useMemo(() => {
    if (!catchment) return null;
    const accent = catchment.flagged ? "#F0A02E" : "var(--strata-ink)";
    return DRAWN_PIPES
      .filter((p) => catchment.ids.has(p.id) && inView(p.cx, p.cy))
      .map((p) => (
        <line
          key={`cat-${p.id}`}
          x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2}
          stroke={accent}
          strokeOpacity={0.9}
          strokeWidth={0.7 + p.bore * 1.8}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      ));
  }, [catchment, visibleRect]);

  const zoneCells = useMemo(() => {
    if (mode !== "district") return null;
    const half = ZONE_STEP / 2;
    return ZONE_RASTER.map((c) => {
      if (!inView(c.x, c.y)) return null;
      const v = zoneExcess[c.zoneId] ?? 0;
      return (
        <rect
          key={`z${c.i}-${c.j}`}
          x={c.x - half} y={c.y - half} width={ZONE_STEP} height={ZONE_STEP}
          fill={continuousColor(v * 10)}
          fillOpacity={0.1 + v * 0.5}
          style={{ transition: "fill 420ms ease, fill-opacity 420ms ease" }}
        />
      );
    });
  }, [mode, zoneExcess, visibleRect]);

  // ── Interaction ────────────────────────────────────────────────────────────

  useEffect(() => {
    const onUp = (e: PointerEvent) => {
      pointersRef.current.delete(e.pointerId);
      if (pointersRef.current.size < 2) pinchInitRef.current = null;
      if (pointersRef.current.size === 0) setDirectManip(false);
      setDrag(null);
    };
    window.addEventListener("pointerup", onUp);
    return () => window.removeEventListener("pointerup", onUp);
  }, []);

  useEffect(() => {
    if (!popup) return;
    const id = setTimeout(() => setPopup(null), 5000);
    return () => clearTimeout(id);
  }, [popup]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      wheelAccumRef.current += Math.max(-50, Math.min(50, e.deltaY));
      if (wheelRafRef.current != null) return;
      wheelRafRef.current = requestAnimationFrame(() => {
        const factor = Math.exp(-wheelAccumRef.current * 0.005);
        wheelAccumRef.current = 0;
        wheelRafRef.current = null;
        setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z * factor)));
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (wheelRafRef.current != null) cancelAnimationFrame(wheelRafRef.current);
    };
  }, []);

  function getSVGCoords(clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const svgPt = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    const dx = pan.x + (W / 2) * (1 - zoom);
    const dy = pan.y + (H / 2) * (1 - zoom);
    return { x: (svgPt.x - dx) / zoom, y: (svgPt.y - dy) / zoom };
  }

  function handleMapClick(clientX: number, clientY: number) {
    const { x, y } = getSVGCoords(clientX, clientY);
    let best: Meter | null = null, bestDist = Infinity;
    for (const m of visibleMeters) {
      const p = project(m.lat, m.lng);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) { bestDist = d; best = m; }
    }
    if (!best || bestDist > 26 / zoom) { onSelectMeter(null); setPopup(null); return; }

    const rect = containerRef.current?.getBoundingClientRect();
    setPopup({
      containerX: rect ? clientX - rect.left : clientX,
      containerY: rect ? clientY - rect.top : clientY,
      meter: best,
      risk: risk[best.id] ?? 0,
    });
    onSelectMeter(best.id);
  }

  function onMove(e: React.PointerEvent) {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2 && pinchInitRef.current) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinchInitRef.current.zoom * (dist / pinchInitRef.current.dist))));
      return;
    }
    if (!drag) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const scale = Math.min(rect.width / W, rect.height / H) || 1;
    const dx = (e.clientX - drag.x) / scale;
    const dy = (e.clientY - drag.y) / scale;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didDragRef.current = true;
    const next = clampPan({ x: drag.px + dx, y: drag.py + dy }, zoom);
    panRef.current = next;
    netGroupRef.current?.setAttribute("transform", groupTransform(next.x, next.y, zoom));
  }

  const isMobile = viewport === "mobile";
  const isCompact = viewport !== "desktop";
  const showZoneLabels = zoom >= 1.7 || mode === "district";
  const showFacilityLabels = zoom >= 1.3 && layers.facilities;
  const controlsOpacity = isDocked ? 0 : 1;
  const [hiLabel, loLabel] = legendEnds(mode);

  return (
    <div ref={containerRef} className="relative w-full h-full" style={{ fontFamily: "'Geist Mono', monospace" }}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        className="w-full h-full select-none"
        style={{ cursor: drag ? "grabbing" : "grab", touchAction: "none", display: "block" }}
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture?.(e.pointerId);
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          setDirectManip(true);
          if (pointersRef.current.size === 1) {
            setDrag({ x: e.clientX, y: e.clientY, px: pan.x, py: pan.y });
            didDragRef.current = false;
            clickStartRef.current = { x: e.clientX, y: e.clientY };
          } else if (pointersRef.current.size === 2) {
            setDrag(null);
            const pts = [...pointersRef.current.values()];
            pinchInitRef.current = { dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y), zoom };
          }
        }}
        onPointerMove={onMove}
        onPointerUp={(e) => {
          if (!didDragRef.current && clickStartRef.current) {
            const ds = Math.hypot(e.clientX - clickStartRef.current.x, e.clientY - clickStartRef.current.y);
            if (ds < 6) handleMapClick(e.clientX, e.clientY);
          } else if (didDragRef.current) {
            setPan(panRef.current);
          }
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchInitRef.current = null;
          if (pointersRef.current.size === 0) setDirectManip(false);
          setDrag(null);
        }}
      >
        <g
          ref={netGroupRef}
          transform={groupTransform(pan.x, pan.y, zoom)}
          style={{ transition: directManip ? "none" : "transform 170ms cubic-bezier(.22,.7,.28,1)" }}
        >
          {/* Service-area fill — a hair of tone so the city reads as a body */}
          <path d={SERVICE_AREA_PATH} fill="var(--strata-ink)" fillOpacity={0.02} />

          {/* Pressure-district shading */}
          {zoneCells && <g>{zoneCells}</g>}

          {/* Stepped boundary */}
          <g stroke="var(--strata-line-strong)" strokeWidth={0.8} fill="none" vectorEffect="non-scaling-stroke">
            {BORDER_SEGMENTS.map((s, i) =>
              inView((s[0] + s[2]) / 2, (s[1] + s[3]) / 2)
                ? <line key={`b${i}`} x1={s[0]} y1={s[1]} x2={s[2]} y2={s[3]} />
                : null,
            )}
          </g>

          {/* Rivers and creeks */}
          <g fill="none" strokeLinecap="round" strokeLinejoin="round">
            {WATERWAY_PATHS.map((w) => (
              <path
                key={w.name}
                d={w.d}
                stroke="var(--strata-ink)"
                strokeOpacity={w.kind === "river" ? 0.26 : 0.14}
                strokeWidth={w.kind === "river" ? 2.2 : 0.9}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>

          {/* The network */}
          <g>{pipeElements}</g>
          {catchmentElements && <g>{catchmentElements}</g>}

          {/* Weather radar — storm cells at the scrubbed hour */}
          {cells.length > 0 && (
            <g style={{ pointerEvents: "none" }}>
              <defs>
                <radialGradient id="stormCell">
                  <stop offset="0%" stopColor={RADAR_COLOR} stopOpacity={0.62} />
                  <stop offset="45%" stopColor={RADAR_COLOR} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={RADAR_COLOR} stopOpacity={0} />
                </radialGradient>
              </defs>
              {cells.map((c, i) => {
                const p = project(c.lat, c.lng);
                // The cell is a gaussian in degrees; longitude draws narrower
                // than latitude, so it lands on screen as an ellipse.
                const rx = c.radius * ((MX1 - MX0) / (BOUNDS.lngMax - BOUNDS.lngMin)) * 2.4;
                const ry = c.radius * ((MY1 - MY0) / (BOUNDS.latMax - BOUNDS.latMin)) * 2.4;
                // Heavier cells paint denser, the way reflectivity reads.
                const strength = Math.min(1, c.intensity / 0.5);
                return (
                  <g key={i}>
                    <ellipse
                      cx={p.x} cy={p.y} rx={rx} ry={ry}
                      fill="url(#stormCell)"
                      opacity={0.35 + strength * 0.65}
                      style={{ transition: "opacity 260ms ease" }}
                    />
                    <ellipse
                      cx={p.x} cy={p.y} rx={rx * 0.42} ry={ry * 0.42}
                      fill={RADAR_COLOR} fillOpacity={0.12 + strength * 0.2}
                    />
                  </g>
                );
              })}
            </g>
          )}

          {/* Digitized candidates awaiting review */}
          {layers.candidates && candidates.length > 0 && (
            <g>
              {candidates.map((s) => {
                const a = project(s.a[1], s.a[0]), b = project(s.b[1], s.b[0]);
                return (
                  <line
                    key={s.id}
                    x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    stroke={s.approved ? "#5BA834" : "#F0A02E"}
                    strokeOpacity={0.85}
                    strokeWidth={1.6}
                    strokeDasharray={s.approved ? undefined : "3 2"}
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </g>
          )}

          {/* Facilities */}
          {layers.facilities && (
            <g>
              {DRAWN_FACILITIES.map((f) => {
                if (!inView(f.x, f.y)) return null;
                const s = f.kind === "wtp" || f.kind === "wwtp" ? 5 : 3.4;
                return (
                  <g key={f.id} style={{ pointerEvents: "none" }}>
                    <rect
                      x={f.x - s} y={f.y - s} width={s * 2} height={s * 2}
                      fill="var(--strata-bg)" stroke="var(--strata-ink)" strokeWidth={0.9}
                      strokeOpacity={0.7} vectorEffect="non-scaling-stroke"
                      transform={f.kind === "pump" ? `rotate(45 ${f.x} ${f.y})` : undefined}
                    />
                    {(f.kind === "wtp" || f.kind === "wwtp") && (
                      <circle cx={f.x} cy={f.y} r={1.6} fill="var(--strata-ink)" fillOpacity={0.75} />
                    )}
                    {showFacilityLabels && (
                      <text
                        x={f.x + s + 4} y={f.y + 3}
                        fontSize={8} fill="var(--strata-ink-soft)"
                        style={{
                          fontFamily: FONT_LABEL, letterSpacing: "0.1em",
                          paintOrder: "stroke", stroke: "var(--strata-bg)", strokeWidth: 2.4,
                          transform: `scale(${(1 / zoom).toFixed(3)})`,
                          transformOrigin: `${f.x}px ${f.y}px`,
                        }}
                      >
                        {f.name}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Meters */}
          {layers.meters && (
            <g>
              {visibleMeters.map((m) => {
                const p = project(m.lat, m.lng);
                if (!inView(p.x, p.y)) return null;
                const score = risk[m.id] ?? 0;
                const flagged = score >= 2;
                const selected = m.id === selectedMeterId;
                const hovered = hover === m.id;
                const surge = surcharge?.[m.id];
                const r = METER_RADIUS[m.kind];
                const color = flagged ? bandColor(score) : "var(--strata-ink)";
                return (
                  <g
                    key={m.id}
                    style={{ cursor: "pointer" }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onSelectMeter(m.id)}
                    onMouseEnter={() => setHover(m.id)}
                    onMouseLeave={() => setHover(null)}
                  >
                    <circle cx={p.x} cy={p.y} r={9} fill="transparent" />
                    {/* Wet-weather surcharge: a collector swelling under the
                        storm that just crossed it, an hour or two behind. */}
                    {surge !== undefined && surge > 0.04 && (
                      <circle
                        cx={p.x} cy={p.y} r={r + 2 + surge * 9}
                        fill={RADAR_COLOR} fillOpacity={0.1 + surge * 0.22}
                        stroke={RADAR_COLOR} strokeOpacity={0.35 + surge * 0.5}
                        strokeWidth={0.9} vectorEffect="non-scaling-stroke"
                        style={{ transition: "r 260ms ease, fill-opacity 260ms ease" }}
                      />
                    )}
                    {flagged && (
                      <circle
                        cx={p.x} cy={p.y} r={r + 3.2} fill="none"
                        stroke={color} strokeOpacity={0.45} strokeWidth={0.8}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    <circle
                      cx={p.x} cy={p.y} r={r}
                      fill={flagged ? color : "var(--strata-bg)"}
                      fillOpacity={flagged ? 0.9 : 1}
                      stroke={color}
                      strokeOpacity={flagged ? 1 : 0.6}
                      strokeWidth={1.1}
                      vectorEffect="non-scaling-stroke"
                    />
                    {selected && (
                      <>
                        <circle cx={p.x} cy={p.y} r={r + 6} fill="none" stroke="var(--strata-bg)" strokeWidth={3} vectorEffect="non-scaling-stroke" />
                        <circle cx={p.x} cy={p.y} r={r + 6} fill="none" stroke={color} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
                      </>
                    )}
                    {!selected && hovered && (
                      <circle cx={p.x} cy={p.y} r={r + 4.5} fill="none" stroke="var(--strata-ink)" strokeWidth={0.9} vectorEffect="non-scaling-stroke" />
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Pressure-zone labels */}
          {showZoneLabels && (
            <g style={{ pointerEvents: "none" }}>
              {ZONE_CENTROIDS.map((z) => {
                const w = Math.max(56, z.name.length * 6.4), h = 17;
                const inv = (1 / zoom).toFixed(3);
                return (
                  <g key={z.id} transform={`translate(${z.x.toFixed(1)} ${z.y.toFixed(1)}) scale(${inv})`}>
                    <rect
                      x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2}
                      fill="var(--strata-panel)" fillOpacity={0.92}
                      stroke="var(--strata-line-strong)" strokeWidth={0.7} vectorEffect="non-scaling-stroke"
                    />
                    <text
                      x={0} y={0.5} fontSize={10} textAnchor="middle" dominantBaseline="middle"
                      fill="var(--strata-ink)" fillOpacity={0.9}
                      style={{ fontFamily: FONT_LABEL, fontWeight: 400, letterSpacing: "0.1em" }}
                    >
                      {z.name}
                    </text>
                  </g>
                );
              })}
            </g>
          )}
        </g>
      </svg>

      <div style={{ opacity: controlsOpacity, transition: "opacity 300ms ease", pointerEvents: isDocked ? "none" : undefined }}>
        <div className="absolute top-3 left-3 right-3 z-10">
          <TimeBar
            date={date}
            onChangeDate={onChangeDate}
            range={range}
            onChangeRange={onChangeRange}
            playing={playing}
            onTogglePlay={() => setPlaying((p) => !p)}
            viewport={viewport}
          />
        </div>

        {/* Layer control */}
        <div className="absolute z-10" style={{ top: 60, left: 12 }}>
          <div className="strata-chrome" style={{ padding: layersOpen ? "8px 10px" : "6px 8px" }}>
            <button
              onClick={() => setLayersOpen((v) => !v)}
              className="strata-label"
              style={{ display: "flex", alignItems: "center", gap: 6, background: "transparent", cursor: "pointer" }}
            >
              Layers
              <span style={{ fontSize: 9, color: "var(--chip-color)" }}>{layersOpen ? "▲" : "▼"}</span>
            </button>
            {layersOpen && (
              <div className="flex flex-col" style={{ gap: 4, marginTop: 8 }}>
                {([
                  ["potable", "Water mains"],
                  ["wastewater", "Sewers"],
                  ["meters", "Flow meters"],
                  ["facilities", "Plants & pumps"],
                  ["radar", isWet ? `Weather radar (${rain.inches.toFixed(2)}″)` : "Weather radar (dry)"],
                  ["candidates", `Digitized (${candidates.length})`],
                ] as const).map(([key, label]) => {
                  const disabled = (candidates.length === 0 && key === "candidates") || (key === "radar" && !isWet);
                  return (
                    <label
                      key={key}
                      className="flex items-center"
                      style={{
                        gap: 7, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.45 : 1,
                        fontFamily: FONT_LABEL, fontSize: 11, letterSpacing: "0.3px",
                        color: "var(--chip-color-strong)", whiteSpace: "nowrap",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={layers[key]}
                        disabled={disabled}
                        onChange={() => onChangeLayers({ ...layers, [key]: !layers[key] })}
                        style={{ width: 11, height: 11, accentColor: "var(--strata-ink)" }}
                      />
                      {label}
                    </label>
                  );
                })}
                {/* Dry day: offer the last storm rather than leaving the
                    weather layer inert and the timeline to be hunted through. */}
                {!isWet && lastStorm && (
                  <button
                    onClick={() => { onChangeDate(lastStorm); onChangeLayers({ ...layers, radar: true }); }}
                    style={{
                      textAlign: "left", background: "transparent", padding: "1px 0 1px 18px",
                      fontFamily: FONT_LABEL, fontSize: 10, letterSpacing: "0.3px",
                      color: RADAR_COLOR, whiteSpace: "nowrap",
                    }}
                  >
                    ↳ jump to last storm ({lastStorm.toLocaleDateString("en-US", { month: "short", day: "numeric" })})
                  </button>
                )}

                <label
                  className="flex items-center"
                  style={{
                    gap: 7, cursor: "pointer", marginTop: 4, paddingTop: 6,
                    borderTop: "0.5px solid var(--hairline)",
                    fontFamily: FONT_LABEL, fontSize: 11, letterSpacing: "0.3px",
                    color: "var(--chip-color-strong)", whiteSpace: "nowrap",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={showCatchment}
                    onChange={() => setShowCatchment((v) => !v)}
                    style={{ width: 11, height: 11, accentColor: "var(--strata-ink)" }}
                  />
                  Leak search area
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Storm hour scrubber — drag the cell across the city and watch the
            collectors underneath it swell a couple of hours behind. */}
        {layers.radar && isWet && (
          <div
            className="absolute z-10 strata-chrome"
            style={{ bottom: 84, left: "50%", transform: "translateX(-50%)", padding: "8px 12px", width: "min(420px, calc(100% - 24px))" }}
          >
            <div className="flex items-center justify-between" style={{ gap: 12, marginBottom: 6 }}>
              <span className="strata-label">Storm hour</span>
              <span
                style={{
                  fontFamily: "'Geist Mono', monospace", fontSize: 11,
                  color: "var(--chip-color-strong)", whiteSpace: "nowrap",
                }}
              >
                {String(activeHour).padStart(2, "0")}:00 · {rain.inches.toFixed(2)}″ over 24 h
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={23}
              step={1}
              value={activeHour}
              onChange={(e) => setRadarHour(Number(e.target.value))}
              aria-label="Storm hour"
              style={{ width: "100%", accentColor: RADAR_COLOR, display: "block" }}
            />
            <div className="flex items-center justify-between" style={{ marginTop: 2 }}>
              {["00", "06", "12", "18", "23"].map((t) => (
                <span key={t} className="strata-tick-text" style={{ fontSize: 10, color: "var(--chip-color)" }}>{t}</span>
              ))}
            </div>
          </div>
        )}

        {/* Search-area readout */}
        {catchment && (
          <div className="absolute z-10 strata-chrome" style={{ top: 60, right: 12, padding: "8px 11px", maxWidth: 190 }}>
            <div style={{ fontFamily: FONT_LABEL, fontSize: 10, letterSpacing: "0.6px", textTransform: "uppercase", color: "var(--chip-color)" }}>
              Search area
            </div>
            <div style={{ fontFamily: "Geist, sans-serif", fontWeight: 200, fontSize: 22, lineHeight: "28px", color: catchment.flagged ? "#F0A02E" : "var(--strata-ink)" }}>
              {catchment.miles.toFixed(1)} mi
            </div>
            <div style={{ fontFamily: FONT_LABEL, fontSize: 10, lineHeight: "14px", color: "var(--chip-color)" }}>
              {catchment.count} segments downstream of {catchment.tag}
            </div>
          </div>
        )}

        {!isCompact ? (
          <div className="absolute right-4 z-10" style={{ top: "50%", transform: "translateY(-50%)" }}>
            <ZoomScrubber zoom={zoom} onChange={setZoom} min={MIN_ZOOM} max={MAX_ZOOM} />
          </div>
        ) : (
          <div className="absolute right-3 z-10 flex flex-col gap-1" style={{ top: "50%", transform: "translateY(-50%)" }}>
            {[{ label: "+", delta: 1.4 }, { label: "−", delta: -1.4 }].map(({ label, delta }) => (
              <button
                key={label}
                onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z + delta)))}
                className="strata-chrome flex items-center justify-center"
                style={{ width: 36, height: 36, fontSize: 18, color: "var(--chip-color-strong)" }}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex items-stretch gap-1">
          <div className="strata-chrome flex flex-col gap-2 justify-center" style={{ padding: "4px 8px" }}>
            <span className="strata-label">Mode</span>
            <div className="flex items-center gap-1">
              {(["risk", "flow", "age", "district"] as MapMode[]).map((m) => (
                <button
                  key={m}
                  onClick={() => onChangeMode(m)}
                  className="strata-chip"
                  data-active={mode === m}
                  title={MODE_META[m].tip}
                >
                  {MODE_META[m].label}
                </button>
              ))}
            </div>
          </div>

          {!isMobile && (
            <div className="strata-chrome flex flex-col gap-2 justify-center" style={{ padding: 8 }}>
              <span className="strata-label">{MODE_META[mode].legend}</span>
              <div className="flex items-center gap-1.5">
                <span className="strata-tick-text" style={{ color: "var(--chip-color)" }}>{hiLabel}</span>
                <MapLegend mode={mode} />
                <span className="strata-tick-text" style={{ color: "var(--chip-color)" }}>{loLabel}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {popup && (
        <div
          className="absolute strata-chrome pointer-events-none"
          style={{
            left: Math.max(8, popup.containerX - 84),
            top: Math.max(8, popup.containerY - 104),
            width: 176, padding: "9px 12px", borderRadius: 6, zIndex: 40,
          }}
        >
          <div style={{ fontFamily: FONT_LABEL, fontSize: 10, letterSpacing: "0.3px", color: "var(--chip-color)", marginBottom: 2 }}>
            {popup.meter.tag}
          </div>
          <div style={{ fontFamily: "Geist, sans-serif", fontWeight: 100, fontSize: 30, lineHeight: "34px", color: bandColor(popup.risk) }}>
            {popup.risk.toFixed(1)}
          </div>
          <div style={{ fontFamily: FONT_LABEL, fontSize: 10, color: "var(--chip-color)" }}>
            Leak risk · {popup.meter.name}
          </div>
        </div>
      )}
    </div>
  );
}
