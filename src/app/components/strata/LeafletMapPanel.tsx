// Austin service-area map, drawn over a real basemap.
//
// The dashboard this grew out of interpolated a halftone field across the map,
// which suits pollen: an atmospheric quantity genuinely exists everywhere and
// diffuses, so interpolating between sensors means something. A distribution
// system holds no water outside its own mains, so the same encoding here would
// claim leak risk in a park with no pipe under it, and would bury the asset the
// product is about. Every mode paints onto pipe segments or onto real district
// boundaries instead.
//
// One Leaflet rule runs through the whole file: **every path style goes through
// `pathOptions`**. react-leaflet applies the individual `color` / `weight` /
// `fillColor` props once at mount and never diffs them, so anything styled that
// way keeps its first colour for ever and an encoding switch silently no-ops.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CircleMarker, MapContainer, Marker, Pane, Polyline, Popup, Rectangle,
  SVGOverlay, TileLayer, useMap, useMapEvents,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Pencil } from "lucide-react";
import { useApp } from "../../state/AppState";
import { BOUNDS, FACILITIES, PRESSURE_ZONES, inServiceArea, zoneFor } from "../../lib/austin";
import {
  JUNCTIONS, MAX_PIPE_FLOW_GPM, METERS_BY_ID, PIPES, PIPE_FLOW_GPM,
  meterCatchment, type Meter, type Pipe,
} from "../../lib/network";
import { PIPE_RISK } from "../../lib/assetRisk";
import { riskByMeter } from "../../lib/anomaly";
import { lastStormOnOrBefore, meterDay, meterHours, rainfallFor, stormCellsAt } from "../../lib/flow";
import { ageColor, bandColor, continuousColor, SEVERITY_BANDS, type MapMode } from "../../lib/severity";
import { MODE_META, type MapLayers, type Viewport } from "./mapTypes";
import { TimeBar, type Range } from "./TimeBar";
import { FONT_LABEL } from "./Primitives";
import type { DigitizedSegment } from "../../lib/ingest";

/** Weather overlay reads cool and translucent so it never fights the risk ramp. */
const RADAR_COLOR = "#4A93C9";

/** Pressure shading runs from the minimum service target to the top of the envelope. */
const PRESSURE_FLOOR_PSI = 50;
const PRESSURE_BAND_PSI = 50;

const HEALTHY_NIGHT_RATIO = 0.29;
const THIS_YEAR = new Date().getFullYear();

const CENTER: [number, number] = [
  (BOUNDS.latMin + BOUNDS.latMax) / 2,
  (BOUNDS.lngMin + BOUNDS.lngMax) / 2,
];

const MIN_ZOOM = 10;
const MAX_ZOOM = 18;
/** Above this, zone name plates and facility labels are worth the ink. */
const LABEL_ZOOM = 13;

interface Props {
  date: Date;
  onChangeDate: React.Dispatch<React.SetStateAction<Date>>;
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

// ─── Pipe geometry, with everything the renderer needs baked in ──────────────

interface DrawnPipe {
  id: string;
  coords: [[number, number], [number, number]];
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
  const a = JUNCTIONS[p.a], b = JUNCTIONS[p.b];
  const flowRaw = (PIPE_FLOW_GPM[p.id] ?? 0) / MAX_PIPE_FLOW_GPM;
  return {
    id: p.id,
    coords: [[a.lat, a.lng], [b.lat, b.lng]],
    kind: p.kind,
    bore: Math.min(1, Math.max(0, (p.diameterIn - 6) / 42)),
    risk: PIPE_RISK[p.id].score,
    // Flow spans several orders of magnitude; a power curve keeps the branches
    // visible instead of collapsing everything but the trunks to a hairline.
    flow: Math.pow(flowRaw, 0.36),
    installYear: p.installYear,
  };
});

