// Role checks decide what a contractor can see of a utility's network. The
// boundary cases are what matter, so this asserts the whole matrix rather than
// spot-checking it.
//
// Since tenancy landed there are two separate things to defend: the permission
// matrix, which is the same everywhere, and the access scope, which is derived
// from one membership at one site and is the only thing that should ever decide
// which rows a person sees.

import { describe, expect, it } from "vitest";
import {
  ROLES, VIEW_PERMISSION, can, canSeeView, emptyScope, filterAlerts, filterMeters,
  roleDef, scopeFor, type Role,
} from "./rbac";
import { PRESSURE_ZONES } from "./austin";
import { METERS } from "./network";
import { buildAlerts } from "./alerts";
import { PRINCIPALS_BY_ID, SITES_BY_ID, membershipAt } from "./tenancy";

const ALL_ROLES: Role[] = ["admin", "analyst", "operator", "contractor"];
const AUSTIN = SITES_BY_ID["site-austin"];

/** Scope for a demo principal at a given site. */
function scopeOf(principalId: string, siteId: string) {
  const principal = PRINCIPALS_BY_ID[principalId];
  const membership = membershipAt(principal, siteId)!;
  return scopeFor(membership, SITES_BY_ID[siteId]);
}

describe("role definitions", () => {
  it("defines exactly the four demo roles", () => {
    expect(ROLES.map((r) => r.key).sort()).toEqual([...ALL_ROLES].sort());
  });

  it("gives every role a name and a blurb", () => {
    for (const r of ROLES) {
      expect(r.name.length).toBeGreaterThan(0);
      expect(r.blurb.length).toBeGreaterThan(0);
    }
  });

  it("never grants a permission twice", () => {
    for (const r of ROLES) {
      expect(new Set(r.permissions).size, r.key).toBe(r.permissions.length);
    }
  });

  it("no longer carries zone scope — that belongs to the membership", () => {
    for (const r of ROLES) {
      expect(r, r.key).not.toHaveProperty("zoneIds");
    }
  });
});

describe("permission boundaries", () => {
  it("only the administrator touches tenant settings", () => {
    for (const role of ALL_ROLES) {
      expect(can(role, "admin:residency"), role).toBe(role === "admin");
      expect(can(role, "admin:users"), role).toBe(role === "admin");
      expect(can(role, "admin:detectors"), role).toBe(role === "admin");
    }
  });

  it("only the administrator can file a compliance return", () => {
    for (const role of ALL_ROLES) {
      expect(can(role, "compliance:submit"), role).toBe(role === "admin");
    }
  });

  it("lets the analyst prepare returns without filing them", () => {
    expect(can("analyst", "compliance:generate")).toBe(true);
    expect(can("analyst", "compliance:submit")).toBe(false);
  });

  it("keeps export away from the field operator and the contractor", () => {
    expect(can("operator", "data:export")).toBe(false);
    expect(can("contractor", "data:export")).toBe(false);
    expect(can("analyst", "data:export")).toBe(true);
    expect(can("admin", "data:export")).toBe(true);
  });

  it("does not let the field operator dismiss a finding", () => {
    expect(can("operator", "alert:triage")).toBe(true);
    expect(can("operator", "alert:resolve")).toBe(true);
    expect(can("operator", "alert:dismiss")).toBe(false);
  });

  it("does not let the contractor read the alert queue at all", () => {
    expect(can("contractor", "view:alerts")).toBe(false);
    expect(can("contractor", "ingest:upload")).toBe(true);
  });
});

describe("route guarding", () => {
  it("maps every view to a permission or explicitly to none", () => {
    for (const [view, permission] of Object.entries(VIEW_PERMISSION)) {
      expect(permission === null || typeof permission === "string", view).toBe(true);
    }
  });

  it("lets everyone reach their own profile", () => {
    for (const role of ALL_ROLES) expect(canSeeView(role, "profile")).toBe(true);
  });

  it("blocks the contractor from compliance, audit and settings", () => {
    expect(canSeeView("contractor", "compliance")).toBe(false);
    expect(canSeeView("contractor", "audit")).toBe(false);
    expect(canSeeView("contractor", "settings")).toBe(false);
  });

  it("treats an unknown route as open rather than crashing", () => {
    expect(canSeeView("operator", "not-a-view")).toBe(true);
  });
});

