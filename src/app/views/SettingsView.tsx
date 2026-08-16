// Tenant settings: where data is allowed to live, how long it is kept, and who
// can do what. Only the administrator role reaches this view.

import { Fragment, useState } from "react";
import { PRESSURE_ZONES } from "../lib/austin";
import { ROLES, ROLE_USER, can, seesAllZones, visibleZones, type Permission, type Role } from "../lib/rbac";
import { CREWS, STAFF } from "../lib/alerts";
import { TENANT } from "../lib/format";
import { useApp, type StorageMode } from "../state/AppState";
import { Select } from "./AlertsView";
import {
  DataTable, FONT_LABEL, HAIRLINE, Label, Mono, Notice, PageHeader, SectionTitle,
  SolidButton, StatRow, StatTile, Tag, type Column,
} from "../components/strata/Primitives";

const STORAGE_OPTIONS: { mode: StorageMode; name: string; blurb: string; regions: string[] }[] = [
  {
    mode: "cloud",
    name: "Cloud",
    blurb: "Telemetry and findings stored in the vendor-managed tenant. Fastest to stand up, no local hardware.",
    regions: [
      "Azure — South Central US (San Antonio)",
      "Azure — Central US (Iowa)",
      "AWS — us-east-1 (N. Virginia)",
      "AWS — us-west-2 (Oregon)",
    ],
  },
  {
    mode: "hybrid",
    name: "Hybrid",
    blurb: "Raw telemetry stays on your network; only derived findings and tickets sync to the cloud.",
    regions: ["Azure — South Central US (San Antonio)", "Azure Stack HCI — on-site edge"],
  },
  {
    mode: "on-prem",
    name: "On-premise",
    blurb: "Everything runs inside your perimeter. You supply the hardware and handle backups.",
    regions: ["Utility data centre — primary", "Utility data centre — DR site"],
  },
  {
    mode: "none",
    name: "No retention",
    blurb: "Readings are scored in memory and discarded. Only alerts and audit records persist.",
    regions: ["n/a — transient processing"],
  },
];

const PERMISSION_GROUPS: { label: string; permissions: Permission[] }[] = [
  { label: "Views", permissions: ["view:overview", "view:alerts", "view:meters", "view:ingest", "view:settings"] },
  { label: "Triage", permissions: ["alert:triage", "alert:assign", "alert:resolve", "alert:dismiss"] },
  { label: "Data", permissions: ["data:export", "ingest:upload", "ingest:manage-sources"] },
  { label: "Administration", permissions: ["admin:users", "admin:residency"] },
];

const PERMISSION_LABEL: Record<Permission, string> = {
  "view:overview": "Overview",
  "view:alerts": "Alerts",
  "view:meters": "Meters",
  "view:ingest": "Ingest",
  "view:settings": "Settings",
  "alert:triage": "Triage",
  "alert:assign": "Assign crew",
  "alert:resolve": "Resolve",
  "alert:dismiss": "Dismiss",
  "data:export": "Export",
  "ingest:upload": "Upload",
  "ingest:manage-sources": "Manage sources",
  "admin:users": "Users",
  "admin:residency": "Data residency",
};

