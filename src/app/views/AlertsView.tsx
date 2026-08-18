// Triage queue. One list for detector findings and customer reports, with a
// detail pane that shows why a model scored something the way it did and what
// the next workflow step is.

import { useMemo, useState, useRef, useEffect } from "react";
import { ChevronDown, Lock } from "lucide-react";
import {
  CREWS, STATUS_LABEL, STATUS_ORDER, actionLabel, isOpen, isOverdue,
  slaHoursRemaining, suggestedCrew, summarise, getUserName, type Alert, type AlertStatus,
} from "../lib/alerts";
import { DETECTORS } from "../lib/anomaly";
import { PRESSURE_ZONES } from "../lib/austin";
import { METERS_BY_ID, type Meter } from "../lib/network";
import { isolationForMeter } from "../lib/isolation";
import { SEVERITY_LEVELS, bandColor, severityByKey, severityRank, type SeverityKey } from "../lib/severity";
import { can, filterAlerts } from "../lib/rbac";
import { dateTime, gpd } from "../lib/format";
import { useApp } from "../state/AppState";
import { useViewport } from "../App";
import {
  DataTable, FONT_LABEL, HAIRLINE, InfoButton, Label, Modal, Mono, Notice, PageHeader, SectionTitle,
  SegmentedToggle, SeverityBadge, SolidButton, StatRow, StatTile, Tag, TextButton, WeightBar,
  type Column,
} from "../components/strata/Primitives";

type StatusFilter = "open" | "all" | AlertStatus;

