// ─────────────────────────────────────────────────────────────────────────────
// Alerts, triage and work orders.
//
// Detector findings become alerts; alerts get triaged, assigned to a crew, and
// closed out as work orders. Customer-reported issues land in the same queue so
// dispatch has one list to work rather than two.
//
// State lives in memory for the demo — see AlertStore in state/alerts.tsx.
// ─────────────────────────────────────────────────────────────────────────────

import { runDetectors, type DetectorId, type Feature, type Finding } from "./anomaly";
import { DEFAULT_DETECTOR_CONFIG, type DetectorConfig } from "./detectorConfig";
import { TODAY, addDays } from "./flow";
import { SEED_USERS, SEED_ORGANIZATIONS } from "./crm";
import { METERS_BY_ID, type Meter } from "./network";
import { PRESSURE_ZONES } from "./austin";
import { severityByKey, severityFor, type SeverityKey } from "./severity";
import { noise, rng } from "./rand";

export type AlertStatus = "new" | "triaged" | "assigned" | "in-progress" | "resolved" | "dismissed";
export type AlertSource = "detector" | "customer" | "scada";

export const STATUS_ORDER: AlertStatus[] = ["new", "triaged", "assigned", "in-progress", "resolved", "dismissed"];

export const STATUS_LABEL: Record<AlertStatus, string> = {
  new: "New",
  triaged: "Triaged",
  assigned: "Assigned",
  "in-progress": "In Progress",
  resolved: "Resolved",
  dismissed: "Dismissed",
};

/** Statuses that still need somebody to do something. */
export const OPEN_STATUSES: AlertStatus[] = ["new", "triaged", "assigned", "in-progress"];

export interface ActivityEntry {
  at: Date;
  actor: string;
  text: string;
  isInternal?: boolean;
}

export interface Alert {
  id: string;
  /** Ticket number operators actually say out loud. */
  ref: string;
  source: AlertSource;
  detector?: DetectorId;
  meterId?: string;
  zoneId: string;
  title: string;
  severity: SeverityKey;
  score: number;
  confidence: number;
  status: AlertStatus;
  openedAt: Date;
  /** severity SLA applied to openedAt. */
  dueAt: Date;
  assigneeId?: string;
  reporterId?: string;
  participantIds?: string[];
  organizationId?: string;
  crew?: string;
  workOrder?: string;
  features: Feature[];
  impactGpd: number;
  activity: ActivityEntry[];
  /** Detector tuning in force when this was raised — blank for manual reports. */
  configVersion?: string;
}

export interface Crew {
  id: string;
  name: string;
  lead: string;
  /** Zones this crew covers. */
  zoneIds: string[];
  openJobs: number;
}

export const CREWS: Crew[] = [
  { id: "c-1", name: "Field Ops North", lead: "R. Delgado",  zoneIds: ["z-fn", "z-nc", "z-nw"], openJobs: 4 },
  { id: "c-2", name: "Field Ops Central", lead: "T. Okafor", zoneIds: ["z-cen", "z-e"], openJobs: 6 },
  { id: "c-3", name: "Field Ops South", lead: "M. S. Reyes", zoneIds: ["z-sc", "z-sw", "z-se"], openJobs: 3 },
  { id: "c-4", name: "Collection Systems", lead: "J. Whitfield", zoneIds: PRESSURE_ZONES.map((z) => z.id), openJobs: 5 },
  { id: "c-5", name: "Meter Services", lead: "A. Lindqvist", zoneIds: PRESSURE_ZONES.map((z) => z.id), openJobs: 2 },
];

export const STAFF = [
  "R. Delgado", "T. Okafor", "M. S. Reyes", "J. Whitfield", "A. Lindqvist",
  "P. Nakamura", "D. Villarreal", "C. Boateng",
];

/** Crew that would normally take this kind of work in this zone. */
export function suggestedCrew(alert: Alert): Crew {
  if (alert.detector === "SENSOR-QA") return CREWS[4];
  if (alert.detector === "INFLOW-RDII") return CREWS[3];
  return CREWS.find((c) => c.zoneIds.includes(alert.zoneId) && c.id !== "c-4" && c.id !== "c-5") ?? CREWS[1];
}

// ─── Seeding ─────────────────────────────────────────────────────────────────

function refFor(seq: number, source: AlertSource): string {
  const prefix = source === "customer" ? "CR" : source === "scada" ? "SC" : "AN";
  return `${prefix}-${String(seq).padStart(4, "0")}`;
}

function titleFor(f: Finding, m: Meter): string {
  switch (f.detector) {
    case "LEAK-NET":
      return f.headline.startsWith("Step change")
        ? `Probable main break — ${m.tag}`
        : `Background leakage — ${m.tag}`;
    case "INFLOW-RDII":
      return `Wet-weather inflow — ${m.tag}`;
    case "SENSOR-QA":
      return `Telemetry fault — ${m.tag}`;
    default:
      return f.headline;
  }
}