/** Stroke, weight and opacity for one pipe under the active mode. */
function pipeStyle(p: DrawnPipe, mode: MapMode, dimmed: boolean): L.PathOptions {
  let color = "var(--strata-ink)";
  let weight: number;
  let opacity: number;

  switch (mode) {
    case "risk": {
      const t = p.risk / 10;
      color = continuousColor(p.risk);
      weight = 1 + p.bore * 2.6 + t * 0.9;
      opacity = 0.34 + t * 0.62;
      break;
    }
    case "flow":
      weight = 0.6 + p.flow * 5.2;
      opacity = 0.24 + p.flow * 0.6;
      break;
    case "age":
      color = ageColor(p.installYear, THIS_YEAR);
      weight = 1 + p.bore * 2.6;
      opacity = 0.55 + p.bore * 0.3;
      break;
    case "pressure":
    case "district":
      // The zone shading leads; the network recedes to context.
      weight = 0.8 + p.bore * 2;
      opacity = 0.22 + p.bore * 0.24;
      break;
  }

  if (dimmed) opacity *= 0.3;
  return {
    color,
    weight,
    opacity,
    fill: false,
    lineCap: "round",
    // Flow already carries its meaning in the weight; dashing it too would read
    // as a second variable that isn't there.
    dashArray: p.kind === "wastewater" && mode !== "flow" ? "5 4" : undefined,
  };
}

// ─── Pressure-zone lattice ───────────────────────────────────────────────────

const ZONE_CELL_DEG = 0.006;

interface ZoneRun {
  key: string;
  zoneId: string;
  bounds: [[number, number], [number, number]];
}

/**
 * Zone coverage as merged lattice runs.
 *
 * Zones are assigned by nearest centroid, so their true edges are a Voronoi
 * diagram clipped to the service area. Sampling on a lattice and merging each
 * row into runs draws the same picture in a few hundred rectangles instead of
 * a few thousand, and the stepped edge is the treatment the rest of the
 * dashboard already uses.
 */
const ZONE_RUNS: ZoneRun[] = (() => {
  const runs: ZoneRun[] = [];
  const rows = Math.ceil((BOUNDS.latMax - BOUNDS.latMin) / ZONE_CELL_DEG);
  const cols = Math.ceil((BOUNDS.lngMax - BOUNDS.lngMin) / ZONE_CELL_DEG);

  for (let j = 0; j < rows; j++) {
    const lat0 = BOUNDS.latMin + j * ZONE_CELL_DEG;
    const latC = lat0 + ZONE_CELL_DEG / 2;
    let runZone = "";
    let runStart = 0;

    const flush = (endCol: number) => {
      if (!runZone) return;
      runs.push({
        key: `${j}-${runStart}`,
        zoneId: runZone,
        bounds: [
          [lat0, BOUNDS.lngMin + runStart * ZONE_CELL_DEG],
          [lat0 + ZONE_CELL_DEG, BOUNDS.lngMin + endCol * ZONE_CELL_DEG],
        ],
      });
      runZone = "";
    };

    for (let i = 0; i < cols; i++) {
      const lngC = BOUNDS.lngMin + (i + 0.5) * ZONE_CELL_DEG;
      const zoneId = inServiceArea(lngC, latC) ? zoneFor(latC, lngC).id : "";
      if (zoneId !== runZone) {
        flush(i);
        if (zoneId) { runZone = zoneId; runStart = i; }
      }
    }
    flush(cols);
  }
  return runs;
})();

// ─── Radar overlay projection ────────────────────────────────────────────────

const LNG_SPAN = BOUNDS.lngMax - BOUNDS.lngMin;
const LAT_SPAN = BOUNDS.latMax - BOUNDS.latMin;
/** Cells enter from the west and leave east, so the canvas overhangs the city. */
const RADAR_PAD = 0.4;
const RADAR_LNG0 = BOUNDS.lngMin - LNG_SPAN * RADAR_PAD;
const RADAR_LAT0 = BOUNDS.latMin - LAT_SPAN * RADAR_PAD;
const RADAR_LNG_SPAN = LNG_SPAN * (1 + RADAR_PAD * 2);
const RADAR_LAT_SPAN = LAT_SPAN * (1 + RADAR_PAD * 2);
const RADAR_BOUNDS: [[number, number], [number, number]] = [
  [RADAR_LAT0, RADAR_LNG0],
  [RADAR_LAT0 + RADAR_LAT_SPAN, RADAR_LNG0 + RADAR_LNG_SPAN],
];
const RADAR_VIEW = 1000;

