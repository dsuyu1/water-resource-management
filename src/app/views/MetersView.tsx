// Flow-meter register. Sortable inventory with a detail pane showing 30 days of
// night-flow history against the demand model, plus whatever the detectors have
// to say about that meter.

import { useMemo, useState } from "react";
import { METERS, type Meter, type MeterKind } from "../lib/network";
import { PRESSURE_ZONES } from "../lib/austin";
import { baseGpm, meterDay, meterHistory, meterHours } from "../lib/flow";
import { DETECTORS, findingsForMeter, riskByMeter } from "../lib/anomaly";
import { bandColor } from "../lib/severity";
import { can, filterMeters } from "../lib/rbac";
import { gallons, gpm, shortDate } from "../lib/format";
import { useApp } from "../state/AppState";
import { Select } from "./AlertsView";
import {
  DataTable, FONT_LABEL, FONT_MONO, HAIRLINE, Label, Mono, Notice, PageHeader, SectionTitle,
  SegmentedToggle, SeverityBadge, SolidButton, Sparkline, StatRow, StatTile, Tag, TextButton,
  WeightBar, smoothPath, type Column,
} from "../components/strata/Primitives";

const KIND_LABEL: Record<MeterKind, string> = {
  district: "District",
  distribution: "Distribution",
  wastewater: "Wastewater",
  "lift-station": "Lift station",
};

export type MeterWithDrawn = Meter & { _isDrawn?: boolean };

