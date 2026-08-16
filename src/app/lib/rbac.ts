// ─────────────────────────────────────────────────────────────────────────────
// Roles, permissions and data scoping.
//
// Every view asks `can(role, permission)` before rendering, and every data
// query runs through `visibleZones(role)`. In a real deployment the same checks
// belong on the server as well — this layer only keeps the UI honest.
// ─────────────────────────────────────────────────────────────────────────────

import { PRESSURE_ZONES } from "./austin";
import type { Meter } from "./network";
import type { Alert } from "./alerts";

export type Role = "admin" | "analyst" | "operator" | "contractor";

export type Permission =
  | "view:overview"
  | "view:alerts"
  | "view:meters"
  | "view:ingest"
  | "view:settings"
  | "alert:triage"
  | "alert:assign"
  | "alert:resolve"
  | "alert:dismiss"
  | "data:export"
  | "ingest:upload"
  | "ingest:manage-sources"
  | "admin:users"
  | "admin:residency";

export interface RoleDef {
  key: Role;
  name: string;
  blurb: string;
  permissions: Permission[];
  /** Empty means every zone. */
  zoneIds: string[];
}

const ALL_ZONES: string[] = [];

export const ROLES: RoleDef[] = [
  {
    key: "admin",
    name: "Utility Administrator",
    blurb: "Full access, including users, data residency and connected sources.",
    zoneIds: ALL_ZONES,
    permissions: [
      "view:overview", "view:alerts", "view:meters", "view:ingest", "view:settings",
      "alert:triage", "alert:assign", "alert:resolve", "alert:dismiss",
      "data:export", "ingest:upload", "ingest:manage-sources",
      "admin:users", "admin:residency",
    ],
  },
  {
    key: "analyst",
    name: "Systems Analyst",
    blurb: "Whole network, all detectors, full triage. No account or storage settings.",
    zoneIds: ALL_ZONES,
    permissions: [
      "view:overview", "view:alerts", "view:meters", "view:ingest",
      "alert:triage", "alert:assign", "alert:resolve", "alert:dismiss",
      "data:export", "ingest:upload",
    ],
  },
  {
    key: "operator",
    name: "Field Operator",
    blurb: "Assigned pressure zones only. Can work a ticket, cannot dismiss or export.",
    zoneIds: ["z-cen", "z-e", "z-sc"],
    permissions: ["view:overview", "view:alerts", "view:meters", "alert:triage", "alert:resolve"],
  },
  {
    key: "contractor",
    name: "Contractor",
    blurb: "Upload survey and as-built data. Sees only the zones under contract.",
    zoneIds: ["z-nw", "z-fn"],
    permissions: ["view:overview", "view:ingest", "ingest:upload", "view:meters"],
  },
];

export function roleDef(role: Role): RoleDef {
  return ROLES.find((r) => r.key === role) ?? ROLES[0];
}

export function can(role: Role, permission: Permission): boolean {
  return roleDef(role).permissions.includes(permission);
}

/** Zone ids this role may see. Always a concrete list. */
export function visibleZones(role: Role): string[] {
  const def = roleDef(role);
  return def.zoneIds.length ? def.zoneIds : PRESSURE_ZONES.map((z) => z.id);
}

export function seesAllZones(role: Role): boolean {
  return roleDef(role).zoneIds.length === 0;
}

export function filterMeters(role: Role, meters: Meter[]): Meter[] {
  if (seesAllZones(role)) return meters;
  const allowed = new Set(visibleZones(role));
  return meters.filter((m) => allowed.has(m.zoneId));
}

export function filterAlerts(role: Role, alerts: Alert[]): Alert[] {
  if (seesAllZones(role)) return alerts;
  const allowed = new Set(visibleZones(role));
  return alerts.filter((a) => allowed.has(a.zoneId));
}

/** Demo identity attached to the selected role. */
export const ROLE_USER: Record<Role, { name: string; org: string }> = {
  admin: { name: "D. Villarreal", org: "Austin Water" },
  analyst: { name: "P. Nakamura", org: "Austin Water" },
  operator: { name: "T. Okafor", org: "Austin Water — Field Ops" },
  contractor: { name: "C. Boateng", org: "Sable Infrastructure Group" },
};