// `preserveAspectRatio="none"` stretches this viewBox onto the projected
// rectangle, so a linear lat/lng mapping lands where Leaflet puts it. Mercator
// bends latitude, but across the 0.4° this map spans the error is well under a
// pixel — invisible on a storm blob.
const RADAR_ATTRS = { viewBox: `0 0 ${RADAR_VIEW} ${RADAR_VIEW}`, preserveAspectRatio: "none" };

const radarX = (lng: number) => ((lng - RADAR_LNG0) / RADAR_LNG_SPAN) * RADAR_VIEW;
const radarY = (lat: number) => (1 - (lat - RADAR_LAT0) / RADAR_LAT_SPAN) * RADAR_VIEW;

// ─── Facilities ──────────────────────────────────────────────────────────────

/** Plants read as squares and pumps as diamonds, so neither is mistaken for a meter. */
const FACILITY_ICONS: Record<string, L.DivIcon> = Object.fromEntries(
  (["wtp", "wwtp", "pump", "reservoir"] as const).map((kind) => {
    const s = kind === "wtp" || kind === "wwtp" ? 11 : 8;
    const dot = kind === "wtp" || kind === "wwtp"
      ? `<span style="width:3px;height:3px;border-radius:50%;background:var(--strata-ink);opacity:.75"></span>`
      : "";
    return [kind, L.divIcon({
      className: "",
      iconSize: [s, s],
      iconAnchor: [s / 2, s / 2],
      html:
        `<div style="width:${s}px;height:${s}px;background:var(--strata-bg);` +
        `border:1px solid var(--strata-ink);opacity:.85;box-sizing:border-box;` +
        `display:flex;align-items:center;justify-content:center;` +
        `transform:rotate(${kind === "pump" ? 45 : 0}deg)">${dot}</div>`,
    })];
  }),
);

function zoneLabelIcon(name: string): L.DivIcon {
  const w = Math.max(58, name.length * 6.6);
  return L.divIcon({
    className: "",
    iconSize: [w, 18],
    iconAnchor: [w / 2, 9],
    html:
      `<div style="width:${w}px;height:18px;border-radius:9px;display:flex;` +
      `align-items:center;justify-content:center;background:var(--strata-panel);` +
      `opacity:.92;border:0.5px solid var(--strata-line-strong);font-family:${FONT_LABEL};` +
      `font-size:10px;letter-spacing:0.1em;color:var(--strata-ink);white-space:nowrap">${name}</div>`,
  });
}

const ZONE_LABEL_ICONS: Record<string, L.DivIcon> = Object.fromEntries(
  PRESSURE_ZONES.map((z) => [z.id, zoneLabelIcon(z.name)]),
);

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

  // Risk, districts and pressure all read on the severity ramp.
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
    case "pressure": return [`${PRESSURE_FLOOR_PSI + PRESSURE_BAND_PSI} psi`, `${PRESSURE_FLOOR_PSI} psi`];
    default: return ["High", "Low"];
  }
}

// ─── Map-context helpers ─────────────────────────────────────────────────────

function DrawingEvents({
  drawingEnabled,
  activeNodeId,
  onMapClick,
  onMouseMove,
}: {
  drawingEnabled: boolean;
  activeNodeId: string | null;
  onMapClick: (latlng: [number, number]) => void;
  onMouseMove: (latlng: [number, number]) => void;
}) {
  useMapEvents({
    click(e) {
      if (drawingEnabled) onMapClick([e.latlng.lat, e.latlng.lng]);
    },
    mousemove(e) {
      if (activeNodeId) onMouseMove([e.latlng.lat, e.latlng.lng]);
    },
  });
  return null;
}

function MapResizer() {
  const map = useMap();
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  return null;
}

/** Lifts Leaflet's zoom out so label density can follow it. */
function ZoomWatch({ onZoom }: { onZoom: (z: number) => void }) {
  const map = useMapEvents({ zoomend: () => onZoom(map.getZoom()) });
  return null;
}

/**
 * Centre on a meter picked somewhere else in the app.
 *
 * Selecting from the alerts queue or the register has to bring the map with
 * it — otherwise the leak search area it just drew is off screen.
 */