describe("scopeFor", () => {
  it("treats an empty zone list as every zone the site has", () => {
    const scope = scopeFor({ siteId: AUSTIN.id, role: "analyst", zoneIds: [] }, AUSTIN);
    expect(scope.allZones).toBe(true);
    expect(scope.zoneIds).toHaveLength(PRESSURE_ZONES.length);
  });

  it("resolves a partial membership to concrete zones", () => {
    const scope = scopeFor({ siteId: AUSTIN.id, role: "operator", zoneIds: ["z-cen", "z-e"] }, AUSTIN);
    expect(scope.allZones).toBe(false);
    expect(scope.zoneIds).toEqual(["z-cen", "z-e"]);
  });

  it("drops zones the site does not actually have", () => {
    const scope = scopeFor({ siteId: AUSTIN.id, role: "operator", zoneIds: ["z-cen", "z-nope"] }, AUSTIN);
    expect(scope.zoneIds).toEqual(["z-cen"]);
  });

  it("carries the role from the membership, not from the person", () => {
    expect(scopeFor({ siteId: AUSTIN.id, role: "contractor", zoneIds: [] }, AUSTIN).role).toBe("contractor");
  });

  it("gives an empty scope no zones at all", () => {
    expect(emptyScope().zoneIds).toEqual([]);
    expect(emptyScope().allZones).toBe(false);
  });

  // The cross-tenant leak this guards against: a wildcard membership at a site
  // that has no zones yet must resolve to "nothing", not to "no restriction".
  // Getting this wrong showed another utility's alerts to a contractor.
  it("does not turn a wildcard at a zoneless site into unrestricted access", () => {
    const onboarding = SITES_BY_ID["site-mcallen"];
    expect(onboarding.zoneIds).toEqual([]);
    const scope = scopeFor({ siteId: onboarding.id, role: "analyst", zoneIds: [] }, onboarding);
    expect(scope.allZones).toBe(false);
    expect(scope.zoneIds).toEqual([]);
  });
});

describe("data scoping", () => {
  it("shows everything to a whole-network membership", () => {
    const scope = scopeOf("u-2", "site-austin"); // analyst, all zones
    expect(filterMeters(scope, METERS)).toHaveLength(METERS.length);
  });

  it("filters meters down to the scoped zones and no further", () => {
    const scope = scopeOf("u-3", "site-austin"); // operator, three zones
    const allowed = new Set(scope.zoneIds);
    const filtered = filterMeters(scope, METERS);
    for (const m of filtered) expect(allowed.has(m.zoneId), m.id).toBe(true);
    expect(filtered).toHaveLength(METERS.filter((m) => allowed.has(m.zoneId)).length);
    expect(filtered.length).toBeLessThan(METERS.length);
  });

  it("filters alerts the same way", () => {
    const alerts = buildAlerts();
    const scope = scopeOf("u-3", "site-austin");
    const allowed = new Set(scope.zoneIds);
    for (const a of filterAlerts(scope, alerts)) expect(allowed.has(a.zoneId), a.ref).toBe(true);
  });

  it("shows a scoped membership strictly less than an unscoped one", () => {
    const operator = scopeOf("u-3", "site-austin");
    const analyst = scopeOf("u-2", "site-austin");
    expect(filterMeters(operator, METERS).length).toBeLessThan(filterMeters(analyst, METERS).length);
  });

  it("shows nothing under an empty scope", () => {
    expect(filterMeters(emptyScope(), METERS)).toHaveLength(0);
  });

  it("names only zones that exist", () => {
    const known = new Set(PRESSURE_ZONES.map((z) => z.id));
    for (const principal of Object.values(PRINCIPALS_BY_ID)) {
      const m = membershipAt(principal, "site-austin");
      if (!m) continue;
      for (const z of m.zoneIds) expect(known.has(z), `${principal.id}/${z}`).toBe(true);
    }
  });
});

describe("the same person at two sites", () => {
  const contractor = PRINCIPALS_BY_ID["u-4"];

  it("holds a different role depending on where they are", () => {
    expect(membershipAt(contractor, "site-austin")!.role).toBe("contractor");
    expect(membershipAt(contractor, "site-mcallen")!.role).toBe("analyst");
  });

  it("resolves different permissions at each site", () => {
    const atAustin = membershipAt(contractor, "site-austin")!.role;
    const atMcAllen = membershipAt(contractor, "site-mcallen")!.role;
    // Contractor cannot open the alert queue; analyst can. Same human being.
    expect(can(atAustin, "view:alerts")).toBe(false);
    expect(can(atMcAllen, "view:alerts")).toBe(true);
  });

  it("resolves a narrower zone scope at the site where they are a contractor", () => {
    const scope = scopeOf("u-4", "site-austin");
    expect(scope.allZones).toBe(false);
    expect(scope.zoneIds).toEqual(["z-nw", "z-fn"]);
  });

  it("cannot be expressed by a role alone, which is the point", () => {
    // If role were a session-level constant this assertion could not hold.
    const a = scopeOf("u-4", "site-austin");
    const b = scopeOf("u-4", "site-mcallen");
    expect(a.role).not.toBe(b.role);
  });

  it("sees none of Austin's data while standing at another site", () => {
    const alerts = buildAlerts();
    const atMcAllen = scopeOf("u-4", "site-mcallen");
    // Austin's meters and alerts must not be reachable from a McAllen session,
    // however privileged the role there happens to be.
    expect(filterMeters(atMcAllen, METERS)).toHaveLength(0);
    expect(filterAlerts(atMcAllen, alerts)).toHaveLength(0);
  });
});
