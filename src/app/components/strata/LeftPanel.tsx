// Overview analytics panel. Section order and chrome follow the original
// dashboard: a headline number, a three-gauge breakdown, then a stack of
// keyline-separated charts.

import { useMemo, useState } from "react";
import { PRESSURE_ZONES } from "../../lib/austin";
import { METERS, PIPES, meanPipeAge, networkMiles, type Meter } from "../../lib/network";
import { addDays, meterDay, meterHours, rainfallFor, systemDay, systemHistory, type SystemDay } from "../../lib/flow";
import { DETECTORS, runDetectors, type Finding } from "../../lib/anomaly";
import { isOpen, summarise, type Alert } from "../../lib/alerts";
import { filterAlerts } from "../../lib/rbac";
import { bandColor, continuousColor, severityByKey, severityFor, SEVERITY_LEVELS } from "../../lib/severity";
import { gallons, gpd, gpm, miles, pct, shortDate } from "../../lib/format";
import { useApp, PANEL_SECTIONS, type PanelSectionKey } from "../../state/AppState";
import {
  BigNumber, CompassGauge, DataTable, FONT_DISPLAY, FONT_LABEL, FONT_MONO, HAIRLINE, InfoButton,
  Label, Modal, Mono, PieChart, PieLegend, Section, SectionTitle, SegmentedToggle, SeverityBadge,
  Sparkline, StatRow, StatTile, TextButton, WeightBar, smoothPath, useAnimatedNumber,
} from "./Primitives";

interface Props {
  asOf: Date;
  meters: Meter[];
  alerts: Alert[];
  onSelectMeter: (id: string) => void;
  onOpenAlerts: () => void;
}

export function LeftPanel({ asOf, meters, alerts, onSelectMeter, onOpenAlerts }: Props) {
  const { enabledSections } = useApp();
  const on = (k: PanelSectionKey) => enabledSections.includes(k);

  const meterIds = useMemo(() => new Set(meters.map((m) => m.id)), [meters]);
  const findings = useMemo(
    () => runDetectors(asOf).filter((f) => meterIds.has(f.meterId)),
    [asOf, meterIds],
  );
  const today = useMemo(() => systemDay(asOf), [asOf]);
  const history = useMemo(() => systemHistory(asOf, 30), [asOf]);
  const openAlerts = useMemo(() => alerts.filter(isOpen), [alerts]);

  return (
    <div style={{ background: "var(--strata-bg)", color: "var(--strata-ink)", containerType: "inline-size" }}>
      <div style={{ margin: "0 16px" }}>
        <PanelHeader asOf={asOf} findings={findings} openCount={openAlerts.length} />

        {on("status") && <SystemStatus findings={findings} today={today} history={history} />}
        {on("year") && <YearAtAGlance asOf={asOf} />}
        {on("detectors") && <DetectorBreakdown findings={findings} />}
        {on("composition") && <AlertComposition alerts={alerts} onOpenAlerts={onOpenAlerts} />}
        {on("balance") && <WaterBalance history={history} today={today} />}
        {on("rainfall") && <RainfallInflow asOf={asOf} history={history} />}
        {on("hourly") && <NightFlowProfile asOf={asOf} findings={findings} onSelectMeter={onSelectMeter} />}
        {on("zones") && <ZoneMatrix asOf={asOf} meters={meters} />}
        {on("assets") && <AssetInventory meters={meters} />}

        <Footer />
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Header — location, date, headline risk
// ─────────────────────────────────────────────────────────────────────────────

function PanelHeader({ asOf, findings, openCount }: { asOf: Date; findings: Finding[]; openCount: number }) {
  const [customising, setCustomising] = useState(false);
  const target = findings.length ? Math.max(...findings.map((f) => f.score)) : 0;
  // One tween drives both the number and its badge, so they never disagree
  // mid-animation while the timeline is being scrubbed.
  const worst = useAnimatedNumber(target);

  return (
    <div
      className="px-6 flex flex-col gap-[32px]"
      style={{ paddingTop: 32, borderBottom: HAIRLINE, paddingBottom: 44 }}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-[9px]">
          <span style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 18, lineHeight: "27px", letterSpacing: "0.02px" }}>
            Austin
          </span>
          <div style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 12, lineHeight: "18px", letterSpacing: "1.6px", textTransform: "uppercase", color: "var(--chip-color)", paddingTop: 2 }}>
            TX, USA · {shortDate(asOf)}
          </div>
        </div>
        <TextButton onClick={() => setCustomising(true)}>Customise</TextButton>
      </div>

      <div className="flex items-start gap-[18px] flex-wrap">
        <BigNumber value={worst} colored animate={false} />
        <div style={{ paddingTop: 8 }} className="flex flex-col gap-2">
          <SeverityBadge severity={severityFor(worst).key} />
          <Label style={{ fontSize: 11 }}>
            {openCount} open · {findings.length} flagged
          </Label>
        </div>
      </div>
      <Label style={{ fontSize: 11, lineHeight: "16px", marginTop: -18 }}>
        Highest active leak-risk score across the network
      </Label>

      {customising && <CustomiseModal onClose={() => setCustomising(false)} />}
    </div>
  );
}