function FocusMeter({ meterId }: { meterId: string | null }) {
  const map = useMap();
  useEffect(() => {
    if (!meterId) return;
    const m = METERS_BY_ID[meterId];
    if (!m) return;
    map.setView([m.lat, m.lng], Math.max(map.getZoom(), 14));
  }, [meterId, map]);
  return null;
}

/** Zoom buttons in the dashboard's own chrome rather than Leaflet's. */
function ZoomButtons() {
  const map = useMap();
  return (
    <div className="absolute z-[1000] flex flex-col gap-1" style={{ right: 12, top: "50%", transform: "translateY(-50%)" }}>
      {[{ label: "+", go: () => map.zoomIn() }, { label: "−", go: () => map.zoomOut() }].map(({ label, go }) => (
        <button
          key={label}
          onClick={go}
          className="strata-chrome flex items-center justify-center"
          style={{ width: 32, height: 32, fontSize: 17, color: "var(--chip-color-strong)" }}
          aria-label={label === "+" ? "Zoom in" : "Zoom out"}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// ─── Component ───────────────────────────────────────────────────────────────

export function LeafletMapPanel(props: Props) {
  const {
    date, onChangeDate, range, onChangeRange, mode, onChangeMode, layers, onChangeLayers,
    theme, selectedMeterId, onSelectMeter, visibleMeters, candidates = [],
    viewport = "desktop", isDocked = false,
  } = props;

  const {
    drawnPipes, addDrawnPipe, updateDrawnPipe, removeDrawnPipe,
    drawnNodes, addDrawnNode, updateDrawnNode, removeDrawnNode, undoDraw, redoDraw,
  } = useApp();

  const [drawingEnabled, setDrawingEnabled] = useState(false);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [mousePos, setMousePos] = useState<[number, number] | null>(null);
  const [zoom, setZoom] = useState(13);
  const [playing, setPlaying] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [showCatchment, setShowCatchment] = useState(true);
  const [radarHour, setRadarHour] = useState<number | null>(null);

  useEffect(() => {
    if (!drawingEnabled) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setActiveNodeId(null);
        setMousePos(null);
        setDrawingEnabled(false);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === "z" && !e.shiftKey) {
          e.preventDefault();
          undoDraw();
        } else if (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) {
          e.preventDefault();
          redoDraw();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [drawingEnabled, undoDraw, redoDraw]);

  // Timeline playback — one day per 400ms, stopping at today.
  useEffect(() => {
    if (!playing) return;
    let frameId: number;
    let last = performance.now();
    const speed = 86400000 / 400;

    function frame(now: number) {
      const dt = now - last;
      last = now;
      onChangeDate((prev: Date) => {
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

  const activeNode = useMemo(() => drawnNodes.find((n) => n.id === activeNodeId), [activeNodeId, drawnNodes]);

  const handleMapClick = (latlng: [number, number]) => {
    const newNodeId = `node-${Date.now()}`;
    addDrawnNode({ id: newNodeId, latlng, kind: "junction" });

    if (activeNodeId) {
      // Connect to the new node, then keep rubberbanding from the new node
      const a = drawnNodes.find((n) => n.id === activeNodeId)!;
      addDrawnPipe({ id: `pipe-${Date.now()}`, a: a.latlng, b: latlng, kind: "potable" });
      setActiveNodeId(newNodeId);
    }
  };

  const handleNodeClick = (nodeId: string) => {
    if (activeNodeId) {
      if (activeNodeId === nodeId) {
        setActiveNodeId(null);
        setMousePos(null);
      } else {
        const a = drawnNodes.find((n) => n.id === activeNodeId)!;
        const b = drawnNodes.find((n) => n.id === nodeId)!;
        addDrawnPipe({ id: `pipe-${Date.now()}`, a: a.latlng, b: b.latlng, kind: "potable" });
        setActiveNodeId(null);
        setMousePos(null);
      }
    }
  };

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
    const out: Record<string, number> = {};
    if (mode !== "district" && mode !== "pressure") return out;
    for (const z of PRESSURE_ZONES) out[z.id] = 0;

    if (mode === "pressure") {
      // Connection-weighted night pressure per zone, scaled across the band
      // between the minimum service target and the top of the operating
      // envelope. Hot means headroom, and headroom is leakage: every defect in
      // that zone is losing more than it would at a lower pressure.
      const weighted: Record<string, { psi: number; conn: number }> = {};
      for (const m of visibleMeters) {
        if (m.kind !== "district" && m.kind !== "distribution") continue;
        const psi = meterDay(m.id, date).nightPsi;
        if (psi <= 0) continue;
        const acc = weighted[m.zoneId] ?? { psi: 0, conn: 0 };
        acc.psi += psi * m.connections;
        acc.conn += m.connections;
        weighted[m.zoneId] = acc;
      }
      for (const [zoneId, acc] of Object.entries(weighted)) {
        if (!acc.conn) continue;
        out[zoneId] = Math.max(0, Math.min(1, (acc.psi / acc.conn - PRESSURE_FLOOR_PSI) / PRESSURE_BAND_PSI));
      }
      return out;
    }

    for (const m of visibleMeters) {
      if (m.kind !== "district" && m.kind !== "distribution") continue;
      const excess = (meterDay(m.id, date).nightRatio - HEALTHY_NIGHT_RATIO) / 0.22;
      out[m.zoneId] = Math.max(out[m.zoneId] ?? 0, Math.max(0, Math.min(1, excess)));
    }
    return out;
  }, [mode, visibleMeters, date]);

  const showZones = mode === "district" || mode === "pressure";
  const showZoneLabels = showZones || zoom >= LABEL_ZOOM;
  const isMobile = viewport === "mobile";
  const [hiLabel, loLabel] = legendEnds(mode);

  const handleZoom = useCallback((z: number) => setZoom(z), []);

  return (
    <div style={{ width: "100%", height: "100%", position: "relative", zIndex: 0 }}>
      <div style={{ opacity: isDocked ? 0 : 1, transition: "opacity 300ms ease", pointerEvents: isDocked ? "none" : undefined }}>
        {/* Timeline — the only way to move the whole dashboard off today. */}
        <div className="absolute z-[1000]" style={{ top: 12, left: 12, right: 58 }}>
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

        <div className="absolute z-[1000]" style={{ top: 12, right: 12 }}>
          <button
            onClick={() => {
              const next = !drawingEnabled;
              setDrawingEnabled(next);
              if (!next) { setActiveNodeId(null); setMousePos(null); }
            }}
            className="strata-chrome pointer-events-auto shadow-md flex items-center justify-center"
            style={{
              width: 36, height: 36, borderRadius: 6,
              background: drawingEnabled ? "#5BA834" : "var(--strata-bg)",
              color: drawingEnabled ? "white" : "var(--strata-ink)",
            }}
            title={drawingEnabled ? "Drawing Enabled (Click Map)" : "Enable Drawing Tools"}
          >
            <Pencil size={18} />
          </button>
        </div>

        {/* Layer control */}
        <div className="absolute z-[1000]" style={{ top: 68, left: 12 }}>
          <div className="strata-chrome shadow-md" style={{ padding: layersOpen ? "8px 10px" : "6px 8px" }}>
            <button
              onClick={() => setLayersOpen((v) => !v)}
              className="strata-label"
              style={{ display: "flex", alignItems: "center", gap: 6, background: "transparent", cursor: "pointer" }}
              aria-expanded={layersOpen}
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
                      color: RADAR_COLOR, whiteSpace: "nowrap", cursor: "pointer",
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
            className="absolute z-[1000] strata-chrome shadow-md"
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
          <div className="absolute z-[1000] strata-chrome shadow-md" style={{ top: 68, right: 12, padding: "8px 11px", maxWidth: 190 }}>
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

        {/* Mode switch and the legend for whichever encoding is active */}
        <div className="absolute z-[1000] flex items-stretch gap-1" style={{ bottom: 16, left: "50%", transform: "translateX(-50%)" }}>
          <div className="strata-chrome shadow-md flex flex-col gap-2 justify-center" style={{ padding: "4px 8px" }}>
            <span className="strata-label">Mode</span>
            <div className="flex items-center gap-1" role="group" aria-label="Map encoding">
              {(["risk", "flow", "age", "district", "pressure"] as MapMode[]).map((m) => (
                <button
                  key={m}
                  onClick={() => onChangeMode(m)}
                  className="strata-chip"
                  data-active={mode === m}
                  aria-pressed={mode === m}
                  title={MODE_META[m].tip}
                >
                  {MODE_META[m].label}
                </button>
              ))}
            </div>
          </div>

          {!isMobile && (
            <div className="strata-chrome shadow-md flex flex-col gap-2 justify-center" style={{ padding: 8 }}>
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

      <MapContainer
        center={CENTER}
        zoom={13}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        style={{ width: "100%", height: "100%" }}
        zoomControl={false}
      >
        <MapResizer />
        <ZoomWatch onZoom={handleZoom} />
        <FocusMeter meterId={selectedMeterId} />
        {!isDocked && <ZoomButtons />}

        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url={theme === "dark"
            ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
            : "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"}
        />

        <DrawingEvents
          drawingEnabled={drawingEnabled}
          activeNodeId={activeNodeId}
          onMapClick={handleMapClick}
          onMouseMove={setMousePos}
        />

        {/* Pressure-district shading, under the network it explains */}
        <Pane name="zones" style={{ zIndex: 350 }}>
          {showZones && ZONE_RUNS.map((run) => {
            const v = zoneExcess[run.zoneId] ?? 0;
            const fill = continuousColor(v * 10);
            return (
              <Rectangle
                key={run.key}
                bounds={run.bounds}
                interactive={false}
                // A matching hairline stroke closes the antialiasing seams
                // between neighbouring cells, which otherwise grid the shading.
                pathOptions={{
                  color: fill, weight: 1, opacity: 0.1 + v * 0.5,
                  fillColor: fill, fillOpacity: 0.1 + v * 0.5,
                }}
              />
            );
          })}
        </Pane>

        {/* The network */}
        {DRAWN_PIPES.map((p) => {
          if (p.kind === "potable" && !layers.potable) return null;
          if (p.kind === "wastewater" && !layers.wastewater) return null;
          const inCatchment = catchment?.ids.has(p.id) ?? false;
          return (
            <Polyline
              key={p.id}
              positions={p.coords}
              interactive={false}
              pathOptions={pipeStyle(p, mode, catchment !== null && !inCatchment)}
            />
          );
        })}

        {/* Search area drawn again on top, so it reads through the dimmed network */}
        {catchment && DRAWN_PIPES.filter((p) => catchment.ids.has(p.id)).map((p) => (
          <Polyline
            key={`cat-${p.id}`}
            positions={p.coords}
            interactive={false}
            pathOptions={{
              color: catchment.flagged ? "#F0A02E" : "var(--strata-ink)",
              weight: 1.6 + p.bore * 2.6,
              opacity: 0.9,
              fill: false,
              lineCap: "round",
            }}
          />
        ))}

        {/* Digitized candidates awaiting review */}
        {layers.candidates && candidates.map((s) => (
          <Polyline
            key={s.id}
            positions={[[s.a[1], s.a[0]], [s.b[1], s.b[0]]]}
            interactive={false}
            pathOptions={{
              color: s.approved ? "#5BA834" : "#F0A02E",
              weight: 3,
              opacity: 0.85,
              fill: false,
              lineCap: "round",
              dashArray: s.approved ? undefined : "5 4",
            }}
          />
        ))}

        {/* User Drawn Pipes */}
        {drawnPipes.map((p) => (
          <Polyline
            key={p.id}
            positions={[p.a, p.b]}
            pathOptions={{
              color: p.kind === "wastewater" ? "#F0A02E" : "#3E90F0",
              weight: 6,
              opacity: 0.9,
              fill: false,
              dashArray: p.kind === "wastewater" ? "4 4" : undefined,
            }}
          >
            <Popup>
              <div className="flex flex-col gap-2 p-1" style={{ fontFamily: "Geist, sans-serif" }}>
                <strong>Drawn Pipe</strong>
                <select
                  value={p.kind}
                  onChange={(e) => updateDrawnPipe(p.id, { kind: e.target.value as any })}
                  className="p-1 border rounded"
                >
                  <option value="potable">Water Main</option>
                  <option value="wastewater">Sewer Line</option>
                </select>
                <button
                  className="px-2 py-1 mt-1 text-xs text-white rounded bg-red-500 hover:bg-red-600"
                  onClick={() => removeDrawnPipe(p.id)}
                >
                  Delete Pipe
                </button>
              </div>
            </Popup>
          </Polyline>
        ))}

        {/* Rubber-band preview line */}
        {activeNode && mousePos && (
          <Polyline
            positions={[activeNode.latlng, mousePos]}
            interactive={false}
            pathOptions={{ color: "#5BA834", weight: 4, opacity: 0.8, fill: false, dashArray: "4 4" }}
          />
        )}

        {/* Weather radar — storm cells at the scrubbed hour */}
        <Pane name="radar" style={{ zIndex: 450 }}>
          {cells.length > 0 && (
            <SVGOverlay bounds={RADAR_BOUNDS} attributes={RADAR_ATTRS} interactive={false}>
              <defs>
                <radialGradient id="stormCell">
                  <stop offset="0%" stopColor={RADAR_COLOR} stopOpacity={0.62} />
                  <stop offset="45%" stopColor={RADAR_COLOR} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={RADAR_COLOR} stopOpacity={0} />
                </radialGradient>
              </defs>
              {cells.map((c, i) => {
                // The cell is a gaussian in degrees; the overlay is stretched
                // onto the projected rectangle, so radii scale with each span.
                const rx = (c.radius / RADAR_LNG_SPAN) * RADAR_VIEW * 2.4;
                const ry = (c.radius / RADAR_LAT_SPAN) * RADAR_VIEW * 2.4;
                // Heavier cells paint denser, the way reflectivity reads.
                const strength = Math.min(1, c.intensity / 0.5);
                return (
                  <g key={i}>
                    <ellipse
                      cx={radarX(c.lng)} cy={radarY(c.lat)} rx={rx} ry={ry}
                      fill="url(#stormCell)"
                      opacity={0.35 + strength * 0.65}
                    />
                    <ellipse
                      cx={radarX(c.lng)} cy={radarY(c.lat)} rx={rx * 0.42} ry={ry * 0.42}
                      fill={RADAR_COLOR} fillOpacity={0.12 + strength * 0.2}
                    />
                  </g>
                );
              })}
            </SVGOverlay>
          )}

          {/* Wet-weather surcharge: a collector swelling under the storm that
              just crossed it, an hour or two behind. */}
          {layers.meters && surcharge && visibleMeters.map((m) => {
            const surge = surcharge[m.id];
            if (surge === undefined || surge <= 0.04) return null;
            return (
              <CircleMarker
                key={`surge-${m.id}`}
                center={[m.lat, m.lng]}
                radius={7 + surge * 11}
                interactive={false}
                pathOptions={{
                  color: RADAR_COLOR, weight: 1, opacity: 0.35 + surge * 0.5,
                  fillColor: RADAR_COLOR, fillOpacity: 0.1 + surge * 0.22,
                }}
              />
            );
          })}
        </Pane>

        <Pane name="assets" style={{ zIndex: 500 }}>
          {/* Treatment plants, pumps and reservoirs */}
          {layers.facilities && FACILITIES.map((f) => (
            <Marker
              key={f.id}
              position={[f.lat, f.lng]}
              icon={FACILITY_ICONS[f.kind]}
              interactive={false}
              keyboard={false}
            />
          ))}

          {/* System Meters */}
          {layers.meters && visibleMeters.map((m) => {
            const r = risk[m.id] ?? 0;
            const day = meterDay(m.id, date);
            // Pressure is scaled across the band between the minimum service
            // target and the top of the operating envelope, so hot means
            // headroom — and headroom is leakage.
            const pressureScore = day.nightPsi > 0
              ? Math.max(0, Math.min(10, ((day.nightPsi - PRESSURE_FLOOR_PSI) / PRESSURE_BAND_PSI) * 10))
              : 0;
            const showPressure = mode === "pressure";
            const hasPressure = day.nightPsi > 0;
            const fill = showPressure
              ? (hasPressure ? bandColor(pressureScore) : "#8A8A8A")
              : bandColor(r);
            const selected = m.id === selectedMeterId;
            return (
              <CircleMarker
                key={`sys-${m.id}`}
                center={[m.lat, m.lng]}
                radius={selected ? 7 : 5}
                // Style has to go through pathOptions: react-leaflet applies the
                // individual colour props once at mount and does not diff them,
                // so switching encoding would leave every marker its old colour.
                pathOptions={{
                  color: selected ? "var(--strata-ink)" : "#ffffff",
                  weight: selected ? 2.4 : 1,
                  fillColor: fill,
                  fillOpacity: showPressure && !hasPressure ? 0.35 : 1,
                }}
                eventHandlers={{
                  click: () => onSelectMeter(m.id),
                }}
              >
                <Popup>
                  <div className="flex flex-col gap-1" style={{ fontFamily: FONT_LABEL }}>
                    <strong>{m.name}</strong>
                    <span style={{ color: bandColor(r) }}>Risk Score: {r.toFixed(1)} / 10</span>
                    {hasPressure ? (
                      <span style={{ color: bandColor(pressureScore) }}>
                        Night pressure: {day.nightPsi.toFixed(0)} psi
                      </span>
                    ) : (
                      <span style={{ color: "var(--chip-color)" }}>No pressure on the sewer side</span>
                    )}
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}

          {/* User Drawn Nodes */}
          {layers.meters && drawnNodes.map((n) => {
            const isMeter = n.kind === "meter";
            return (
              <CircleMarker
                key={n.id}
                center={n.latlng}
                radius={isMeter ? 6 : 4}
                pathOptions={{
                  color: isMeter ? "#ffffff" : "#5BA834",
                  weight: 2,
                  fillColor: isMeter ? "#D04242" : "#5BA834",
                  fillOpacity: 1,
                }}
                eventHandlers={{
                  click: () => {
                    if (activeNodeId) handleNodeClick(n.id);
                  },
                }}
              >
                {!activeNodeId && (
                  <Popup>
                    <div className="flex flex-col gap-2 p-1" style={{ fontFamily: "Geist, sans-serif", width: 140 }}>
                      <strong>{isMeter ? "Flowmeter" : "Junction"}</strong>
                      {isMeter && (
                        <input
                          type="text"
                          placeholder={n.id.slice(0, 8).toUpperCase()}
                          value={n.name ?? ""}
                          onChange={(e) => updateDrawnNode(n.id, { name: e.target.value })}
                          className="p-1 text-xs border rounded"
                          style={{ fontFamily: "Geist, sans-serif" }}
                        />
                      )}
                      <button
                        className="px-2 py-1 text-xs text-white rounded bg-blue-500 hover:bg-blue-600"
                        onClick={() => updateDrawnNode(n.id, { kind: isMeter ? "junction" : "meter" })}
                      >
                        Convert to {isMeter ? "Junction" : "Flowmeter"}
                      </button>
                      <button
                        className="px-2 py-1 text-xs text-white rounded bg-green-500 hover:bg-green-600"
                        onClick={() => { setActiveNodeId(n.id); setMousePos(n.latlng); }}
                      >
                        Connect Pipe from here
                      </button>
                      <button
                        className="px-2 py-1 text-xs text-white rounded bg-red-500 hover:bg-red-600"
                        onClick={() => removeDrawnNode(n.id)}
                      >
                        Delete {isMeter ? "Meter" : "Node"}
                      </button>
                    </div>
                  </Popup>
                )}
              </CircleMarker>
            );
          })}
        </Pane>

        {/* Pressure-zone name plates */}
        <Pane name="zone-labels" style={{ zIndex: 560 }}>
          {showZoneLabels && PRESSURE_ZONES.map((z) => (
            <Marker
              key={z.id}
              position={[z.lat, z.lng]}
              icon={ZONE_LABEL_ICONS[z.id]}
              interactive={false}
              keyboard={false}
            />
          ))}
        </Pane>
      </MapContainer>
    </div>
  );
}