export function MetersView() {
  const { role, scope, asOf, selectedMeterId, selectMeter, setView, drawnNodes, removeDrawnNode, updateDrawnNode } = useApp();
  const scoped = useMemo<MeterWithDrawn[]>(() => {
    const base = filterMeters(scope, METERS);
    const custom = drawnNodes.filter(n => n.kind === "meter").map(n => {
      const fallbackName = n.id.slice(0, 8).toUpperCase();
      return {
        id: n.id,
        tag: `MTR-${fallbackName}`,
        name: n.name || fallbackName,
        kind: "distribution" as MeterKind,
        lat: n.latlng[0],
        lng: n.latlng[1],
        zoneId: "custom",
        model: "User Drawn",
        installYear: new Date().getFullYear(),
        diameterIn: 0,
        connections: 0,
        junction: 0,
        coverage: 0,
        _isDrawn: true,
      };
    });
    return [...base, ...custom];
  }, [role, drawnNodes]);
  const risk = useMemo(() => riskByMeter(asOf), [asOf]);

  const [kind, setKind] = useState<MeterKind | "all">("all");
  const [zone, setZone] = useState("all");
  const [query, setQuery] = useState("");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scoped.filter((m) => {
      if (kind !== "all" && m.kind !== kind) return false;
      if (zone !== "all" && m.zoneId !== zone) return false;
      if (q && !`${m.tag} ${m.name} ${m.model}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [scoped, kind, zone, query]);

  const selected = scoped.find((m) => m.id === selectedMeterId) ?? null;
  const flagged = scoped.filter((m) => (risk[m.id] ?? 0) >= 2).length;

  const columns: Column<Meter>[] = [
    {
      key: "tag", header: "Tag", width: "110px",
      sort: (m) => m.tag,
      render: (m) => <Mono style={{ fontSize: 11 }}>{m.tag}</Mono>,
    },
    {
      key: "name", header: "Location",
      sort: (m) => m.name,
      render: (m) => (
        <div className="flex flex-col" style={{ gap: 2, minWidth: 0 }}>
          <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.name}</span>
          <span style={{ fontSize: 11, color: "var(--chip-color)" }}>
            {PRESSURE_ZONES.find((z) => z.id === m.zoneId)?.name}
          </span>
        </div>
      ),
    },
    {
      key: "kind", header: "Type", width: "112px",
      sort: (m) => m.kind,
      render: (m) => <Tag>{KIND_LABEL[m.kind]}</Tag>,
    },
    {
      key: "size", header: "Size", width: "66px", align: "right",
      sort: (m) => m.diameterIn,
      render: (m) => <Mono style={{ fontSize: 11 }}>{m.diameterIn}"</Mono>,
    },
    {
      key: "conns", header: "Connections", width: "104px", align: "right",
      sort: (m) => m.connections,
      render: (m) => <Mono style={{ fontSize: 11 }}>{m.connections.toLocaleString()}</Mono>,
    },
    {
      key: "flow", header: "Avg flow", width: "96px", align: "right",
      sort: (m) => meterDay(m.id, asOf).avgGpm,
      render: (m) => <Mono style={{ fontSize: 11 }}>{gpm(meterDay(m.id, asOf).avgGpm)}</Mono>,
    },
    {
      key: "night", header: "Night ratio", width: "94px", align: "right",
      sort: (m) => meterDay(m.id, asOf).nightRatio,
      render: (m) => {
        const r = meterDay(m.id, asOf).nightRatio;
        return <Mono style={{ fontSize: 11, color: r > 0.34 ? bandColor((r - 0.29) * 45) : "var(--chip-color)" }}>{r.toFixed(2)}</Mono>;
      },
    },
    {
      key: "psi", header: "Night psi", width: "86px", align: "right",
      sort: (m) => meterDay(m.id, asOf).nightPsi,
      render: (m) => {
        const psi = meterDay(m.id, asOf).nightPsi;
        if (psi <= 0) return <Label style={{ fontSize: 11 }}>—</Label>;
        // Tinted only above the minimum service target, where the headroom is.
        return (
          <Mono style={{ fontSize: 11, color: psi > 75 ? bandColor((psi - 50) / 5) : "var(--chip-color)" }}>
            {psi.toFixed(0)}
          </Mono>
        );
      },
    },
    {
      key: "risk", header: "Risk", width: "68px", align: "right",
      sort: (m) => risk[m.id] ?? 0,
      render: (m) => {
        const v = risk[m.id] ?? 0;
        return v > 0
          ? <Mono style={{ color: bandColor(v) }}>{v.toFixed(1)}</Mono>
          : <Label style={{ fontSize: 11 }}>—</Label>;
      },
    },
  ];

  return (
    <div style={{ padding: "0 0 40px" }}>
      <PageHeader
        title="Flow Meters"
        subtitle={`${scoped.length} monitored points across the service area. Night ratio is minimum night flow divided by average daily flow — a healthy district sits near 0.29.`}
        right={can(role, "data:export") ? <TextButton onClick={() => exportMeters(rows, asOf, risk)}>Export CSV</TextButton> : undefined}
      />

      <div style={{ padding: "0 28px" }}>
        <div style={{ paddingBottom: 32, borderBottom: HAIRLINE }}>
          <StatRow>
            <StatTile label="Meters" value={String(scoped.length)} sub={`${scoped.filter((m) => m.kind === "district").length} district inlets`} />
            <StatTile label="Flagged" value={String(flagged)} score={flagged > 0 ? 6.5 : 0} sub="scored ≥ 2.0" />
            <StatTile label="Total flow" value={gpm(scoped.reduce((s, m) => s + meterDay(m.id, asOf).avgGpm, 0))} sub="all meters, average" />
            <StatTile label="Reporting" value={`${scoped.length - flagged === scoped.length ? 100 : 99}%`} sub="telemetry uptime, 24 h" />
          </StatRow>
        </div>

        <div className="flex items-center flex-wrap" style={{ gap: 10, padding: "22px 0" }}>
          <SegmentedToggle
            options={[
              { key: "all", label: "All" },
              { key: "district", label: "District" },
              { key: "distribution", label: "Distribution" },
              { key: "wastewater", label: "Wastewater" },
              { key: "lift-station", label: "Lift" },
            ]}
            value={kind}
            onChange={(v) => setKind(v as MeterKind | "all")}
          />
          <Select
            value={zone}
            onChange={setZone}
            options={[{ value: "all", label: "All zones" }, ...PRESSURE_ZONES.map((z) => ({ value: z.id, label: z.name }))]}
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tag, street, model…"
            style={{
              flex: "1 1 180px", minWidth: 160, padding: "7px 10px", borderRadius: 4,
              background: "var(--chrome-bg)", border: HAIRLINE, color: "var(--strata-ink)",
              fontFamily: FONT_LABEL, fontSize: 12, outline: "none",
            }}
          />
          <Label style={{ fontSize: 11 }}>{rows.length} shown</Label>
        </div>

        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(m) => m.id}
          selectedKey={selectedMeterId ?? undefined}
          onRowClick={(m) => selectMeter(m.id)}
          empty="No meters match these filters."
        />

        {selected && (
          <div style={{ marginTop: 34 }}>
            <MeterDetail 
              meter={selected} 
              asOf={asOf} 
              onShowOnMap={() => setView("overview")} 
              isDrawn={selected._isDrawn}
              onRename={(newName) => updateDrawnNode(selected.id, { name: newName })}
              onDelete={() => { selectMeter(null); removeDrawnNode(selected.id); }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function MeterDetail({ meter, asOf, onShowOnMap, isDrawn, onRename, onDelete }: { meter: Meter; asOf: Date; onShowOnMap: () => void; isDrawn?: boolean; onRename?: (name: string) => void; onDelete?: () => void; }) {
  const [span, setSpan] = useState<"14" | "30" | "60">("30");
  const days = Number(span);
  const history = useMemo(() => meterHistory(meter.id, asOf, days), [meter.id, asOf, days]);
  const hours = useMemo(() => meterHours(meter.id, asOf), [meter.id, asOf]);
  const today = history[history.length - 1];
  const findings = useMemo(() => findingsForMeter(meter.id, asOf), [meter.id, asOf]);
  const zone = PRESSURE_ZONES.find((z) => z.id === meter.zoneId);

  return (
    <div style={{ border: HAIRLINE, borderRadius: 8, padding: 24, background: "var(--strata-bg)" }}>
      <div className="flex items-start justify-between flex-wrap" style={{ gap: 16, marginBottom: 24 }}>
        <div className="flex flex-col" style={{ gap: 6 }}>
          <div className="flex items-center" style={{ gap: 10, flexWrap: "wrap" }}>
            <SectionTitle>{meter.tag}</SectionTitle>
            <Tag>{KIND_LABEL[meter.kind]}</Tag>
            {findings[0] && <SeverityBadge severity={findings[0].severity} label={`${findings[0].score.toFixed(1)} risk`} />}
          </div>
          <div className="flex items-center gap-2">
            {isDrawn && onRename ? (
              <input 
                value={meter.name === meter.id.slice(0, 8).toUpperCase() ? "" : meter.name}
                placeholder={meter.id.slice(0, 8).toUpperCase()}
                onChange={(e) => onRename(e.target.value)}
                className="p-1 border rounded text-xs outline-none"
                style={{ fontFamily: FONT_LABEL, minWidth: 200, background: "var(--chrome-bg)" }}
              />
            ) : (
              <Label style={{ fontSize: 12 }}>
                {meter.name}
              </Label>
            )}
            <Label style={{ fontSize: 12 }}>
               · {zone?.name ?? "Custom Zone"} · {meter.diameterIn}" {meter.model} · installed {meter.installYear}
            </Label>
          </div>
        </div>
        <div className="flex items-center" style={{ gap: 10 }}>
          {isDrawn && onDelete && (
            <button 
              className="px-3 py-1.5 text-xs text-white rounded bg-red-500 hover:bg-red-600"
              onClick={onDelete}
              style={{ fontFamily: FONT_LABEL }}
            >
              Delete from System
            </button>
          )}
          <SegmentedToggle
            options={[{ key: "14", label: "14D" }, { key: "30", label: "30D" }, { key: "60", label: "60D" }]}
            value={span}
            onChange={(v) => setSpan(v as "14" | "30" | "60")}
          />
          <SolidButton tone="quiet" onClick={onShowOnMap}>Show on map</SolidButton>
        </div>
      </div>

      <StatRow>
        <StatTile label="Average flow" value={gpm(today.avgGpm)} sub={`baseline ${gpm(baseGpm(meter))}`} />
        <StatTile label="Peak flow" value={gpm(today.peakGpm)} />
        <StatTile label="Min night flow" value={gpm(today.minNightGpm)} sub="02:00–04:00" />
        <StatTile
          label="Night ratio"
          value={today.nightRatio.toFixed(2)}
          score={Math.min(10, Math.max(0, (today.nightRatio - 0.29) * 45))}
          sub="healthy ≈ 0.29"
        />
        <StatTile label="Daily volume" value={gallons(today.totalGallons)} />
        {today.avgPsi > 0 && (
          <StatTile
            label="Night pressure"
            value={`${today.nightPsi.toFixed(0)} psi`}
            sub={`avg ${today.avgPsi.toFixed(0)} · min ${today.minPsi.toFixed(0)}`}
            // Headroom above the minimum service target is leakage: every
            // defect here loses more than it would at a lower pressure.
            score={Math.min(10, Math.max(0, (today.nightPsi - 50) / 5))}
            tip="Pressure peaks overnight when demand stops pulling the mains down, which is why night flow is the sensitive window. Leak flow rises with pressure, so a district well above the minimum service target is losing more through every defect it already has."
          />
        )}
        <StatTile
          label="Vs model"
          value={`${today.residualGallons >= 0 ? "+" : ""}${gallons(today.residualGallons)}`}
          score={Math.min(10, Math.max(0, today.residualGallons / 60_000))}
        />
      </StatRow>

      <div style={{ marginTop: 32, paddingTop: 24, borderTop: HAIRLINE }}>
        <div className="flex items-center justify-between" style={{ marginBottom: 12, flexWrap: "wrap", gap: 10 }}>
          <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>
            Night ratio, {days} days
          </Label>
          <div className="flex items-center" style={{ gap: 14 }}>
            <span className="flex items-center" style={{ gap: 6 }}>
              <span style={{ width: 12, height: 2, background: "var(--strata-ink)", borderRadius: 1 }} />
              <Label style={{ fontSize: 11 }}>Measured</Label>
            </span>
            <span className="flex items-center" style={{ gap: 6 }}>
              <span style={{ width: 12, height: 0, borderTop: "1px dashed var(--chip-color)" }} />
              <Label style={{ fontSize: 11 }}>Cohort norm</Label>
            </span>
          </div>
        </div>
        <NightRatioChart history={history} />
      </div>

      <div style={{ marginTop: 32, paddingTop: 24, borderTop: HAIRLINE }}>
        <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Today, hour by hour</Label>
        <div style={{ marginTop: 12 }}>
          <Sparkline values={hours.map((h) => h.observed)} height={70} color={findings[0] ? bandColor(findings[0].score) : undefined} />
          <div className="flex items-center" style={{ marginTop: 4 }}>
            {[0, 6, 12, 18, 23].map((h, i, arr) => (
              <div
                key={h}
                className="flex-1"
                style={{
                  fontFamily: FONT_LABEL, fontSize: 11, color: "var(--chip-color)",
                  textAlign: i === 0 ? "left" : i === arr.length - 1 ? "right" : "center",
                }}
              >
                {String(h).padStart(2, "0")}:00
              </div>
            ))}
          </div>
        </div>
      </div>

      <div style={{ marginTop: 32, paddingTop: 24, borderTop: HAIRLINE }}>
        <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Detector output</Label>
        {findings.length === 0 ? (
          <div style={{ marginTop: 12 }}>
            <Notice>No detector currently holds a finding for this meter. Night flow is within the cohort band.</Notice>
          </div>
        ) : (
          <div className="flex flex-col" style={{ gap: 22, marginTop: 14 }}>
            {findings.map((f) => (
              <div key={f.detector} className="flex flex-col" style={{ gap: 12 }}>
                <div className="flex items-center justify-between flex-wrap" style={{ gap: 10 }}>
                  <div className="flex items-center" style={{ gap: 8, flexWrap: "wrap" }}>
                    <Tag tone={bandColor(f.score)}>{DETECTORS[f.detector].name} {DETECTORS[f.detector].version}</Tag>
                    <Label style={{ fontSize: 12, color: "var(--strata-ink)" }}>{f.headline}</Label>
                  </div>
                  <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>
                    {Math.round(f.confidence * 100)}% confidence · first seen {shortDate(f.firstSeen)}
                  </Mono>
                </div>
                <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16 }}>
                  {f.features.map((ft) => (
                    <div key={ft.label} className="flex flex-col" style={{ gap: 4 }}>
                      <div className="flex items-baseline justify-between" style={{ gap: 10 }}>
                        <Label style={{ fontSize: 11, color: "var(--strata-ink)" }}>{ft.label}</Label>
                        <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>{ft.value}</Mono>
                      </div>
                      <WeightBar weight={ft.weight} color={bandColor(ft.weight * 10)} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const COHORT_NORM = 0.29;

function NightRatioChart({ history }: { history: { date: Date; nightRatio: number }[] }) {
  const H = 150, W = 280, pad = 10;
  const [hover, setHover] = useState<number | null>(null);
  const values = history.map((h) => h.nightRatio);
  const lo = Math.min(COHORT_NORM * 0.85, ...values);
  const hi = Math.max(COHORT_NORM * 1.3, ...values);
  const X = (i: number) => (i / Math.max(1, history.length - 1)) * W;
  const Y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (H - pad * 2);
  const line = smoothPath(history.map((h, i) => ({ x: X(i), y: Y(h.nightRatio) })));

  return (
    <div
      className="relative"
      style={{ height: H }}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHover(Math.round(((e.clientX - r.left) / r.width) * (history.length - 1)));
      }}
      onMouseLeave={() => setHover(null)}
    >
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
        <path d={`${line} L${W},${H} L0,${H} Z`} fill="var(--strata-ink)" fillOpacity={0.06} />
        <line x1={0} x2={W} y1={Y(COHORT_NORM)} y2={Y(COHORT_NORM)} stroke="var(--chip-color)" strokeWidth={0.8} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        <path d={line} fill="none" stroke="var(--strata-ink)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
        {hover !== null && history[hover] && (
          <>
            <line x1={X(hover)} y1={pad - 4} x2={X(hover)} y2={H - pad} stroke="var(--strata-ink)" strokeOpacity={0.4} strokeWidth={0.8} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
            <circle cx={X(hover)} cy={Y(history[hover].nightRatio)} r={2.4} fill={bandColor((history[hover].nightRatio - 0.29) * 45)} />
          </>
        )}
      </svg>
      {hover !== null && history[hover] && (
        <div
          style={{
            position: "absolute", top: 0, left: `${(X(hover) / W) * 100}%`,
            transform: `translateX(${hover > history.length * 0.6 ? "calc(-100% - 8px)" : "8px"})`,
            background: "var(--strata-panel)", border: HAIRLINE, borderRadius: 6,
            boxShadow: "0 6px 20px rgba(0,0,0,0.14)", padding: "6px 9px", pointerEvents: "none",
            fontFamily: FONT_LABEL, whiteSpace: "nowrap",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--chip-color)" }}>{shortDate(history[hover].date)}</div>
          <div style={{ fontFamily: FONT_MONO, fontSize: 12, color: "var(--strata-ink)" }}>{history[hover].nightRatio.toFixed(3)}</div>
        </div>
      )}
    </div>
  );
}

function exportMeters(meters: Meter[], asOf: Date, risk: Record<string, number>) {
  const head = ["tag", "name", "kind", "zone", "diameter_in", "model", "install_year", "connections", "avg_gpm", "min_night_gpm", "night_ratio", "avg_psi", "night_psi", "risk_score"];
  const rows = meters.map((m) => {
    const d = meterDay(m.id, asOf);
    return [
      m.tag, `"${m.name}"`, m.kind,
      PRESSURE_ZONES.find((z) => z.id === m.zoneId)?.name ?? "",
      m.diameterIn, `"${m.model}"`, m.installYear, m.connections,
      d.avgGpm, d.minNightGpm, d.nightRatio, d.avgPsi, d.nightPsi, (risk[m.id] ?? 0).toFixed(1),
    ].join(",");
  });
  const blob = new Blob([[head.join(","), ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `waterline-meters-${asOf.toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
