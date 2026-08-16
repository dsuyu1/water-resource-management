// Map + analytics split. Layout mirrors the original dashboard: a resizable
// data panel on the left, the map floating in a dotted card on the right, and
// a stacked hero-map layout on narrow screens.

import { useEffect, useMemo, useRef, useState } from "react";
import { LeftPanel } from "../components/strata/LeftPanel";
import { DEFAULT_LAYERS, MapPanel, type MapLayers, type Viewport } from "../components/strata/MapPanel";
import type { Range } from "../components/strata/TimeBar";
import type { MapMode } from "../lib/severity";
import { METERS } from "../lib/network";
import { filterAlerts, filterMeters } from "../lib/rbac";
import { useApp } from "../state/AppState";

const MIN_PANEL_WIDTH = 400;
const MAX_PANEL_WIDTH = 720;

// Map card background stack: dot grid on top, 5 % tint, solid page bg underneath.
const TINT_LIGHT = "linear-gradient(rgba(0,0,0,0.05), rgba(0,0,0,0.05))";
const TINT_DARK = "linear-gradient(rgba(255,255,255,0.05), rgba(255,255,255,0.05))";
const DOTS_LIGHT = "radial-gradient(circle, rgba(0,0,0,0.10) 0.7px, transparent 0.7px)";
const DOTS_DARK = "radial-gradient(circle, rgba(255,255,255,0.14) 0.7px, transparent 0.7px)";
const DOT_SIZE = "10px 10px, auto";

interface Props {
  viewport: Viewport;
  theme: "light" | "dark";
  /** Measured header height — the stacked hero map is pinned below it. */
  headerH: number;
}

export function OverviewView({ viewport, theme, headerH }: Props) {
  const { role, alerts, asOf, setAsOf, selectedMeterId, selectMeter, setView, jobs } = useApp();

  const [range, setRange] = useState<Range>("month");
  const [mode, setMode] = useState<MapMode>("risk");
  const [layers, setLayers] = useState<MapLayers>(DEFAULT_LAYERS);
  const [leftWidth, setLeftWidth] = useState(() =>
    typeof window === "undefined"
      ? 480
      : Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(window.innerWidth * 0.32))),
  );
  const [panelScrollY, setPanelScrollY] = useState(0);

  const resizing = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const visibleMeters = useMemo(() => filterMeters(role, METERS), [role]);
  const visibleAlerts = useMemo(() => filterAlerts(role, alerts), [role, alerts]);
  // Show candidates from whichever job is still awaiting review.
  const candidates = useMemo(() => {
    const job = jobs.find((j) => j.stage === "review");
    return job?.segments ?? [];
  }, [jobs]);

  const isStacked = viewport !== "desktop";
  const isDocked = isStacked && panelScrollY > 60;
  const cardBgImage = theme === "dark" ? `${DOTS_DARK}, ${TINT_DARK}` : `${DOTS_LIGHT}, ${TINT_LIGHT}`;

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizing.current) return;
      setLeftWidth(Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, e.clientX)));
    };
    const onUp = () => { resizing.current = false; document.body.style.cursor = ""; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  const panelWidth = viewport === "tablet" ? Math.min(leftWidth, 360) : leftWidth;

  const map = (
    <MapPanel
      date={asOf}
      onChangeDate={setAsOf}
      range={range}
      onChangeRange={setRange}
      mode={mode}
      onChangeMode={setMode}
      layers={layers}
      onChangeLayers={setLayers}
      theme={theme}
      selectedMeterId={selectedMeterId}
      onSelectMeter={selectMeter}
      visibleMeters={visibleMeters}
      candidates={candidates}
      viewport={viewport}
      isDocked={isDocked}
    />
  );

  const panel = (
    <LeftPanel
      asOf={asOf}
      meters={visibleMeters}
      alerts={visibleAlerts}
      onSelectMeter={selectMeter}
      onOpenAlerts={() => setView("alerts")}
    />
  );

  // ── Stacked (mobile / tablet) ──────────────────────────────────────────────
  if (isStacked) {
    const HERO_GAP = 16;
    const heroH = `calc(72vh - ${headerH + HERO_GAP * 2}px)`;
    const MINI_W = "calc(50vw - 12px)";
    const MINI_H = "calc((50vw - 12px) * 2 / 3)";

    const stackedMapStyle: React.CSSProperties = {
      position: "fixed",
      zIndex: 50,
      overflow: "hidden",
      backgroundColor: "var(--strata-bg)",
      backgroundImage: cardBgImage,
      backgroundSize: DOT_SIZE,
      cursor: isDocked ? "pointer" : undefined,
      borderRadius: 8,
      transition: ["top", "left", "width", "height"].map((p) => `${p} 380ms cubic-bezier(.22,.7,.28,1)`).join(", "),
      ...(isDocked
        ? { top: headerH + HERO_GAP, left: "calc(50vw)", width: MINI_W, height: MINI_H }
        : { top: headerH + HERO_GAP, left: HERO_GAP, width: `calc(100vw - ${HERO_GAP * 2}px)`, height: heroH }),
    };

    return (
      <div className="flex flex-col flex-1 min-h-0">
        <div
          style={{
            height: isDocked ? 0 : `calc(${heroH} + ${HERO_GAP * 2}px)`,
            flexShrink: 0,
            transition: "height 380ms cubic-bezier(.22,.7,.28,1)",
          }}
        />
        <div style={stackedMapStyle} onClick={isDocked ? () => panelRef.current?.scrollTo({ top: 0, behavior: "smooth" }) : undefined}>
          {map}
        </div>
        <div
          ref={panelRef}
          className="strata-scroll"
          style={{ flex: 1, overflowY: "auto", overflowX: "hidden", background: "var(--strata-panel)" }}
          onScroll={(e) => setPanelScrollY(e.currentTarget.scrollTop)}
        >
          {panel}
        </div>
      </div>
    );
  }

  // ── Desktop ────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-1 min-h-0">
      <aside
        className="min-h-0 strata-scroll"
        style={{ width: panelWidth, flexShrink: 0, background: "var(--strata-panel)", overflowY: "auto", overflowX: "hidden" }}
      >
        {panel}
      </aside>

      <div
        className="strata-divider"
        onMouseDown={() => { resizing.current = true; document.body.style.cursor = "col-resize"; }}
      />

      <div
        style={{
          flex: 1,
          minWidth: 0,
          margin: "12px 12px 12px 6px",
          borderRadius: 8,
          overflow: "hidden",
          backgroundColor: "var(--strata-bg)",
          backgroundImage: cardBgImage,
          backgroundSize: DOT_SIZE,
        }}
      >
        {map}
      </div>
    </div>
  );
}