/**
 * Give the board a plausible history.
 *
 * Age is measured against the ticket's own SLA rather than in absolute days: a
 * critical with a 4-hour target that was raised last week has been through the
 * whole workflow already, while a low-severity item on a 7-day target raised
 * yesterday is still sitting in the queue and perfectly on time. Seeding this
 * way is what keeps the SLA column meaningful — most open work is within
 * target, and the overdue minority is the part worth looking at.
 */
function seedStatus(f: Finding, asOf: Date, r: () => number): AlertStatus {
  const ageHours = (asOf.getTime() - f.firstSeen.getTime()) / 3600_000;
  const ratio = ageHours / severityByKey(f.severity).slaHours;
  const roll = r();

  // Nobody writes off a confirmed main break as a false positive. Dismissal is
  // what happens to a marginal signal, so it is only ever seeded below high.
  const dismissable = f.severity !== "critical" && f.severity !== "high";
  const dismissOr = (fallback: AlertStatus): AlertStatus => (dismissable ? "dismissed" : fallback);

  if (ratio > 4) {
    return roll < 0.78 ? "resolved" : roll < 0.90 ? dismissOr("resolved") : "in-progress";
  }
  if (ratio > 1.5) {
    return roll < 0.45 ? "resolved" : roll < 0.55 ? dismissOr("in-progress") : roll < 0.85 ? "in-progress" : "assigned";
  }
  if (ratio > 0.5) {
    return roll < 0.15 ? "resolved" : roll < 0.55 ? "assigned" : roll < 0.85 ? "triaged" : "new";
  }
  return roll < 0.35 ? "triaged" : "new";
}

const CUSTOMER_REPORTS = [
  { title: "Water pooling in street", severity: "high" as SeverityKey, detail: "Caller reports standing water at the kerb for three days, no rain." },
  { title: "Low pressure — whole block", severity: "moderate" as SeverityKey, detail: "Six households on the same block report weak supply since Tuesday morning." },
  { title: "Discoloured water", severity: "moderate" as SeverityKey, detail: "Brown water at first draw, clears after two minutes. Second report this week." },
  { title: "Manhole surcharging in rain", severity: "critical" as SeverityKey, detail: "Cover lifting and discharging during storms. Photographs attached." },
  { title: "Meter box flooded", severity: "low" as SeverityKey, detail: "Standing water in the meter box, meter face not readable." },
  { title: "Sewer odour at kerb", severity: "low" as SeverityKey, detail: "Persistent odour near the inlet, worse in the afternoon." },
  { title: "Continuous running noise", severity: "moderate" as SeverityKey, detail: "Customer hears running water with all fixtures closed." },
  { title: "Hydrant weeping", severity: "moderate" as SeverityKey, detail: "Slow weep from the base of the hydrant, reported by a passer-by." },
];