function CustomiseModal({ onClose }: { onClose: () => void }) {
  const { enabledSections, toggleSection } = useApp();
  return (
    <Modal
      title="Customise workspace"
      subtitle="Choose which panels appear on your overview. Saved to this browser."
      onClose={onClose}
      width="min(520px, 92vw)"
    >
      <div className="flex flex-col" style={{ gap: 2 }}>
        {PANEL_SECTIONS.map((s) => {
          const active = enabledSections.includes(s.key);
          return (
            <label
              key={s.key}
              className="flex items-center justify-between"
              style={{ gap: 12, padding: "11px 4px", borderBottom: HAIRLINE, cursor: "pointer" }}
            >
              <span style={{ fontFamily: FONT_LABEL, fontSize: 13, color: "var(--strata-ink)" }}>{s.label}</span>
              <input
                type="checkbox"
                checked={active}
                onChange={() => toggleSection(s.key)}
                style={{ width: 14, height: 14, accentColor: "var(--strata-ink)" }}
              />
            </label>
          );
        })}
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// System status tiles
// ─────────────────────────────────────────────────────────────────────────────

function SystemStatus({ findings, today, history }: { findings: Finding[]; today: SystemDay; history: SystemDay[] }) {
  const leakGpd = findings.filter((f) => f.detector === "LEAK-NET").reduce((s, f) => s + f.impactGpd, 0);
  const inflowGpd = findings.filter((f) => f.detector === "INFLOW-RDII").reduce((s, f) => s + f.impactGpd, 0);
  const nrwSeries = history.map((h) => h.nonRevenuePct);

  return (
    <Section
      title="System Status"
      tip="Live totals for the whole service area on the selected day. Non-revenue water is treated water that never reaches a billed meter."
    >
      <StatRow>
        <StatTile label="Produced" value={`${today.producedMgd} MGD`} sub="into supply" />
        <StatTile label="Billed" value={`${today.billedMgd} MGD`} sub="metered consumption" />
        <StatTile
          label="Non-revenue"
          value={pct(today.nonRevenuePct)}
          sub={`30-day avg ${pct(nrwSeries.reduce((a, b) => a + b, 0) / nrwSeries.length)}`}
          score={Math.min(10, today.nonRevenuePct / 2.5)}
          tip="Industry benchmark for a well-run US utility is 8–12 %. Above 15 % usually means unfound leakage."
        />
        <StatTile label="Wastewater" value={`${today.wastewaterMgd} MGD`} sub={`${today.rainIn > 0 ? `${today.rainIn.toFixed(2)} in rain` : "dry weather"}`} />
        <StatTile label="Detected leakage" value={gpd(leakGpd)} sub={`${findings.filter((f) => f.detector === "LEAK-NET").length} open findings`} score={Math.min(10, leakGpd / 300_000)} />
        <StatTile label="Stormwater inflow" value={gpd(inflowGpd)} sub={`${findings.filter((f) => f.detector === "INFLOW-RDII").length} basins affected`} score={Math.min(10, inflowGpd / 300_000)} />
      </StatRow>

      <div style={{ marginTop: 28 }}>
        <div className="flex items-center justify-between" style={{ marginBottom: 6 }}>
          <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Non-revenue water, 30 days</Label>
          <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>
            {Math.min(...nrwSeries).toFixed(1)}–{Math.max(...nrwSeries).toFixed(1)}%
          </Mono>
        </div>
        <Sparkline values={nrwSeries} height={38} color={bandColor(Math.min(10, today.nonRevenuePct / 2.5))} />
      </div>
    </Section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Detector breakdown — three gauges
// ─────────────────────────────────────────────────────────────────────────────

function DetectorBreakdown({ findings }: { findings: Finding[] }) {
  const cols = (["LEAK-NET", "INFLOW-RDII", "SENSOR-QA"] as const).map((id) => {
    const own = findings.filter((f) => f.detector === id);
    return {
      id,
      label: DETECTORS[id].name,
      version: DETECTORS[id].version,
      blurb: DETECTORS[id].blurb,
      value: own.length ? Math.max(...own.map((f) => f.score)) : 0,
      count: own.length,
    };
  });

  return (
    <Section
      title="Detector Scores"
      tip="Each model reports the highest-scoring finding it currently holds, on a 0–10 scale. Scores blend statistical confidence with estimated volume."
      padded={false}
    >
      <div className="flex px-6 pb-[24px]">
        {cols.map((c, i) => (
          <div key={c.id} className="flex" style={{ flex: 1, minWidth: 0 }}>
            {i > 0 && <div style={{ width: 1, alignSelf: "stretch", background: "var(--hairline)", flexShrink: 0, margin: "0 16px" }} />}
            <DetectorColumn {...c} />
          </div>
        ))}
      </div>
    </Section>
  );
}

function DetectorColumn({ label, version, blurb, value, count }: {
  label: string; version: string; blurb: string; value: number; count: number;
}) {
  const shown = useAnimatedNumber(value);
  return (
    <div className="flex-1 flex flex-col items-center gap-[14px] py-[10px]" style={{ minWidth: 0 }}>
      <div className="self-stretch flex flex-col items-start gap-[6px]">
        <div className="flex items-center gap-[6px]">
          <span style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 12, lineHeight: "18px", letterSpacing: "0.6px", whiteSpace: "nowrap" }}>
            {label}
          </span>
          <InfoButton tip={`${blurb} Model ${version}.`} />
        </div>
        <SeverityBadge
          severity={severityFor(shown).key}
          label={count === 0 ? "Clear" : `${count} open`}
        />
      </div>
      <CompassGauge value={shown} />
      <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 300, fontSize: 30, lineHeight: "32px", color: bandColor(shown), transition: "color 300ms ease" }}>
        {shown.toFixed(1)}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Alert composition — pie
// ─────────────────────────────────────────────────────────────────────────────

type PieView = "severity" | "type" | "status";

function AlertComposition({ alerts, onOpenAlerts }: { alerts: Alert[]; onOpenAlerts: () => void }) {
  const [view, setView] = useState<PieView>("severity");
  const counts = summarise(alerts);
  const open = alerts.filter(isOpen);

  const slices = (() => {
    if (view === "severity") {
      return SEVERITY_LEVELS
        .map((s) => ({ label: s.label, value: counts.bySeverity[s.key], color: s.color }))
        .filter((s) => s.value > 0)
        .reverse();
    }
    if (view === "type") {
      const byType: Record<string, number> = {};
      for (const a of open) {
        const key = a.source === "customer" ? "Customer report"
          : a.detector === "LEAK-NET" ? "Leak"
          : a.detector === "INFLOW-RDII" ? "Excess inflow"
          : "Sensor";
        byType[key] = (byType[key] ?? 0) + 1;
      }
      const palette: Record<string, string> = {
        Leak: "#D6342A", "Excess inflow": "#E8662A", Sensor: "#E0C53C", "Customer report": "#94C13D",
      };
      return Object.entries(byType).map(([label, value]) => ({ label, value, color: palette[label] }));
    }
    const palette = ["#D6342A", "#F0A02E", "#E0C53C", "#94C13D", "#5BA834", "#8a8a8a"];
    return (["new", "triaged", "assigned", "in-progress", "resolved", "dismissed"] as const)
      .map((k, i) => ({ label: k === "in-progress" ? "In progress" : k[0].toUpperCase() + k.slice(1), value: counts.byStatus[k], color: palette[i] }))
      .filter((s) => s.value > 0);
  })();

  return (
    <Section
      title="Alert Composition"
      tip="Breakdown of the alert queue. Severity and type count open tickets only; status counts everything including closed work."
      right={
        <SegmentedToggle
          options={[{ key: "severity", label: "Severity" }, { key: "type", label: "Type" }, { key: "status", label: "Status" }]}
          value={view}
          onChange={(v) => setView(v as PieView)}
        />
      }
    >
      <div className="flex items-center flex-wrap" style={{ gap: 28, justifyContent: "center" }}>
        <div style={{ flex: "0 1 240px", minWidth: 180 }}>
          <PieChart slices={slices} fluid centreLabel={view === "status" ? "tickets" : "open"} />
        </div>
        <div style={{ flex: "1 1 180px", minWidth: 168 }}>
          <PieLegend slices={slices} />
          <div style={{ marginTop: 16, paddingTop: 12, borderTop: HAIRLINE }} className="flex items-center justify-between">
            <Label style={{ fontSize: 11 }}>
              {counts.overdue > 0 ? `${counts.overdue} past SLA` : "All within SLA"}
            </Label>
            <TextButton onClick={onOpenAlerts}>Open queue →</TextButton>
          </div>
        </div>
      </div>
    </Section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Water balance
// ─────────────────────────────────────────────────────────────────────────────

function WaterBalance({ history, today }: { history: SystemDay[]; today: SystemDay }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Section
      title="Water Balance"
      tip="Treated water produced against metered consumption. The gap is non-revenue water: real losses, apparent losses and unbilled authorised use."
      right={<TextButton onClick={() => setExpanded(true)}>Expand</TextButton>}
    >
      <BalanceChart history={history} height={190} />
      <div className="flex items-center justify-between" style={{ marginTop: 12, flexWrap: "wrap", gap: 12 }}>
        <div className="flex items-center" style={{ gap: 16 }}>
          <LegendSwatch label="Produced" kind="line" />
          <LegendSwatch label="Billed" kind="area" />
          <LegendSwatch label="Loss" kind="hatch" />
        </div>
        <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>
          {gpd((today.producedMgd - today.billedMgd) * 1e6)} unaccounted today
        </Mono>
      </div>

      {expanded && (
        <Modal title="Water Balance" subtitle="Produced vs billed, 30 days" onClose={() => setExpanded(false)}>
          <BalanceChart history={history} height={320} detailed />
          <div style={{ marginTop: 20 }}>
            <DataTable
              rowKey={(r: SystemDay) => r.date.toISOString()}
              rows={[...history].reverse().slice(0, 12)}
              columns={[
                { key: "d", header: "Date", render: (r) => shortDate(r.date), sort: (r) => r.date.getTime() },
                { key: "p", header: "Produced", align: "right", render: (r) => <Mono>{r.producedMgd}</Mono>, sort: (r) => r.producedMgd },
                { key: "b", header: "Billed", align: "right", render: (r) => <Mono>{r.billedMgd}</Mono>, sort: (r) => r.billedMgd },
                { key: "n", header: "NRW", align: "right", render: (r) => <Mono style={{ color: bandColor(r.nonRevenuePct / 2.5) }}>{pct(r.nonRevenuePct)}</Mono>, sort: (r) => r.nonRevenuePct },
                { key: "r", header: "Rain", align: "right", render: (r) => <Mono>{r.rainIn > 0 ? r.rainIn.toFixed(2) : "—"}</Mono>, sort: (r) => r.rainIn },
              ]}
            />
          </div>
        </Modal>
      )}
    </Section>
  );
}

function BalanceChart({ history, height, detailed }: { history: SystemDay[]; height: number; detailed?: boolean }) {
  const W = 280, pad = 10;
  const [hover, setHover] = useState<{ frac: number; idx: number } | null>(null);
  const max = Math.max(...history.map((h) => h.producedMgd)) * 1.08;
  const min = Math.min(...history.map((h) => h.billedMgd)) * 0.9;
  const X = (i: number) => (i / Math.max(1, history.length - 1)) * W;
  const Y = (v: number) => pad + (1 - (v - min) / (max - min)) * (height - pad * 2);

  const producedPts = history.map((h, i) => ({ x: X(i), y: Y(h.producedMgd) }));
  const billedPts = history.map((h, i) => ({ x: X(i), y: Y(h.billedMgd) }));
  const producedLine = smoothPath(producedPts);
  const billedLine = smoothPath(billedPts);
  const lossBand = `${producedLine} L${X(history.length - 1)},${Y(history[history.length - 1].billedMgd)} ${[...billedPts].reverse().map((p) => `L${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")} Z`;

  function onMove(e: React.MouseEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    setHover({ frac, idx: Math.round(frac * (history.length - 1)) });
  }

  const h = hover ? history[hover.idx] : null;

  return (
    <div className="relative" style={{ height }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ display: "block" }}>
        <defs>
          <pattern id="lossHatch" patternUnits="userSpaceOnUse" width={4} height={4} patternTransform="rotate(45)">
            <line x1={0} y1={0} x2={0} y2={4} stroke="#E8662A" strokeWidth={1} strokeOpacity={0.5} />
          </pattern>
        </defs>
        {detailed && [0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={0} x2={W} y1={pad + g * (height - pad * 2)} y2={pad + g * (height - pad * 2)}
            stroke="var(--hairline)" strokeOpacity={0.4} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
        ))}
        <path d={lossBand} fill="url(#lossHatch)" />
        <path d={`${billedLine} L${X(history.length - 1)},${height} L0,${height} Z`} fill="var(--strata-ink)" fillOpacity={0.07} />
        <path d={billedLine} fill="none" stroke="var(--strata-ink)" strokeOpacity={0.4} strokeWidth={1.1} vectorEffect="non-scaling-stroke" />
        <path d={producedLine} fill="none" stroke="var(--strata-ink)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
        {hover && (
          <line x1={X(hover.idx)} y1={pad - 2} x2={X(hover.idx)} y2={height - pad}
            stroke="var(--strata-ink)" strokeOpacity={0.45} strokeWidth={0.8} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {h && (
        <div
          style={{
            position: "absolute", top: 0, left: `${(X(hover!.idx) / W) * 100}%`,
            transform: `translateX(${hover!.frac > 0.6 ? "calc(-100% - 8px)" : "8px"})`,
            background: "var(--strata-panel)", border: HAIRLINE, borderRadius: 6,
            boxShadow: "0 6px 20px rgba(0,0,0,0.14)", padding: "7px 9px", pointerEvents: "none",
            fontFamily: FONT_LABEL, whiteSpace: "nowrap", zIndex: 5,
          }}
        >
          <div style={{ fontSize: 11, letterSpacing: "0.3px", color: "var(--chip-color)", marginBottom: 3 }}>{shortDate(h.date)}</div>
          {[
            { l: "Produced", v: `${h.producedMgd} MGD` },
            { l: "Billed", v: `${h.billedMgd} MGD` },
            { l: "NRW", v: pct(h.nonRevenuePct) },
          ].map((row) => (
            <div key={row.l} className="flex items-center justify-between" style={{ gap: 12, fontSize: 11, color: "var(--strata-ink)" }}>
              <span style={{ color: "var(--chip-color)" }}>{row.l}</span>
              <span style={{ fontFamily: FONT_MONO }}>{row.v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LegendSwatch({ label, kind }: { label: string; kind: "line" | "area" | "hatch" }) {
  return (
    <div className="flex items-center gap-1.5">
      <span
        style={{
          width: 12, height: kind === "line" ? 2 : 10, borderRadius: kind === "line" ? 1 : 2,
          background: kind === "hatch" ? "#E8662A" : "var(--strata-ink)",
          opacity: kind === "area" ? 0.25 : kind === "hatch" ? 0.5 : 1,
        }}
      />
      <Label style={{ fontSize: 12 }}>{label}</Label>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Rainfall vs inflow
// ─────────────────────────────────────────────────────────────────────────────

function RainfallInflow({ asOf, history }: { asOf: Date; history: SystemDay[] }) {
  const [days, setDays] = useState<"30" | "60" | "90">("60");
  const n = Number(days);
  const series = useMemo(() => {
    if (n === 30) return history;
    return Array.from({ length: n }, (_, i) => systemDay(addDays(asOf, -(n - 1 - i))));
  }, [asOf, n, history]);

  const totalRain = series.reduce((s, d) => s + d.rainIn, 0);
  const wetDays = series.filter((d) => d.rainIn > 0).length;
  const maxRain = Math.max(0.4, ...series.map((d) => d.rainIn));
  const maxFlow = Math.max(...series.map((d) => d.wastewaterMgd));
  const minFlow = Math.min(...series.map((d) => d.wastewaterMgd));

  const H = 180, pad = 8;
  const W = 280;
  const X = (i: number) => (i / Math.max(1, series.length - 1)) * W;
  const flowY = (v: number) => pad + (1 - (v - minFlow * 0.96) / (maxFlow * 1.04 - minFlow * 0.96)) * (H - pad * 2);
  const flowLine = smoothPath(series.map((d, i) => ({ x: X(i), y: flowY(d.wastewaterMgd) })));
  const barW = Math.max(1.2, (W / series.length) * 0.55);

  return (
    <Section
      title="Rainfall & Inflow"
      tip="Daily rainfall against total wastewater flow. Where the flow line tracks the rain bars, stormwater is getting into the sanitary system."
      right={
        <SegmentedToggle
          options={[{ key: "30", label: "30D" }, { key: "60", label: "60D" }, { key: "90", label: "90D" }]}
          value={days}
          onChange={(v) => setDays(v as "30" | "60" | "90")}
        />
      }
    >
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
        {series.map((d, i) =>
          d.rainIn > 0 ? (
            <rect
              key={i}
              x={X(i) - barW / 2}
              y={H - pad - (d.rainIn / maxRain) * (H - pad * 2) * 0.45}
              width={barW}
              height={(d.rainIn / maxRain) * (H - pad * 2) * 0.45}
              fill="var(--strata-ink)"
              fillOpacity={0.22}
            />
          ) : null,
        )}
        <path d={flowLine} fill="none" stroke="#E8662A" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="flex items-center justify-between" style={{ marginTop: 10, flexWrap: "wrap", gap: 10 }}>
        <div className="flex items-center" style={{ gap: 16 }}>
          <LegendSwatch label="Rainfall" kind="area" />
          <div className="flex items-center gap-1.5">
            <span style={{ width: 12, height: 2, borderRadius: 1, background: "#E8662A" }} />
            <Label style={{ fontSize: 12 }}>Wastewater flow</Label>
          </div>
        </div>
        <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>
          {totalRain.toFixed(1)} in over {wetDays} wet days
        </Mono>
      </div>
    </Section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Night-flow profile — the leak-detection chart
// ─────────────────────────────────────────────────────────────────────────────

function NightFlowProfile({ asOf, findings, onSelectMeter }: {
  asOf: Date; findings: Finding[]; onSelectMeter: (id: string) => void;
}) {
  const { selectedMeterId } = useApp();
  const leakFindings = findings.filter((f) => f.detector === "LEAK-NET");
  const focusId = selectedMeterId ?? leakFindings[0]?.meterId ?? findings[0]?.meterId ?? METERS[0].id;
  const meter = METERS.find((m) => m.id === focusId) ?? METERS[0];
  const hours = useMemo(() => meterHours(meter.id, asOf), [meter.id, asOf]);
  const day = useMemo(() => meterDay(meter.id, asOf), [meter.id, asOf]);
  const finding = findings.find((f) => f.meterId === meter.id);
  const [hover, setHover] = useState<number | null>(null);

  const H = 200, pad = 14, W = 280;
  const max = Math.max(...hours.map((h) => Math.max(h.observed, h.expected))) * 1.1 || 1;
  const X = (i: number) => pad + (i / 23) * (W - pad * 2);
  const Y = (v: number) => pad + (1 - v / max) * (H - pad * 2);
  const obs = smoothPath(hours.map((h, i) => ({ x: X(i), y: Y(h.observed) })));
  const exp = smoothPath(hours.map((h, i) => ({ x: X(i), y: Y(h.expected) })));
  const gap = `${obs} L${X(23)},${Y(hours[23].expected)} ${[...hours].reverse().map((h, i) => `L${X(23 - i).toFixed(2)},${Y(h.expected).toFixed(2)}`).join(" ")} Z`;

  return (
    <Section
      title="Night-Flow Profile"
      tip="Hourly measured flow against the demand model's expectation. A leak runs all night, so the 02:00–04:00 floor lifts while the daytime peaks barely move."
      right={
        <SegmentedToggle
          options={leakFindings.slice(0, 3).map((f) => ({ key: f.meterId, label: METERS.find((m) => m.id === f.meterId)!.tag }))}
          value={meter.id}
          onChange={onSelectMeter}
        />
      }
    >
      <div
        className="relative"
        style={{ height: H }}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
          setHover(Math.round(frac * 23));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
          {/* Night window */}
          <rect x={X(2)} y={pad} width={X(4) - X(2)} height={H - pad * 2} fill="var(--strata-ink)" fillOpacity={0.05} />
          <path d={gap} fill={finding ? bandColor(finding.score) : "var(--strata-ink)"} fillOpacity={0.16} />
          <path d={exp} fill="none" stroke="var(--strata-ink)" strokeOpacity={0.42} strokeWidth={1} strokeDasharray="3 2.5" vectorEffect="non-scaling-stroke" />
          <path d={obs} fill="none" stroke={finding ? bandColor(finding.score) : "var(--strata-ink)"} strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
          {hover !== null && (
            <line x1={X(hover)} y1={pad - 4} x2={X(hover)} y2={H - pad}
              stroke="var(--strata-ink)" strokeOpacity={0.45} strokeWidth={0.8} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {hover !== null && (
          <div
            style={{
              position: "absolute", top: 0, left: `${(X(hover) / W) * 100}%`,
              transform: `translateX(${hover > 14 ? "calc(-100% - 8px)" : "8px"})`,
              background: "var(--strata-panel)", border: HAIRLINE, borderRadius: 6,
              boxShadow: "0 6px 20px rgba(0,0,0,0.14)", padding: "7px 9px", pointerEvents: "none",
              fontFamily: FONT_LABEL, whiteSpace: "nowrap", zIndex: 5,
            }}
          >
            <div style={{ fontSize: 11, color: "var(--chip-color)", marginBottom: 3 }}>
              {String(hover).padStart(2, "0")}:00
            </div>
            <div className="flex items-center justify-between" style={{ gap: 12, fontSize: 11 }}>
              <span style={{ color: "var(--chip-color)" }}>Measured</span>
              <span style={{ fontFamily: FONT_MONO }}>{hours[hover].observed.toFixed(0)}</span>
            </div>
            <div className="flex items-center justify-between" style={{ gap: 12, fontSize: 11 }}>
              <span style={{ color: "var(--chip-color)" }}>Expected</span>
              <span style={{ fontFamily: FONT_MONO }}>{hours[hover].expected.toFixed(0)}</span>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center" style={{ paddingTop: 6 }}>
        {[0, 6, 12, 18, 23].map((h, i, arr) => (
          <div
            key={h}
            className="flex-1"
            style={{
              fontFamily: FONT_LABEL, fontSize: 12, lineHeight: "18px", letterSpacing: "0.3px",
              color: "var(--chip-color)",
              textAlign: i === 0 ? "left" : i === arr.length - 1 ? "right" : "center",
            }}
          >
            {String(h).padStart(2, "0")}:00
          </div>
        ))}
      </div>

      <div style={{ marginTop: 18, paddingTop: 16, borderTop: HAIRLINE }}>
        <div className="flex items-start justify-between" style={{ gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <div className="flex flex-col" style={{ gap: 3, minWidth: 0 }}>
            <span style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 14 }}>{meter.tag}</span>
            <Label style={{ fontSize: 11 }}>{meter.name} · {meter.diameterIn}" · {meter.model}</Label>
          </div>
          {finding && <SeverityBadge severity={finding.severity} label={`${finding.score.toFixed(1)} risk`} />}
        </div>

        {/* Anomaly on the map → the ticket it raised. Without this the map is a
            picture; with it, the map is the front of the dispatch queue. */}
        <MeterTicketLink meterId={meter.id} />

        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(96px, 1fr))", gap: 16 }}>
          <StatTile label="Avg flow" value={gpm(day.avgGpm)} />
          <StatTile label="Min night" value={gpm(day.minNightGpm)} />
          <StatTile label="Night ratio" value={day.nightRatio.toFixed(2)} sub="healthy ≈ 0.29" score={Math.min(10, Math.max(0, (day.nightRatio - 0.29) * 45))} />
          <StatTile label="Daily excess" value={gallons(Math.max(0, day.residualGallons))} />
        </div>

        {finding && (
          <div style={{ marginTop: 20 }}>
            <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Why this scored</Label>
            <div className="flex flex-col" style={{ gap: 10, marginTop: 10 }}>
              {finding.features.map((f) => (
                <div key={f.label} className="flex flex-col" style={{ gap: 4 }}>
                  <div className="flex items-baseline justify-between" style={{ gap: 10 }}>
                    <Label style={{ fontSize: 11, color: "var(--strata-ink)" }}>{f.label}</Label>
                    <Mono style={{ fontSize: 11, color: "var(--chip-color)", textAlign: "right" }}>{f.value}</Mono>
                  </div>
                  <WeightBar weight={f.weight} color={bandColor(f.weight * 10)} />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Pressure-zone matrix
// ─────────────────────────────────────────────────────────────────────────────

/** Jump from a meter on the map straight to the ticket its anomaly raised. */
function MeterTicketLink({ meterId }: { meterId: string }) {
  const { alerts, selectAlert, setView, scope } = useApp();
  const scoped = useMemo(() => filterAlerts(scope, alerts), [scope, alerts]);
  const alert = useMemo(
    () => scoped.filter((a) => a.meterId === meterId).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.score - a.score)[0],
    [scoped, meterId],
  );
  if (!alert) return null;

  return (
    <button
      onClick={() => { selectAlert(alert.id); setView("alerts"); }}
      className="flex items-center justify-between w-full"
      style={{
        gap: 12, padding: "10px 12px", marginBottom: 16, borderRadius: 6,
        border: HAIRLINE, background: "var(--badge-bg)", textAlign: "left",
      }}
    >
      <span className="flex items-center" style={{ gap: 9, minWidth: 0 }}>
        <span style={{ width: 6, height: 6, borderRadius: "50%", background: severityByKey(alert.severity).color, flexShrink: 0 }} />
        <span className="flex flex-col" style={{ gap: 2, minWidth: 0 }}>
          <span style={{ fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {alert.title}
          </span>
          <Label style={{ fontSize: 10 }}>
            {alert.ref} · {alert.status}{alert.assigneeId ? ` · ${alert.assigneeId}` : " · unassigned"}
          </Label>
        </span>
      </span>
      <span style={{ fontFamily: FONT_LABEL, fontSize: 11, color: "var(--chip-color-strong)", whiteSpace: "nowrap", flexShrink: 0 }}>
        Open ticket →
      </span>
    </button>
  );
}

const HEALTHY_NIGHT_RATIO = 0.29;

function ZoneMatrix({ asOf, meters }: { asOf: Date; meters: Meter[] }) {
  const potable = useMemo(
    () => meters.filter((m) => m.kind === "district" || m.kind === "distribution"),
    [meters],
  );
  const zones = useMemo(
    () => PRESSURE_ZONES.filter((z) => potable.some((m) => m.zoneId === z.id)),
    [potable],
  );

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(asOf, -(6 - i))), [asOf]);

  // Zone × day: the worst night-flow excess any meter in that zone showed.
  const grid = useMemo(() => {
    return zones.map((z) => {
      const zoneMeters = potable.filter((m) => m.zoneId === z.id);
      return {
        zone: z,
        values: days.map((d) => {
          let worst = 0;
          for (const m of zoneMeters) {
            const excess = (meterDay(m.id, d).nightRatio - HEALTHY_NIGHT_RATIO) / 0.22;
            if (excess > worst) worst = excess;
          }
          return Math.max(0, Math.min(1, worst));
        }),
      };
    });
  }, [zones, potable, days]);

  return (
    <Section
      title="Pressure Zones"
      tip="Worst night-flow excess in each pressure zone over the last week. Larger, more filled marks mean a district is running higher overnight than its peers."
    >
      <div className="grid items-center" style={{ gridTemplateColumns: "94px repeat(7, minmax(0, 1fr))", paddingBottom: 8 }}>
        <span />
        {days.map((d, i) => (
          <div
            key={i}
            className="flex items-center justify-center"
            style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 12, lineHeight: "18px", letterSpacing: "0.4px" }}
          >
            {i === 6 ? "Today" : d.toLocaleDateString("en-US", { weekday: "short" })}
          </div>
        ))}
      </div>
      {grid.map(({ zone, values }) => (
        <div key={zone.id} className="grid items-center" style={{ gridTemplateColumns: "94px repeat(7, minmax(0, 1fr))", paddingTop: 9, paddingBottom: 9 }}>
          <span style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 12, lineHeight: "18px", letterSpacing: "0.6px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {zone.name}
          </span>
          {values.map((v, i) => (
            <div key={i} className="flex items-center justify-center">
              <RingDot t={v} />
            </div>
          ))}
        </div>
      ))}
    </Section>
  );
}

function RingDot({ t }: { t: number }) {
  const color = continuousColor(t * 10);
  const outerR = 7;
  const innerR = 0.6 + t * 5.4;
  return (
    <svg width={18} height={18} viewBox="0 0 18 18">
      <circle cx={9} cy={9} r={outerR} fill="none" stroke={color} strokeOpacity={0.4 + t * 0.4} strokeWidth={0.6} />
      <circle cx={9} cy={9} r={innerR} fill={color} fillOpacity={0.35 + t * 0.65} />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Asset inventory
// ─────────────────────────────────────────────────────────────────────────────

function AssetInventory({ meters }: { meters: Meter[] }) {
  const [basis, setBasis] = useState<"material" | "decade">("material");

  const rows = useMemo(() => {
    const buckets = new Map<string, number>();
    for (const p of PIPES) {
      const key = basis === "material" ? p.material : `${Math.floor(p.installYear / 10) * 10}s`;
      buckets.set(key, (buckets.get(key) ?? 0) + p.lengthFt / 5280);
    }
    const total = [...buckets.values()].reduce((a, b) => a + b, 0);
    return [...buckets.entries()]
      .sort((a, b) => (basis === "material" ? b[1] - a[1] : a[0].localeCompare(b[0])))
      .map(([label, mi]) => ({ label, mi, share: mi / total }));
  }, [basis]);

  const maxShare = Math.max(...rows.map((r) => r.share));

  return (
    <Section
      title="Asset Inventory"
      tip="Mains length by material and installation decade. Cast iron and asbestos cement laid before 1980 carry most of the break risk."
      right={
        <SegmentedToggle
          options={[{ key: "material", label: "Material" }, { key: "decade", label: "Decade" }]}
          value={basis}
          onChange={(v) => setBasis(v as "material" | "decade")}
        />
      }
    >
      <StatRow>
        <StatTile label="Water mains" value={miles(networkMiles("potable"))} sub={`avg ${meanPipeAge("potable").toFixed(0)} yr old`} />
        <StatTile label="Sewers" value={miles(networkMiles("wastewater"))} sub={`avg ${meanPipeAge("wastewater").toFixed(0)} yr old`} />
        <StatTile label="Meters" value={String(meters.length)} sub={`${meters.filter((m) => m.kind === "district").length} district inlets`} />
        <StatTile label="Connections" value={PRESSURE_ZONES.reduce((s, z) => s + z.connections, 0).toLocaleString()} sub={`${PRESSURE_ZONES.length} pressure zones`} />
      </StatRow>

      <div className="flex flex-col" style={{ gap: 11, marginTop: 26 }}>
        {rows.map((r, i) => (
          <div key={r.label} className="flex items-center" style={{ gap: 10 }}>
            <span style={{ width: 108, flexShrink: 0, fontFamily: FONT_LABEL, fontSize: 12, letterSpacing: "0.3px", color: "var(--chip-color)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {r.label}
            </span>
            <div className="flex-1" style={{ minWidth: 0 }}>
              <div style={{ height: 3, background: "var(--chrome-bg)", borderRadius: 2, overflow: "hidden" }}>
                <div
                  style={{
                    height: "100%", width: `${(r.share / maxShare) * 100}%`,
                    background: basis === "material"
                      ? continuousColor(agedRisk(r.label))
                      : continuousColor(Math.max(0, 10 - (Number(r.label.slice(0, 4)) - 1920) / 10)),
                    transition: "width 420ms cubic-bezier(.22,.7,.28,1)",
                  }}
                />
              </div>
            </div>
            <Mono style={{ fontSize: 11, width: 74, textAlign: "right", flexShrink: 0, color: "var(--chip-color)" }}>
              {Math.round(r.mi)} mi · {Math.round(r.share * 100)}%
            </Mono>
          </div>
        ))}
      </div>
    </Section>
  );
}

/** Break-risk weighting by material, 0–10. */
function agedRisk(material: string): number {
  switch (material) {
    case "Cast Iron": return 9.2;
    case "Asbestos Cement": return 7.6;
    case "Concrete": return 6.2;
    case "Ductile Iron": return 3.8;
    case "PVC": return 2.0;
    default: return 1.2;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Year At A Glance
// ─────────────────────────────────────────────────────────────────────────────

function YearAtAGlance({ asOf }: { asOf: Date }) {
  const { allAlerts, alertsMonthFilter, setAlertsMonthFilter } = useApp();
  
  const currentMonth = alertsMonthFilter !== null ? alertsMonthFilter : asOf.getMonth();
  const currentYear = asOf.getFullYear();
  const months = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
  const shortMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  
  const monthCounts = useMemo(() => {
    const counts = new Array(12).fill(0);
    allAlerts.forEach(a => {
      if (a.openedAt.getFullYear() === currentYear) {
        counts[a.openedAt.getMonth()]++;
      }
    });
    return counts;
  }, [allAlerts, currentYear]);
  
  const maxCount = Math.max(...monthCounts, 1);
  const selectedCount = alertsMonthFilter !== null ? monthCounts[alertsMonthFilter] : monthCounts.reduce((a, b) => a + b, 0);
  
  const size = 300;
  const cx = size / 2;
  const cy = size / 2;
  const rIn = 70;
  
  const getDynamicOut = (i: number) => {
    const base = rIn + 24; // minimum thickness for readability
    const maxExtension = 36; // max extra thickness for the highest volume month
    return base + (monthCounts[i] / maxCount) * maxExtension;
  };
  
  const getPath = (i: number) => {
    const rOut = getDynamicOut(i);
    const a1 = (i * 30 - 90) * Math.PI / 180;
    const a2 = ((i + 1) * 30 - 90) * Math.PI / 180;
    
    const x1Out = cx + rOut * Math.cos(a1);
    const y1Out = cy + rOut * Math.sin(a1);
    const x2Out = cx + rOut * Math.cos(a2);
    const y2Out = cy + rOut * Math.sin(a2);
    
    const x1In = cx + rIn * Math.cos(a1);
    const y1In = cy + rIn * Math.sin(a1);
    const x2In = cx + rIn * Math.cos(a2);
    const y2In = cy + rIn * Math.sin(a2);
    
    return `M ${x1Out} ${y1Out} A ${rOut} ${rOut} 0 0 1 ${x2Out} ${y2Out} L ${x2In} ${y2In} A ${rIn} ${rIn} 0 0 0 ${x1In} ${y1In} Z`;
  };

  const getTextPos = (i: number) => {
    const rOut = getDynamicOut(i);
    const rMid = (rIn + rOut) / 2;
    const a = ((i + 0.5) * 30 - 90) * Math.PI / 180;
    return { x: cx + rMid * Math.cos(a), y: cy + rMid * Math.sin(a) };
  };

  const getKnobPos = (i: number) => {
    const rOut = getDynamicOut(i);
    const a = ((i + 0.5) * 30 - 90) * Math.PI / 180;
    return {
      x1: cx + (rOut + 4) * Math.cos(a),
      y1: cy + (rOut + 4) * Math.sin(a),
      x2: cx + (rOut + 16) * Math.cos(a),
      y2: cy + (rOut + 16) * Math.sin(a)
    };
  };

  return (
    <Section 
      title="Year At A Glance" 
      tip="A high-level view of the current year's ticket volume."
      right={alertsMonthFilter !== null && <TextButton onClick={() => setAlertsMonthFilter(null)}>Clear Filter</TextButton>}
    >
      <div className="flex items-center justify-center py-4 relative">
        <svg width="100%" height={size} viewBox={`0 0 ${size} ${size}`}>
          {months.map((m, i) => {
            const pos = getTextPos(i);
            const active = alertsMonthFilter !== null ? i === alertsMonthFilter : i === currentMonth;
            
            return (
              <g 
                key={i} 
                onClick={() => setAlertsMonthFilter(alertsMonthFilter === i ? null : i)}
                style={{ cursor: "pointer", transition: "opacity 0.2s" }}
                className="hover:opacity-80"
              >
                <path 
                  d={getPath(i)} 
                  fill="var(--strata-ink)" 
                  fillOpacity={active ? 0.4 : (alertsMonthFilter !== null ? 0.05 : 0.15)} 
                  stroke="var(--strata-bg)" 
                  strokeWidth={2} 
                />
                <text 
                  x={pos.x} 
                  y={pos.y} 
                  textAnchor="middle" 
                  dominantBaseline="central"
                  fill="var(--strata-ink)"
                  fillOpacity={active ? 1 : (alertsMonthFilter !== null ? 0.3 : 0.5)}
                  style={{ fontFamily: FONT_DISPLAY, fontSize: 14, fontWeight: 500, pointerEvents: "none" }}
                >
                  {m}
                </text>
              </g>
            );
          })}
          
          <text 
            x={cx} 
            y={cy - 12} 
            textAnchor="middle" 
            fill="var(--strata-ink)"
            style={{ fontFamily: FONT_DISPLAY, fontSize: 32, fontWeight: 300 }}
          >
            {alertsMonthFilter !== null ? shortMonths[currentMonth] : currentYear}
          </text>
          <text 
            x={cx} 
            y={cy + 16} 
            textAnchor="middle" 
            fill="var(--chip-color)"
            style={{ fontFamily: FONT_DISPLAY, fontSize: 16, fontWeight: 300, letterSpacing: 0.5 }}
          >
            {selectedCount} tickets
          </text>
          
          <line 
            x1={getKnobPos(currentMonth).x1} 
            y1={getKnobPos(currentMonth).y1} 
            x2={getKnobPos(currentMonth).x2} 
            y2={getKnobPos(currentMonth).y2} 
            stroke="var(--strata-ink)" 
            strokeWidth={2} 
            style={{ pointerEvents: "none" }}
          />
          <circle 
            cx={getKnobPos(currentMonth).x2} 
            cy={getKnobPos(currentMonth).y2} 
            r={3} 
            fill="var(--strata-bg)"
            stroke="var(--strata-ink)" 
            strokeWidth={2}
            style={{ pointerEvents: "none" }}
          />
        </svg>
      </div>
    </Section>
  );
}

function Footer() {
  return (
    <div className="px-6 py-5 flex flex-col" style={{ gap: 4 }}>
      <Label style={{ fontSize: 12, lineHeight: "22px" }}>
        Waterline · {new Date().getFullYear()} · demo dataset
      </Label>
      <Label style={{ fontSize: 10, lineHeight: "15px", opacity: 0.75 }}>
        Telemetry, findings and tickets are generated by a deterministic model. Not operational data.
      </Label>
    </div>
  );
}