export function AlertsView() {
  const { role, scope, alerts, selectedAlertId, selectAlert, alertsStatusFilter: statusFilter, setAlertsStatusFilter: setStatusFilter } = useApp();
  const viewport = useViewport();
  const scoped = useMemo(() => filterAlerts(scope, alerts), [scope, alerts]);
  const [severityFilter, setSeverityFilter] = useState<SeverityKey | "all">("all");
  const [zoneFilter, setZoneFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [logging, setLogging] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scoped.filter((a) => {
      if (statusFilter === "open" && !isOpen(a)) return false;
      if (statusFilter !== "open" && statusFilter !== "all" && a.status !== statusFilter) return false;
      if (severityFilter !== "all" && a.severity !== severityFilter) return false;
      if (zoneFilter !== "all" && a.zoneId !== zoneFilter) return false;
      if (q) {
        const meter = a.meterId ? METERS_BY_ID[a.meterId] : null;
        const assigneeName = getUserName(a.assigneeId) ?? "";
        const hay = `${a.ref} ${a.title} ${meter?.tag ?? ""} ${meter?.name ?? ""} ${assigneeName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [scoped, statusFilter, severityFilter, zoneFilter, query]);

  const counts = summarise(scoped);
  const selected = scoped.find((a) => a.id === selectedAlertId) ?? null;
  const wide = viewport === "desktop";

  const columns: Column<Alert>[] = [
    {
      key: "sev", header: "Sev", width: "58px",
      sort: (a) => severityRank(a.severity),
      render: (a) => (
        <span
          title={severityByKey(a.severity).label}
          style={{
            display: "inline-block", width: 9, height: 9, borderRadius: "50%",
            background: severityByKey(a.severity).color,
          }}
        />
      ),
    },
    {
      key: "ref", header: "Ref", width: "92px",
      sort: (a) => a.ref,
      render: (a) => <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>{a.ref}</Mono>,
    },
    {
      key: "title", header: "Issue",
      sort: (a) => a.title,
      render: (a) => (
        <div className="flex flex-col" style={{ gap: 3, minWidth: 0 }}>
          <span style={{ color: "var(--strata-ink)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {a.title}
          </span>
          <span style={{ fontSize: 11, color: "var(--chip-color)" }}>
            {a.source === "customer" ? "Customer report" : DETECTORS[a.detector!].name}
            {" · "}
            {PRESSURE_ZONES.find((z) => z.id === a.zoneId)?.name}
          </span>
        </div>
      ),
    },
    {
      key: "score", header: "Score", width: "70px", align: "right",
      sort: (a) => a.score,
      render: (a) => <Mono style={{ color: bandColor(a.score) }}>{a.score.toFixed(1)}</Mono>,
    },
    {
      key: "impact", header: "Est. loss", width: "104px", align: "right",
      sort: (a) => a.impactGpd,
      render: (a) => <Mono style={{ fontSize: 11 }}>{a.impactGpd > 0 ? gpd(a.impactGpd) : "—"}</Mono>,
    },
    {
      key: "status", header: "Status", width: "108px",
      sort: (a) => STATUS_ORDER.indexOf(a.status),
      render: (a) => <StatusChip status={a.status} />,
    },
    {
      key: "sla", header: "SLA", width: "92px", align: "right",
      sort: (a) => a.dueAt.getTime(),
      render: (a) => {
        if (!isOpen(a)) return <Label style={{ fontSize: 11 }}>—</Label>;
        const over = isOverdue(a);
        const h = slaHoursRemaining(a);
        return (
          <Mono style={{ fontSize: 11, color: over ? "#D6342A" : Math.abs(h) < 12 ? "#F0A02E" : "var(--chip-color)" }}>
            {over ? `${Math.round(-h)}h over` : `${Math.round(h)}h`}
          </Mono>
        );
      },
    },
    {
      key: "assignee", header: "Assigned", width: "126px",
      sort: (a) => getUserName(a.assigneeId) ?? "zzz",
      render: (a) => (
        <Label style={{ fontSize: 11, color: a.assigneeId ? "var(--strata-ink)" : "var(--chip-color)" }}>
          {getUserName(a.assigneeId) ?? "Unassigned"}
        </Label>
      ),
    },
  ];

  return (
    <div style={{ padding: "0 0 40px" }}>
      <PageHeader
        title="Alert Triage"
        subtitle="Detector findings and customer reports in one queue, ranked by score and time to SLA."
        right={
          <div className="flex items-center" style={{ gap: 10 }}>
            {can(role, "data:export") && (
              <TextButton onClick={() => exportCsv(filtered)}>Export CSV</TextButton>
            )}
            <SolidButton onClick={() => setLogging(true)}>Log report</SolidButton>
          </div>
        }
      />

      <div style={{ padding: "0 28px" }}>
        <div style={{ paddingBottom: 32, borderBottom: HAIRLINE }}>
          <StatRow>
            <StatTile label="Open" value={String(counts.open)} sub={`${counts.total} total`} />
            <StatTile label="Past SLA" value={String(counts.overdue)} score={counts.overdue > 0 ? 8 : 0} sub="needs escalation" />
            <StatTile label="Critical" value={String(counts.bySeverity.critical)} score={counts.bySeverity.critical > 0 ? 9.5 : 0} sub="open" />
            <StatTile label="High" value={String(counts.bySeverity.high)} score={6.8} sub="open" />
            <StatTile label="Recoverable" value={gpd(counts.openImpactGpd)} sub="across open findings" />
            <StatTile label="Customer" value={String(counts.bySource.customer)} sub="reported issues" />
          </StatRow>
        </div>

        {/* Filters */}
        <div className="flex items-center flex-wrap" style={{ gap: 10, padding: "22px 0" }}>

          <Select
            value={severityFilter}
            onChange={(v) => setSeverityFilter(v as SeverityKey | "all")}
            options={[{ value: "all", label: "All severities" }, ...[...SEVERITY_LEVELS].reverse().map((s) => ({ value: s.key, label: s.label }))]}
          />
          <Select
            value={zoneFilter}
            onChange={setZoneFilter}
            options={[{ value: "all", label: "All zones" }, ...PRESSURE_ZONES.map((z) => ({ value: z.id, label: z.name }))]}
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search ref, meter, assignee…"
            style={{
              flex: "1 1 180px", minWidth: 160, padding: "7px 10px", borderRadius: 4,
              background: "var(--chrome-bg)", border: HAIRLINE, color: "var(--strata-ink)",
              fontFamily: "Geist, sans-serif", fontSize: 13, outline: "none",
            }}
          />
          <Label style={{ fontSize: 11 }}>{filtered.length} shown</Label>
        </div>

        <div className="flex" style={{ gap: 24, alignItems: "flex-start" }}>
          <div style={{ flex: "0 0 200px", display: "flex", flexDirection: "column", gap: 4 }}>
            <Label style={{ fontSize: 11, padding: "0 12px 8px", color: "var(--chip-color)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Queues</Label>
            <QueueButton active={statusFilter === "open"} onClick={() => setStatusFilter("open")} count={counts.open}>Open</QueueButton>
            <QueueButton active={statusFilter === "new"} onClick={() => setStatusFilter("new")} count={counts.byStatus["new"]}>New</QueueButton>
            <QueueButton active={statusFilter === "triaged"} onClick={() => setStatusFilter("triaged")} count={counts.byStatus["triaged"]}>Triaged</QueueButton>
            <QueueButton active={statusFilter === "assigned"} onClick={() => setStatusFilter("assigned")} count={counts.byStatus["assigned"]}>Assigned</QueueButton>
            <QueueButton active={statusFilter === "in-progress"} onClick={() => setStatusFilter("in-progress")} count={counts.byStatus["in-progress"]}>In progress</QueueButton>
            <QueueButton active={statusFilter === "resolved"} onClick={() => setStatusFilter("resolved")} count={counts.byStatus["resolved"]}>Resolved</QueueButton>
            <QueueButton active={statusFilter === "dismissed"} onClick={() => setStatusFilter("dismissed")} count={counts.byStatus["dismissed"]}>Dismissed</QueueButton>
            <QueueButton active={statusFilter === "all"} onClick={() => setStatusFilter("all")} count={counts.total}>All alerts</QueueButton>
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            <DataTable
              columns={columns}
              rows={filtered}
              rowKey={(a) => a.id}
              selectedKey={selectedAlertId ?? undefined}
              onRowClick={(a) => selectAlert(a.id)}
              empty="No alerts match these filters."
            />
          </div>

        </div>
      </div>

      {selected && (
        <Modal title="" onClose={() => selectAlert(null)} width="min(1080px, 96vw)">
          <div style={{ marginTop: -20 }}>
            <AlertDetail alert={selected} onClose={() => selectAlert(null)} />
          </div>
        </Modal>
      )}

      {logging && <LogReportModal onClose={() => setLogging(false)} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function StatusChip({ status }: { status: AlertStatus }) {
  const tone =
    status === "resolved" ? "#5BA834"
    : status === "dismissed" ? undefined
    : status === "in-progress" ? "#94C13D"
    : status === "assigned" ? "#E0C53C"
    : status === "triaged" ? "#F0A02E"
    : "#E8662A";
  return <Tag tone={tone}>{STATUS_LABEL[status]}</Tag>;
}

function AlertDetail({ alert, onClose, hideHeading }: { alert: Alert; onClose: () => void; hideHeading?: boolean }) {
  const { role, alerts, advanceAlert, setAlertStatus, assignAlert, addNote, crmUsers, crmOrgs, updateAlertCrm } = useApp();
  const [note, setNote] = useState("");
  const meter = alert.meterId ? METERS_BY_ID[alert.meterId] : undefined;
  const zone = PRESSURE_ZONES.find((z) => z.id === alert.zoneId);
  const canAct = can(role, "alert:triage");
  const canAssign = can(role, "alert:assign");
  const canDismiss = can(role, "alert:dismiss");
  const suggestion = suggestedCrew(alert);

  return (
    <div className="flex flex-col" style={{ gap: 28 }}>
      {!hideHeading && (
        <div className="flex flex-col" style={{ gap: 8 }}>
          <div className="flex items-center" style={{ gap: 8 }}>
            <span style={{ fontFamily: FONT_LABEL, fontSize: 13, color: "var(--chip-color)", textDecoration: "underline", cursor: "pointer" }} onClick={onClose}>Alerts</span>
            <span style={{ fontFamily: FONT_LABEL, fontSize: 13, color: "var(--chip-color)" }}>/</span>
            <span style={{ fontFamily: FONT_LABEL, fontSize: 13, color: "var(--strata-ink)", fontWeight: 600 }}>{alert.ref}</span>
          </div>
          <div style={{ fontFamily: "Geist, sans-serif", fontSize: 26, fontWeight: 400, color: "var(--strata-ink)", lineHeight: "34px", display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
            <span>{alert.title}</span>
            <button
              onClick={onClose}
              style={{ fontSize: 24, color: "var(--chip-color)", background: "transparent", border: "none", cursor: "pointer", padding: "0 8px" }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 48, alignItems: "flex-start" }}>
        
        {/* Left Column - Main */}
        <div style={{ flex: "1 1 500px", display: "flex", flexDirection: "column", gap: 36 }}>
          
          <div className="flex flex-col" style={{ gap: 16 }}>
            <Label style={{ fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>Description</Label>
            <div style={{ background: "var(--chrome-bg)", border: HAIRLINE, borderRadius: 6, padding: 18 }}>
              {alert.source === "customer" ? (
                <div style={{ fontFamily: "Geist, sans-serif", fontSize: 14, color: "var(--strata-ink)", lineHeight: "22px" }}>
                  {alert.title || "No description provided."}
                </div>
              ) : (
                <div className="flex flex-col" style={{ gap: 16 }}>
                  <Label style={{ fontSize: 12, color: "var(--strata-ink)" }}>Model evidence</Label>
                  <div className="flex flex-col" style={{ gap: 14 }}>
                    {alert.features.map((f) => (
                      <div key={f.label} className="flex flex-col" style={{ gap: 6 }}>
                        <div className="flex items-baseline justify-between" style={{ gap: 10 }}>
                          <Label style={{ fontSize: 12, color: "var(--strata-ink)" }}>{f.label}</Label>
                          <Mono style={{ fontSize: 12, color: "var(--chip-color)" }}>{f.value}</Mono>
                        </div>
                        <WeightBar weight={f.weight} color={bandColor(f.weight * 10)} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {meter && (
            <div className="flex flex-col" style={{ gap: 12 }}>
              <Label style={{ fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>Asset Details</Label>
              <div className="grid grid-cols-2" style={{ gap: "12px 24px", background: "var(--chrome-bg)", border: HAIRLINE, borderRadius: 6, padding: 18 }}>
                <KeyValue k="Meter" v={`${meter.tag} · ${meter.name}`} />
                <KeyValue k="Type" v={`${meter.kind.replace("-", " ")} · ${meter.diameterIn}"`} />
                <KeyValue k="Zone" v={`${zone?.name} · ${zone?.nominalPsi} PSI`} />
                <KeyValue k="Connections" v={meter.connections.toLocaleString()} />
              </div>
            </div>
          )}

          {meter && <ShutdownPlan meter={meter} />}

          {/* Activity / Comments */}
          <div className="flex flex-col" style={{ gap: 20 }}>
            <Label style={{ fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>Activity</Label>
            
            <div className="flex flex-col" style={{ gap: 24 }}>
              {[...alert.activity].reverse().map((e, i) => (
                <div key={i} className="flex items-start" style={{ gap: 14 }}>
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: "var(--chrome-bg)", border: HAIRLINE, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--chip-color)", fontFamily: FONT_LABEL, fontSize: 12, flexShrink: 0 }}>
                    {e.actor.charAt(0)}
                  </div>
                  <div className="flex flex-col" style={{ gap: 6, minWidth: 0, marginTop: 2 }}>
                    <div className="flex items-baseline" style={{ gap: 10 }}>
                      <span style={{ fontFamily: "Geist, sans-serif", fontSize: 13, fontWeight: 500, color: "var(--strata-ink)" }}>{e.actor}</span>
                      <span style={{ fontFamily: "Geist, sans-serif", fontSize: 12, color: "var(--chip-color)" }}>{dateTime(e.at)}</span>
                      {e.isInternal && (
                        <span className="flex items-center" style={{ gap: 4, background: "#E0C53C30", color: "#B59E27", padding: "2px 6px", borderRadius: 12, fontSize: 10, fontWeight: 600, textTransform: "uppercase" }}>
                          <Lock size={10} /> Internal
                        </span>
                      )}
                    </div>
                    <span style={{ fontFamily: "Geist, sans-serif", fontSize: 14, lineHeight: "20px", color: e.isInternal ? "#8A781D" : "var(--strata-ink)" }}>
                      {e.text}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {canAct && (
              <div className="flex items-start" style={{ gap: 14, marginTop: 12 }}>
                <div style={{ width: 32, height: 32, borderRadius: "50%", background: "var(--strata-ink)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--strata-bg)", fontFamily: FONT_LABEL, fontSize: 12, flexShrink: 0 }}>
                  ME
                </div>
                <form
                  onSubmit={(e) => { e.preventDefault(); if (note.trim()) { addNote(alert.id, note.trim(), false); setNote(""); } }}
                  className="flex flex-col"
                  style={{ flex: 1, gap: 12 }}
                >
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Add a comment..."
                    rows={2}
                    style={{
                      width: "100%", padding: "12px 14px", borderRadius: 6,
                      background: "var(--chrome-bg)", border: HAIRLINE, color: "var(--strata-ink)",
                      fontFamily: "Geist, sans-serif", fontSize: 14, outline: "none", resize: "vertical"
                    }}
                  />
                  <div className="flex justify-end gap-2">
                    <SolidButton 
                      tone="quiet" 
                      disabled={!note.trim()} 
                      onClick={() => { if (note.trim()) { addNote(alert.id, note.trim(), true); setNote(""); } }}
                    >
                      <Lock size={14} style={{ marginRight: 6 }} /> Add Internal Note
                    </SolidButton>
                    <SolidButton disabled={!note.trim()}>Save Note</SolidButton>
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>

        {/* Right Column - Sidebar */}
        <div style={{ flex: "0 0 280px", display: "flex", flexDirection: "column", gap: 28 }}>
          
          <div className="flex flex-col" style={{ gap: 10 }}>
            <Label style={{ fontSize: 12, fontWeight: 500, color: "var(--chip-color)" }}>Status</Label>
            <div className="flex flex-col" style={{ gap: 8, alignItems: "flex-start" }}>
              <StatusChip status={alert.status} />
              {canAct && isOpen(alert) && (
                <div className="flex items-center gap-2 mt-1">
                  <SolidButton tone="quiet" onClick={() => advanceAlert(alert.id)}>{actionLabel(alert.status)}</SolidButton>
                  {canDismiss && (
                    <SolidButton tone="quiet" onClick={() => setAlertStatus(alert.id, "dismissed", "Dismissed as a false positive.")}>Dismiss</SolidButton>
                  )}
                </div>
              )}
              {!isOpen(alert) && canAct && (
                <SolidButton tone="quiet" onClick={() => setAlertStatus(alert.id, "triaged", "Reopened.")}>Reopen</SolidButton>
              )}
            </div>
            {!canAct && <Notice>Read-only access.</Notice>}
          </div>

          <div className="flex flex-col" style={{ gap: 10 }}>
            <Label style={{ fontSize: 12, fontWeight: 500, color: "var(--chip-color)" }}>Assignee</Label>
            <div className="flex items-center" style={{ gap: 10 }}>
              <div style={{ width: 28, height: 28, borderRadius: "50%", background: alert.assigneeId ? "var(--strata-ink)" : "var(--chrome-bg)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--strata-bg)", fontSize: 11 }}>
                {alert.assigneeId ? (getUserName(alert.assigneeId)?.charAt(0) ?? "?") : "?"}
              </div>
              {canAssign && isOpen(alert) ? (
                <Select
                  value={alert.assigneeId ?? ""}
                  onChange={(uId) => assignAlert(alert.id, uId, "Selected")}
                  options={[{ value: "", label: "Unassigned" }, ...crmUsers.map((u) => ({ value: u.id, label: `${u.name} — ${u.roleTitle}` }))]}
                />
              ) : (
                <span style={{ fontSize: 14, color: "var(--strata-ink)" }}>{getUserName(alert.assigneeId) ?? "Unassigned"}</span>
              )}
            </div>
            {canAssign && isOpen(alert) && !alert.assigneeId && (
              <div style={{ marginTop: 2 }}>
                <TextButton onClick={() => {
                  const leadId = crmUsers.find(u => u.name === suggestion.lead)?.id;
                  if (leadId) assignAlert(alert.id, leadId, suggestion.name);
                }}>
                  Assign to {suggestion.name} ({suggestion.lead})
                </TextButton>
              </div>
            )}
          </div>

          <div className="flex flex-col" style={{ gap: 10 }}>
            <Label style={{ fontSize: 12, fontWeight: 500, color: "var(--chip-color)" }}>Reporter</Label>
            {canAssign && isOpen(alert) ? (
              <Select
                value={alert.reporterId ?? ""}
                onChange={(uId) => updateAlertCrm(alert.id, { reporterId: uId })}
                options={[{ value: "", label: "Unknown / System" }, ...crmUsers.map((u) => ({ value: u.id, label: u.name }))]}
              />
            ) : (
              <span style={{ fontSize: 14, color: "var(--strata-ink)" }}>{getUserName(alert.reporterId) ?? "System"}</span>
            )}
          </div>

          <div className="flex flex-col" style={{ gap: 10 }}>
            <Label style={{ fontSize: 12, fontWeight: 500, color: "var(--chip-color)" }}>Organization</Label>
            {canAssign && isOpen(alert) ? (
              <Select
                value={alert.organizationId ?? ""}
                onChange={(orgId) => updateAlertCrm(alert.id, { organizationId: orgId })}
                options={[{ value: "", label: "None" }, ...crmOrgs.map((o) => ({ value: o.id, label: o.name }))]}
              />
            ) : (
              <span style={{ fontSize: 14, color: "var(--strata-ink)" }}>
                {crmOrgs.find(o => o.id === alert.organizationId)?.name ?? "None"}
              </span>
            )}
          </div>

          <div className="flex flex-col" style={{ gap: 10 }}>
            <Label style={{ fontSize: 12, fontWeight: 500, color: "var(--chip-color)" }}>Participants</Label>
            {canAssign && isOpen(alert) ? (
              <Select
                value=""
                onChange={(uId) => {
                  if (uId && !alert.participantIds?.includes(uId)) {
                    updateAlertCrm(alert.id, { participantIds: [...(alert.participantIds ?? []), uId] });
                  }
                }}
                options={[{ value: "", label: "Add participant..." }, ...crmUsers.map((u) => ({ value: u.id, label: u.name }))]}
              />
            ) : null}
            {alert.participantIds && alert.participantIds.length > 0 ? (
              <div className="flex flex-wrap" style={{ gap: 4 }}>
                {alert.participantIds.map(uId => (
                  <span key={uId} style={{ background: "var(--chrome-bg)", padding: "2px 8px", borderRadius: 12, fontSize: 11, color: "var(--strata-ink)" }}>
                    {getUserName(uId)}
                  </span>
                ))}
              </div>
            ) : (
              !canAssign && <span style={{ fontSize: 14, color: "var(--chip-color)" }}>None</span>
            )}
          </div>

          <div style={{ height: 1, background: "var(--hairline)", margin: "4px 0" }} />

          <div className="flex flex-col" style={{ gap: 14 }}>
            <KeyValue k="Severity" v={severityByKey(alert.severity).label} />
            <KeyValue k="Risk score" v={alert.score.toFixed(1)} />
            <KeyValue k="Confidence" v={`${Math.round(alert.confidence * 100)}%`} />
            <KeyValue k="Est. loss" v={alert.impactGpd > 0 ? gpd(alert.impactGpd) : "—"} />
            <KeyValue 
              k="SLA" 
              v={isOpen(alert) ? (isOverdue(alert) ? `${Math.round(-slaHoursRemaining(alert))}h over` : `${Math.round(slaHoursRemaining(alert))}h left`) : "Closed"} 
            />
          </div>

        </div>
      </div>
    </div>
  );
}

/**
 * What it takes to work on this district: which valves to close, and who loses
 * supply while they are shut. The leak search area says where to look; this is
 * the question the crew asks next, and it is the one that decides whether the
 * job needs a night shift and a customer notification.
 */
function ShutdownPlan({ meter }: { meter: Meter }) {
  const plan = useMemo(() => isolationForMeter(meter), [meter]);
  if (!plan) return null;

  return (
    <div className="flex flex-col" style={{ gap: 12 }}>
      <div className="flex items-center" style={{ gap: 9 }}>
        <Label style={{ fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>Shutdown plan</Label>
        <InfoButton tip="Valves at each end of the main are closed, then the network is re-checked for what can still reach a treatment plant. Connectivity only — this says who is cut off, not what the pressure does at the ones still connected." />
      </div>

      <div
        className="flex flex-col"
        style={{ gap: 14, background: "var(--chrome-bg)", border: HAIRLINE, borderRadius: 6, padding: 18 }}
      >
        <div className="grid grid-cols-2" style={{ gap: "12px 24px" }}>
          <KeyValue k="Valves to close" v={plan.valves.map((v) => v.id).join(", ") || "—"} />
          <KeyValue k="Main out of service" v={`${Math.round(plan.isolatedLengthFt).toLocaleString()} ft`} />
          <KeyValue
            k="Customers affected"
            v={plan.hasRedundantFeed ? "None — fed from another direction" : plan.customersAffected.toLocaleString()}
          />
          <KeyValue k="Meters going blind" v={plan.metersAffected.length ? plan.metersAffected.map((m) => m.tag).join(", ") : "None"} />
        </div>

        {plan.hasRedundantFeed ? (
          <Notice>
            The grid can feed round this closure, so the repair can be scheduled in normal hours
            without a customer notification.
          </Notice>
        ) : (
          <Notice tone="warn">
            {plan.customersAffected.toLocaleString()} connections lose supply for the duration.
            This needs a planned outage notice, and probably a night shift.
          </Notice>
        )}

        {plan.staleValves.length > 0 && (
          <Notice tone="error">
            {plan.staleValves.length === 1 ? "A valve on this main has" : `${plan.staleValves.length} valves on this main have`}{" "}
            not been exercised in over five years ({plan.staleValves.map((v) => `${v.id}, last ${v.lastExercisedYear}`).join("; ")}).
            Exercise before relying on {plan.staleValves.length === 1 ? "it" : "them"} — a valve that
            will not close turns this into a much larger shutdown.
          </Notice>
        )}
      </div>
    </div>
  );
}

function KeyValue({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between" style={{ gap: 12 }}>
      <Label style={{ fontSize: 11 }}>{k}</Label>
      <span style={{ fontFamily: "Geist, sans-serif", fontSize: 13, color: "var(--strata-ink)", textAlign: "right", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
        {v}
      </span>
    </div>
  );
}

export function Select({
  value, onChange, options,
}: {
  value: string; onChange: (v: string) => void; options: { value: string; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const selectedLabel = options.find((o) => o.value === value)?.label ?? value;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen(!open)}
        type="button"
        style={{
          width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "7px 10px", borderRadius: 4, background: "var(--chrome-bg)", border: HAIRLINE,
          color: "var(--strata-ink)", fontFamily: "Geist, sans-serif", fontSize: 13, outline: "none", cursor: "pointer",
          textAlign: "left", minWidth: 140,
        }}
      >
        <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {selectedLabel}
        </span>
        <ChevronDown size={14} style={{ color: "var(--chip-color)", marginLeft: 8, flexShrink: 0 }} />
      </button>

      {open && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, marginTop: 4,
          background: "var(--strata-bg)", border: HAIRLINE, borderRadius: 6,
          boxShadow: "0 4px 12px rgba(0,0,0,0.15)", zIndex: 100,
          maxHeight: 250, overflowY: "auto", padding: 4,
        }}>
          {options.map((o) => {
            const active = o.value === value;
            return (
              <div
                key={o.value}
                onClick={() => { onChange(o.value); setOpen(false); }}
                style={{
                  padding: "8px 10px", borderRadius: 4, cursor: "pointer",
                  background: active ? "var(--chrome-bg)" : "transparent",
                  color: "var(--strata-ink)", fontFamily: "Geist, sans-serif", fontSize: 13,
                }}
                onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = "var(--chrome-bg)"; }}
                onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = "transparent"; }}
              >
                {o.label}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LogReportModal({ onClose }: { onClose: () => void }) {
  const { addAlert, selectAlert } = useApp();
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState<SeverityKey>("moderate");
  const [zoneId, setZoneId] = useState(PRESSURE_ZONES[0].id);
  const [detail, setDetail] = useState("");

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "9px 11px", borderRadius: 4, background: "var(--chrome-bg)",
    border: HAIRLINE, color: "var(--strata-ink)", fontFamily: "Geist, sans-serif", fontSize: 14, outline: "none",
  };

  return (
    <Modal
      title="Log a customer report"
      subtitle="Goes into the same queue as detector findings, so dispatch works one list."
      onClose={onClose}
      width="min(540px, 92vw)"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          const id = addAlert({ title: title.trim(), severity, zoneId, detail: detail.trim() });
          selectAlert(id);
          onClose();
        }}
        className="flex flex-col"
        style={{ gap: 18 }}
      >
        <Field label="What was reported">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Water pooling in street" style={inputStyle} autoFocus />
        </Field>
        <div className="flex" style={{ gap: 14, flexWrap: "wrap" }}>
          <Field label="Severity">
            <Select
              value={severity}
              onChange={(v) => setSeverity(v as SeverityKey)}
              options={[...SEVERITY_LEVELS].reverse().map((s) => ({ value: s.key, label: `${s.label} — ${s.slaHours}h SLA` }))}
            />
          </Field>
          <Field label="Pressure zone">
            <Select value={zoneId} onChange={setZoneId} options={PRESSURE_ZONES.map((z) => ({ value: z.id, label: z.name }))} />
          </Field>
        </div>
        <Field label="Detail">
          <textarea
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            rows={3}
            placeholder="What the caller described, plus anything useful for the crew."
            style={{ ...inputStyle, resize: "vertical", lineHeight: "19px" }}
          />
        </Field>
        <div className="flex items-center justify-end" style={{ gap: 10 }}>
          <TextButton onClick={onClose}>Cancel</TextButton>
          <SolidButton disabled={!title.trim()}>Create ticket</SolidButton>
        </div>
      </form>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col" style={{ gap: 6, flex: 1, minWidth: 160 }}>
      <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>{label}</Label>
      {children}
    </label>
  );
}

function exportCsv(alerts: Alert[]) {
  const head = ["ref", "title", "source", "detector", "meter", "zone", "severity", "score", "confidence", "status", "assignee", "work_order", "opened", "due", "impact_gpd"];
  const rows = alerts.map((a) => [
    a.ref, `"${a.title.replace(/"/g, '""')}"`, a.source, a.detector ?? "",
    a.meterId ? METERS_BY_ID[a.meterId].tag : "",
    PRESSURE_ZONES.find((z) => z.id === a.zoneId)?.name ?? "",
    a.severity, a.score, a.confidence, a.status,
    getUserName(a.assigneeId) ?? "",
    a.workOrder ?? "",
    a.openedAt.toISOString(), a.dueAt.toISOString(), a.impactGpd,
  ].join(","));
  const blob = new Blob([[head.join(","), ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `waterline-alerts-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function QueueButton({ active, onClick, count, children }: { active: boolean; onClick: () => void; count?: number; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "8px 12px", borderRadius: 6, border: "none", cursor: "pointer",
        background: active ? "var(--chrome-bg)" : "transparent",
        color: active ? "var(--strata-ink)" : "var(--chip-color)",
        fontFamily: "Geist, sans-serif", fontSize: 14, fontWeight: active ? 500 : 400,
        textAlign: "left", transition: "all 0.15s ease",
      }}
      onMouseOver={(e) => { if (!active) e.currentTarget.style.background = "var(--chrome-bg)"; }}
      onMouseOut={(e) => { if (!active) e.currentTarget.style.background = "transparent"; }}
    >
      {children}
      {count !== undefined && (
        <span style={{ 
          background: active ? "var(--strata-ink)" : "var(--hairline)", 
          color: active ? "var(--strata-bg)" : "var(--strata-ink)", 
          padding: "2px 6px", borderRadius: 10, fontSize: 11, fontFamily: FONT_LABEL 
        }}>
          {count}
        </span>
      )}
    </button>
  );
}
