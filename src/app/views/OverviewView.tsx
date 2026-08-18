// Map + analytics split. Layout mirrors the original dashboard: a resizable
// data panel on the left, the map floating in a dotted card on the right, and
// a stacked hero-map layout on narrow screens.

import { useEffect, useMemo, useRef, useState } from "react";
import { LeftPanel } from "../components/strata/LeftPanel";
import { DEFAULT_LAYERS, type MapLayers, type Viewport } from "../components/strata/mapTypes";
import { LeafletMapPanel } from "../components/strata/LeafletMapPanel";
import type { Range } from "../components/strata/TimeBar";
import type { MapMode } from "../lib/severity";
import { METERS } from "../lib/network";
import { can, filterAlerts, filterMeters, roleDef } from "../lib/rbac";
import { useApp } from "../state/AppState";
import {
  HAIRLINE, Notice, PageHeader, SectionTitle, SolidButton, StatRow, StatTile,
} from "../components/strata/Primitives";
import { ResizablePanelGroup, ResizablePanel as UIResizablePanel, ResizableHandle } from "../components/ui/resizable";
import { ImperativePanelHandle, Panel as ResizablePanel } from "react-resizable-panels";
import { PanelLeftOpen, PanelLeftClose } from "lucide-react";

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
  const { scope, alerts, asOf, setAsOf, selectedMeterId, selectMeter, setView, jobs, site } = useApp();

  const [range, setRange] = useState<Range>("month");
  const [mode, setMode] = useState<MapMode>("risk");
  const [layers, setLayers] = useState<MapLayers>(DEFAULT_LAYERS);
  const [panelScrollY, setPanelScrollY] = useState(0);
  const [isCollapsed, setIsCollapsed] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const resizablePanelRef = useRef<ImperativePanelHandle>(null);

  const visibleMeters = useMemo(() => filterMeters(scope, METERS), [scope]);
  const visibleAlerts = useMemo(() => filterAlerts(scope, alerts), [scope, alerts]);
  // Show candidates from whichever job is still awaiting review.
  const candidates = useMemo(() => {
    const job = jobs.find((j) => j.stage === "review");
    return job?.segments ?? [];
  }, [jobs]);

  const isStacked = viewport !== "desktop";
  const isDocked = isStacked && panelScrollY > 60;
  const cardBgImage = theme === "dark" ? `${DOTS_DARK}, ${TINT_DARK}` : `${DOTS_LIGHT}, ${TINT_LIGHT}`;

  // A site mid-onboarding has no network imported and no telemetry connected.
  // Saying so beats rendering an empty map and eight blank panels, which reads
  // as a broken product rather than an incomplete rollout.
  //
  // This sits below every hook on purpose: switching between a connected site
  // and an onboarding one must not change how many hooks this component runs.
  if (site && site.telemetry === "onboarding") {
    return <SiteOnboarding />;
  }

  const map = (
    <LeafletMapPanel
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
    <ResizablePanelGroup direction="horizontal" className="flex flex-1 min-h-0">
      <ResizablePanel
        ref={resizablePanelRef}
        defaultSize={32}
        minSize={20}
        maxSize={60}
        collapsible={true}
        collapsedSize={0}
        onCollapse={() => setIsCollapsed(true)}
        onExpand={() => setIsCollapsed(false)}
        className="min-h-0 strata-scroll"
        style={{ flexShrink: 0, background: "var(--strata-panel)", overflowY: "auto", overflowX: "hidden" }}
      >
        {panel}
      </ResizablePanel>

      <ResizableHandle withHandle className="w-1.5" />

      <UIResizablePanel
        defaultSize={68}
        style={{
          position: "relative",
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
        <button
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const panel = resizablePanelRef.current;
            if (panel) {
              if (panel.isCollapsed()) {
                panel.expand();
                setIsCollapsed(false);
              } else {
                panel.collapse();
                setIsCollapsed(true);
              }
            }
          }}
          className="flex items-center justify-center"
          style={{
            position: "absolute",
            bottom: 24,
            left: 12,
            zIndex: 1000,
            background: "var(--strata-bg)",
            border: HAIRLINE,
            borderRadius: 6,
            width: 32,
            height: 32,
            color: "var(--strata-ink)",
            cursor: "pointer",
            boxShadow: "0 2px 8px rgba(0,0,0,0.12)"
          }}
          aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {isCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </UIResizablePanel>
    </ResizablePanelGroup>
  );
}

/**
 * A site that exists in the tenancy model but has no network imported yet.
 *
 * This is what most of a real multi-site rollout looks like at any given
 * moment, and it is worth showing honestly: the account, the membership and the
 * permissions are all live here, there is simply nothing to draw until the GIS
 * import and the telemetry connection land.
 */
function SiteOnboarding() {
  const { site, role, setView } = useApp();
  if (!site) return null;

  return (
    <div
      className="flex flex-col"
      style={{ flex: 1, minWidth: 0, overflowY: "auto", background: "var(--strata-panel)" }}
    >
      <PageHeader
        title={site.utilityName}
        subtitle={`${site.name}, ${site.state} — onboarding. Your access is live; the network is not imported yet.`}
      />
      <div style={{ padding: "0 28px 56px", maxWidth: 760 }} className="flex flex-col">
        <div style={{ marginBottom: 26 }}>
          <StatRow>
            <StatTile label="Your role here" value={roleDef(role).name} />
            <StatTile label="Service connections" value={site.connections.toLocaleString()} sub="from the utility's billing system" />
            <StatTile label="Network" value="Not imported" sub="no pipes, meters or zones yet" />
            <StatTile label="Telemetry" value="Not connected" sub="no SCADA or AMI feed" />
          </StatRow>
        </div>

        <Notice>
          Nothing from another site is visible here, and nothing from here is visible there.
          Sites are separate data boundaries even when one account reaches several of them.
        </Notice>

        <div style={{ marginTop: 20 }} className="flex flex-col">
          <SectionTitle small>What happens next</SectionTitle>
          <ol style={{ margin: "14px 0 0", paddingLeft: 20, display: "flex", flexDirection: "column", gap: 10 }}>
            {[
              "Import the asset layer — mains, valves, meters and pressure zones — from the utility's GIS.",
              "Connect the SCADA historian and the AMI meter network so telemetry starts arriving.",
              "Let the detectors build a baseline; minimum-night-flow analysis needs history before it can say anything.",
              "Confirm the compliance obligations register against this utility's own filing schedule.",
            ].map((step) => (
              <li key={step} style={{ fontSize: 14, lineHeight: "21px", color: "var(--strata-ink)" }}>{step}</li>
            ))}
          </ol>
        </div>

        {can(role, "ingest:upload") && (
          <div style={{ marginTop: 26 }}>
            <SolidButton onClick={() => setView("ingest")}>Go to Ingest</SolidButton>
          </div>
        )}
      </div>
    </div>
  );
}