export function SettingsView() {
  const { role, storage, setStorage } = useApp();
  const mayEditResidency = can(role, "admin:residency");
  const [pendingMode, setPendingMode] = useState<StorageMode | null>(null);

  const option = STORAGE_OPTIONS.find((o) => o.mode === storage.mode)!;

  return (
    <div style={{ padding: "0 0 56px" }}>
      <PageHeader
        title="Settings"
        subtitle={`${TENANT} tenant. Storage policy applies to every ingested reading; role permissions apply everywhere in the app.`}
      />

      <div style={{ padding: "0 28px" }}>
        {/* ── Data residency ─────────────────────────────────────────────── */}
        <section style={{ paddingBottom: 40, borderBottom: HAIRLINE }}>
          <SectionTitle>Data residency</SectionTitle>
          <div style={{ marginTop: 8, maxWidth: 680, marginBottom: 24 }}>
            <Label style={{ fontSize: 12, lineHeight: "18px" }}>
              Utilities differ on what may leave the building. Pick the model that matches your
              procurement, and the ingestion layer enforces it for every source.
            </Label>
          </div>

          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
            {STORAGE_OPTIONS.map((o) => {
              const active = o.mode === storage.mode;
              return (
                <button
                  key={o.mode}
                  disabled={!mayEditResidency}
                  onClick={() => setPendingMode(o.mode)}
                  className="flex flex-col"
                  style={{
                    gap: 8, padding: 18, borderRadius: 8, textAlign: "left",
                    border: `1px solid ${active ? "var(--strata-ink)" : "var(--hairline)"}`,
                    background: active ? "var(--chrome-bg)" : "transparent",
                    cursor: mayEditResidency ? "pointer" : "default",
                    opacity: mayEditResidency ? 1 : 0.65,
                    transition: "border-color 160ms, background 160ms",
                  }}
                >
                  <div className="flex items-center justify-between" style={{ gap: 8 }}>
                    <span style={{ fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 13, color: "var(--strata-ink)" }}>
                      {o.name}
                    </span>
                    {active && <Tag tone="#5BA834">Active</Tag>}
                  </div>
                  <Label style={{ fontSize: 11, lineHeight: "16px" }}>{o.blurb}</Label>
                </button>
              );
            })}
          </div>

          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 20, marginTop: 28 }}>
            <div className="flex flex-col" style={{ gap: 7 }}>
              <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Region / location</Label>
              <Select
                value={storage.region}
                onChange={(region) => setStorage({ ...storage, region })}
                options={option.regions.map((r) => ({ value: r, label: r }))}
              />
            </div>
            <div className="flex flex-col" style={{ gap: 7 }}>
              <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Raw telemetry retention</Label>
              <Select
                value={String(storage.retentionDays)}
                onChange={(v) => setStorage({ ...storage, retentionDays: Number(v) })}
                options={[
                  { value: "0", label: "Do not retain" },
                  { value: "90", label: "90 days" },
                  { value: "365", label: "1 year" },
                  { value: "1095", label: "3 years" },
                  { value: "3650", label: "10 years" },
                ]}
              />
            </div>
            <div className="flex flex-col" style={{ gap: 12, justifyContent: "flex-end" }}>
              <Toggle
                label="Encrypt at rest"
                checked={storage.encryptAtRest}
                disabled={!mayEditResidency || storage.mode === "none"}
                onChange={(v) => setStorage({ ...storage, encryptAtRest: v })}
              />
              <Toggle
                label="Process without writing to disk"
                checked={storage.transientOnly || storage.mode === "none"}
                disabled={!mayEditResidency || storage.mode === "none"}
                onChange={(v) => setStorage({ ...storage, transientOnly: v })}
              />
            </div>
          </div>

          {storage.mode === "none" && (
            <div style={{ marginTop: 20 }}>
              <Notice tone="warn">
                With no retention, detectors can only use the readings currently in memory. Night-flow
                baselines and RDII response curves both need history — expect materially lower recall.
              </Notice>
            </div>
          )}

          {!mayEditResidency && (
            <div style={{ marginTop: 20 }}>
              <Notice>Only the Utility Administrator role can change storage policy.</Notice>
            </div>
          )}
        </section>

        {/* ── Roles & permissions ────────────────────────────────────────── */}
        <section style={{ padding: "40px 0", borderBottom: HAIRLINE }}>
          <SectionTitle>Roles &amp; permissions</SectionTitle>
          <div style={{ marginTop: 8, maxWidth: 680, marginBottom: 24 }}>
            <Label style={{ fontSize: 12, lineHeight: "18px" }}>
              Every view checks these before rendering, and every query is filtered to the zones a role
              covers. Switch roles from the header to see the effect immediately.
            </Label>
          </div>

          <div style={{ overflowX: "auto" }} className="strata-scroll">
            <table style={{ borderCollapse: "collapse", minWidth: 640, width: "100%" }}>
              <thead>
                <tr>
                  <th style={headCell}>Permission</th>
                  {ROLES.map((r) => (
                    <th key={r.key} style={{ ...headCell, textAlign: "center" }}>{r.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERMISSION_GROUPS.map((group) => (
                  <Fragment key={group.label}>
                    <tr>
                      <td colSpan={ROLES.length + 1} style={{ padding: "18px 10px 6px 0" }}>
                        <Label style={{ fontSize: 10, letterSpacing: "0.8px", textTransform: "uppercase" }}>
                          {group.label}
                        </Label>
                      </td>
                    </tr>
                    {group.permissions.map((p) => (
                      <tr key={p}>
                        <td style={bodyCell}>{PERMISSION_LABEL[p]}</td>
                        {ROLES.map((r) => (
                          <td key={r.key} style={{ ...bodyCell, textAlign: "center" }}>
                            {can(r.key, p)
                              ? <span style={{ color: "#5BA834", fontSize: 13 }}>●</span>
                              : <span style={{ color: "var(--chip-color)", opacity: 0.4, fontSize: 13 }}>○</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </Fragment>
                ))}
                <tr>
                  <td style={{ ...bodyCell, paddingTop: 18 }}>
                    <Label style={{ fontSize: 11, color: "var(--strata-ink)" }}>Zone scope</Label>
                  </td>
                  {ROLES.map((r) => (
                    <td key={r.key} style={{ ...bodyCell, textAlign: "center", paddingTop: 18 }}>
                      <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>
                        {seesAllZones(r.key) ? `all ${PRESSURE_ZONES.length}` : `${visibleZones(r.key).length} zones`}
                      </Mono>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* ── People ─────────────────────────────────────────────────────── */}
        <section style={{ padding: "40px 0", borderBottom: HAIRLINE }}>
          <div className="flex items-center justify-between flex-wrap" style={{ gap: 12, marginBottom: 22 }}>
            <SectionTitle>People &amp; crews</SectionTitle>
            {can(role, "admin:users") && <SolidButton tone="quiet">Invite user</SolidButton>}
          </div>

          <StatRow>
            <StatTile label="Users" value={String(STAFF.length)} sub={`${ROLES.length} roles configured`} />
            <StatTile label="Crews" value={String(CREWS.length)} sub={`${CREWS.reduce((s, c) => s + c.openJobs, 0)} open jobs`} />
            <StatTile label="Zones" value={String(PRESSURE_ZONES.length)} sub="pressure districts" />
            <StatTile
              label="Connections"
              value={PRESSURE_ZONES.reduce((s, z) => s + z.connections, 0).toLocaleString()}
              sub="billed services"
            />
          </StatRow>

          <div style={{ marginTop: 28 }}>
            <DataTable
              rowKey={(c) => c.id}
              rows={CREWS}
              columns={crewColumns}
            />
          </div>
        </section>

        {/* ── Signed in ──────────────────────────────────────────────────── */}
        <section style={{ paddingTop: 40 }}>
          <SectionTitle>Session</SectionTitle>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 20, marginTop: 20 }}>
            <StatTile label="Signed in as" value={ROLE_USER[role].name} sub={ROLE_USER[role].org} />
            <StatTile label="Role" value={ROLES.find((r) => r.key === role)!.name} sub={`${ROLES.find((r) => r.key === role)!.permissions.length} permissions`} />
            <StatTile label="Tenant" value={TENANT} sub="single-tenant deployment" />
            <StatTile label="Build" value="0.1.0" sub="demo dataset, no live sources" />
          </div>
        </section>
      </div>

      {pendingMode && pendingMode !== storage.mode && (
        <ConfirmResidency
          mode={pendingMode}
          onCancel={() => setPendingMode(null)}
          onConfirm={() => {
            const opt = STORAGE_OPTIONS.find((o) => o.mode === pendingMode)!;
            setStorage({
              ...storage,
              mode: pendingMode,
              region: opt.regions[0],
              retentionDays: pendingMode === "none" ? 0 : storage.retentionDays || 1095,
              transientOnly: pendingMode === "none",
            });
            setPendingMode(null);
          }}
        />
      )}
    </div>
  );
}

const headCell: React.CSSProperties = {
  textAlign: "left", padding: "0 10px 10px 0", borderBottom: HAIRLINE, whiteSpace: "nowrap",
  fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 11, letterSpacing: "0.6px",
  textTransform: "uppercase", color: "var(--chip-color)",
};

const bodyCell: React.CSSProperties = {
  padding: "9px 10px 9px 0", fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)", whiteSpace: "nowrap",
};

const crewColumns: Column<(typeof CREWS)[number]>[] = [
  { key: "name", header: "Crew", render: (c) => <span>{c.name}</span>, sort: (c) => c.name },
  { key: "lead", header: "Lead", render: (c) => <Label style={{ fontSize: 12, color: "var(--strata-ink)" }}>{c.lead}</Label> },
  {
    key: "zones", header: "Coverage",
    render: (c) => (
      <Label style={{ fontSize: 11 }}>
        {c.zoneIds.length === PRESSURE_ZONES.length
          ? "All zones"
          : c.zoneIds.map((id) => PRESSURE_ZONES.find((z) => z.id === id)?.name).join(", ")}
      </Label>
    ),
  },
  { key: "jobs", header: "Open jobs", align: "right", render: (c) => <Mono style={{ fontSize: 11 }}>{c.openJobs}</Mono>, sort: (c) => c.openJobs },
];

function Toggle({
  label, checked, onChange, disabled,
}: {
  label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <label
      className="flex items-center justify-between"
      style={{ gap: 12, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.55 : 1 }}
    >
      <Label style={{ fontSize: 12, color: "var(--strata-ink)" }}>{label}</Label>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => !disabled && onChange(!checked)}
        style={{
          width: 34, height: 18, borderRadius: 9, flexShrink: 0, position: "relative",
          background: checked ? "var(--chip-active-bg)" : "var(--chrome-bg)",
          border: HAIRLINE, transition: "background 160ms",
        }}
      >
        <span
          style={{
            position: "absolute", top: 2, left: checked ? 17 : 2,
            width: 12, height: 12, borderRadius: "50%",
            background: checked ? "var(--chip-active-color)" : "var(--chip-color-strong)",
            transition: "left 160ms",
          }}
        />
      </button>
    </label>
  );
}

function ConfirmResidency({
  mode, onConfirm, onCancel,
}: {
  mode: StorageMode; onConfirm: () => void; onCancel: () => void;
}) {
  const opt = STORAGE_OPTIONS.find((o) => o.mode === mode)!;
  return (
    <div
      onClick={onCancel}
      style={{
        position: "fixed", inset: 0, zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center",
        padding: 24, background: "rgba(0,0,0,0.35)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--strata-bg)", borderRadius: 10, border: HAIRLINE, padding: 26,
          width: "min(460px, 92vw)", boxShadow: "0 20px 60px rgba(0,0,0,0.3)",
        }}
      >
        <SectionTitle>Switch to {opt.name.toLowerCase()} storage?</SectionTitle>
        <div style={{ marginTop: 10, marginBottom: 18 }}>
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>{opt.blurb}</Label>
        </div>
        <Notice tone="warn">
          Changing residency re-points every ingestion pipeline. In a live tenant this triggers a
          migration window and the detectors run on partial history until backfill completes.
        </Notice>
        <div className="flex items-center justify-end" style={{ gap: 12, marginTop: 22 }}>
          <SolidButton tone="quiet" onClick={onCancel}>Cancel</SolidButton>
          <SolidButton onClick={onConfirm}>Switch</SolidButton>
        </div>
      </div>
    </div>
  );
}
