// ─────────────────────────────────────────────────────────────────────────────
// Roles, permissions and data scoping.
//
// Two separate questions, deliberately kept apart:
//
//   WHAT MAY THIS ROLE DO?   A static matrix, the same at every site, versioned
//                            with the release. `can(role, permission)`.
//
//   WHAT MAY THIS PERSON SEE HERE?  Depends on their membership at the site
//                            they are currently looking at. `AccessScope`.
//
// Zone scoping used to hang off the role, which was correct for a single-tenant
// Austin deployment and wrong the moment somebody is an Analyst at one utility
// and a Contractor at another. Zones now come from the membership — see
// lib/tenancy.ts — and the role only decides which verbs are available.
//
// In a real deployment every check here belongs on the server as well. This
// layer only keeps the UI honest.
// ─────────────────────────────────────────────────────────────────────────────

import type { Meter } from "./network";
import type { Alert } from "./alerts";
import type { Membership, Site } from "./tenancy";

export type Role = "admin" | "analyst" | "operator" | "contractor";

export type Permission =
  | "view:overview"
  | "view:alerts"
  | "view:meters"
  | "view:ingest"
  | "view:compliance"
  | "view:directory"
  | "view:audit"
  | "view:settings"
  | "alert:triage"
  | "alert:assign"
  | "alert:resolve"
  | "alert:dismiss"
  | "data:export"
  | "ingest:upload"
  | "ingest:manage-sources"
  | "compliance:generate"
  | "compliance:submit"
  | "directory:manage"
  | "admin:detectors"
  | "admin:users"
  | "admin:residency";

export interface RoleDef {
  key: Role;
  name: string;
  blurb: string;
  permissions: Permission[];
}

export const ROLES: RoleDef[] = [
  {
    key: "admin",
    name: "Utility Administrator",
    blurb: "Full access at the sites they administer, including users, data residency, detector tuning and the audit trail.",
    permissions: [
      "view:overview", "view:alerts", "view:meters", "view:ingest",
      "view:compliance", "view:directory", "view:audit", "view:settings",
      "alert:triage", "alert:assign", "alert:resolve", "alert:dismiss",
      "data:export", "ingest:upload", "ingest:manage-sources",
      "compliance:generate", "compliance:submit", "directory:manage",
      "admin:detectors", "admin:users", "admin:residency",
    ],
  },
  {
    key: "analyst",
    name: "Systems Analyst",
    blurb: "Whole network, all detectors, full triage, prepares compliance returns. Cannot file them or change tenant settings.",
    permissions: [
      "view:overview", "view:alerts", "view:meters", "view:ingest",
      "view:compliance", "view:directory", "view:audit",
      "alert:triage", "alert:assign", "alert:resolve", "alert:dismiss",
      "data:export", "ingest:upload", "compliance:generate",
    ],
  },
  {
    key: "operator",
    name: "Field Operator",
    blurb: "Works tickets in the zones their membership covers. Cannot dismiss a finding or export.",
    permissions: [
      "view:overview", "view:alerts", "view:meters", "view:directory",
      "alert:triage", "alert:resolve",
    ],
  },
  {
    key: "contractor",
    name: "Contractor",
    blurb: "Uploads survey and as-built data. Sees only the zones their membership covers.",
    permissions: ["view:overview", "view:ingest", "ingest:upload", "view:meters"],
  },
];

export function roleDef(role: Role): RoleDef {
  return ROLES.find((r) => r.key === role) ?? ROLES[0];
}

export function can(role: Role, permission: Permission): boolean {
  return roleDef(role).permissions.includes(permission);
}

/**
 * Permission each route requires. The router checks this before rendering, so a
 * deep link into a view the role cannot see redirects rather than rendering an
 * empty shell. Profile is intentionally absent — everyone has one.
 */
export const VIEW_PERMISSION: Record<string, Permission | null> = {
  overview: "view:overview",
  alerts: "view:alerts",
  meters: "view:meters",
  ingest: "view:ingest",
  compliance: "view:compliance",
  directory: "view:directory",
  audit: "view:audit",
  settings: "view:settings",
  profile: null,
};

export function canSeeView(role: Role, view: string): boolean {
  const needed = VIEW_PERMISSION[view];
  return needed === null || needed === undefined ? true : can(role, needed);
}

// ─── Access scope ────────────────────────────────────────────────────────────

/**
 * Everything needed to answer "what may this person see, right now, here".
 * Derived from one membership against one site — never from the role alone.
 */
export interface AccessScope {
  siteId: string;
  role: Role;
  /** Concrete zone ids. Always resolved, never the empty-means-all sentinel. */
  zoneIds: string[];
  /** True when the membership covers every zone the site has. */
  allZones: boolean;
}

export function scopeFor(membership: Membership, site: Site): AccessScope {
  // Empty on the membership is a wildcard: "everything this site has", which is
  // how a utility-wide role avoids restating the zone list each time a zone is
  // added.
  const wildcard = membership.zoneIds.length === 0;
  const zoneIds = wildcard
    ? site.zoneIds
    : membership.zoneIds.filter((z) => site.zoneIds.includes(z));

  return {
    siteId: site.id,
    role: membership.role,
    zoneIds,
    // A wildcard over a site with no zones covers nothing, and must not become
    // "show everything" — that is how one site's data leaks into another's.
    // `allZones` is a filter short-circuit, so it has to mean "genuinely
    // everything here", not "no restriction was written down".
    allZones: wildcard && site.zoneIds.length > 0,
  };
}

/** Scope that can see nothing — used before a site is selected. */
export function emptyScope(siteId = ""): AccessScope {
  return { siteId, role: "contractor", zoneIds: [], allZones: false };
}

export function filterMeters(scope: AccessScope, meters: Meter[]): Meter[] {
  if (scope.allZones) return meters;
  const allowed = new Set(scope.zoneIds);
  return meters.filter((m) => allowed.has(m.zoneId));
}

export function filterAlerts(scope: AccessScope, alerts: Alert[]): Alert[] {
  if (scope.allZones) return alerts;
  const allowed = new Set(scope.zoneIds);
  return alerts.filter((a) => allowed.has(a.zoneId));
}