export function buildAlerts(
  asOf: Date = TODAY,
  config: DetectorConfig = DEFAULT_DETECTOR_CONFIG,
): Alert[] {
  const r = rng("austin-alerts-v1");
  const findings = runDetectors(asOf, config);
  const out: Alert[] = [];
  let seq = 1041;

  for (const f of findings) {
    const m = METERS_BY_ID[f.meterId];
    const status = seedStatus(f, asOf, r);
    const sev = severityByKey(f.severity);
    const openedAt = f.firstSeen;
    const alert: Alert = {
      id: `a-${out.length + 1}`,
      ref: refFor(seq++, "detector"),
      source: "detector",
      detector: f.detector,
      meterId: f.meterId,
      zoneId: m.zoneId,
      title: titleFor(f, m),
      severity: f.severity,
      score: f.score,
      confidence: f.confidence,
      status,
      openedAt,
      dueAt: new Date(openedAt.getTime() + sev.slaHours * 3600_000),
      features: f.features,
      impactGpd: f.impactGpd,
      configVersion: f.configVersion,
      activity: [
        { at: openedAt, actor: `${f.detector}`, text: f.headline },
      ],
    };

    // Backfill the activity trail implied by the seeded status.
    const steps = STATUS_ORDER.indexOf(status);
    if (steps >= 1) alert.activity.push({ at: addDays(openedAt, 1), actor: STAFF[Math.floor(r() * STAFF.length)], text: "Reviewed telemetry, confirmed signal. Queued for dispatch." });
    if (steps >= 2) {
      const crew = suggestedCrew(alert);
      alert.crew = crew.name;
      alert.assigneeId = SEED_USERS.find(u => u.name === crew.lead)?.id;
      alert.organizationId = "org-aw";
      alert.workOrder = `WO-${String(24000 + Math.floor(r() * 1800)).padStart(5, "0")}`;
      alert.activity.push({ at: addDays(openedAt, 2), actor: "Dispatch", text: `Assigned to ${crew.name} (${crew.lead}). Work order ${alert.workOrder}.` });
    }
    if (steps >= 3) alert.activity.push({ at: addDays(openedAt, 3), actor: getUserName(alert.assigneeId) ?? "Field crew", text: "Crew on site. Acoustic survey underway on the suspect section." });
    if (steps >= 4) alert.activity.push({ at: addDays(openedAt, 5), actor: getUserName(alert.assigneeId) ?? "Field crew", text: "Repair complete, night flow back within band. Closing out." });

    out.push(alert);
  }

  // Customer-reported issues — the other half of a real dispatch queue.
  const zones = PRESSURE_ZONES;
  CUSTOMER_REPORTS.forEach((c, i) => {
    const zone = zones[Math.floor(noise(`cr-zone-${i}`) * zones.length)];
    const openedAt = addDays(asOf, -Math.floor(noise(`cr-age-${i}`) * 5));
    const sev = severityByKey(c.severity);
    const status: AlertStatus = i % 4 === 0 ? "new" : i % 4 === 1 ? "triaged" : i % 4 === 2 ? "assigned" : "in-progress";
    const alert: Alert = {
      id: `a-c${i + 1}`,
      ref: refFor(2100 + i, "customer"),
      source: "customer",
      zoneId: zone.id,
      title: c.title,
      severity: c.severity,
      score: c.severity === "critical" ? 8.6 : c.severity === "high" ? 6.8 : c.severity === "moderate" ? 4.5 : 2.4,
      confidence: 0.55,
      status,
      openedAt,
      dueAt: new Date(openedAt.getTime() + sev.slaHours * 3600_000),
      features: [
        { label: "Reported by", value: "Customer contact centre", weight: 0.5 },
        { label: "Pressure zone", value: zone.name, weight: 0.4 },
        { label: "Corroborating meters", value: `${1 + Math.floor(noise(`cr-corr-${i}`) * 3)} within 0.5 mi`, weight: 0.6 },
      ],
      impactGpd: 0,
      activity: [{ at: openedAt, actor: "Contact centre", text: c.detail }],
      reporterId: i % 2 === 0 ? "u-9" : undefined,
      organizationId: i % 2 === 0 ? "org-c1" : "org-aw",
      participantIds: i % 3 === 0 ? ["u-8"] : [],
    };
    if (status === "assigned" || status === "in-progress") {
      const crew = suggestedCrew(alert);
      alert.crew = crew.name;
      alert.assigneeId = SEED_USERS.find(u => u.name === crew.lead)?.id;
      alert.workOrder = `WO-${String(25800 + i).padStart(5, "0")}`;
      alert.activity.push({ at: addDays(openedAt, 1), actor: "Dispatch", text: `Assigned to ${crew.name}. Work order ${alert.workOrder}.` });
    }
    out.push(alert);
  });

  return out.sort((a, b) => b.score - a.score);
}

export function getUserName(id?: string) {
  return SEED_USERS.find(u => u.id === id)?.name;
}

// ─── Derived views ───────────────────────────────────────────────────────────

export function isOpen(a: Alert): boolean {
  return OPEN_STATUSES.includes(a.status);
}

export function isOverdue(a: Alert, now: Date = new Date()): boolean {
  return isOpen(a) && a.dueAt.getTime() < now.getTime();
}

/** Hours until (positive) or past (negative) the SLA deadline. */
export function slaHoursRemaining(a: Alert, now: Date = new Date()): number {
  return (a.dueAt.getTime() - now.getTime()) / 3600_000;
}

export interface AlertCounts {
  total: number;
  open: number;
  overdue: number;
  bySeverity: Record<SeverityKey, number>;
  byStatus: Record<AlertStatus, number>;
  bySource: Record<AlertSource, number>;
  /** Estimated recoverable water across open findings, gallons per day. */
  openImpactGpd: number;
}

export function summarise(alerts: Alert[], now: Date = new Date()): AlertCounts {
  const bySeverity = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } as Record<SeverityKey, number>;
  const byStatus = { new: 0, triaged: 0, assigned: 0, "in-progress": 0, resolved: 0, dismissed: 0 } as Record<AlertStatus, number>;
  const bySource = { detector: 0, customer: 0, scada: 0 } as Record<AlertSource, number>;
  let open = 0, overdue = 0, openImpactGpd = 0;

  for (const a of alerts) {
    byStatus[a.status]++;
    bySource[a.source]++;
    if (isOpen(a)) {
      open++;
      bySeverity[a.severity]++;
      openImpactGpd += a.impactGpd;
      if (isOverdue(a, now)) overdue++;
    }
  }
  return { total: alerts.length, open, overdue, bySeverity, byStatus, bySource, openImpactGpd };
}

/** Next sensible workflow step, for the primary action button. */
export function nextStatus(status: AlertStatus): AlertStatus | null {
  switch (status) {
    case "new": return "triaged";
    case "triaged": return "assigned";
    case "assigned": return "in-progress";
    case "in-progress": return "resolved";
    default: return null;
  }
}

export function actionLabel(status: AlertStatus): string {
  switch (status) {
    case "new": return "Acknowledge";
    case "triaged": return "Dispatch crew";
    case "assigned": return "Mark in progress";
    case "in-progress": return "Resolve";
    default: return "Reopen";
  }
}

/** Severity of an ad-hoc score, for alerts raised by hand. */
export function severityOfScore(score: number): SeverityKey {
  return severityFor(score).key;
}
