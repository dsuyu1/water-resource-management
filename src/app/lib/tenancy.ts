// ─────────────────────────────────────────────────────────────────────────────
// Tenancy: organizations, sites, memberships.
//
// The structural idea, which is what makes a contractor working four cities
// possible on one account:
//
//   The organization somebody authenticates AGAINST is not the same thing as
//   the sites they have access TO.
//
// Apex Leak Detection is an Organization — it owns apexleak.com, and if it has
// its own identity provider that is where its technicians sign in. Austin,
// McAllen, Houston and Dallas are Sites. An Apex technician holds a Membership
// into each site they work, each carrying its own role and zone scope.
//
// The consequence for authorization: **role is a property of the membership,
// not of the user.** The same person is an Analyst at Austin and a Contractor
// at Houston. Anything that treats "role" as a session-level constant is
// single-tenant by construction.
//
// A second consequence: this has to be one identity realm with tenancy modelled
// as data. A realm per customer isolates better, but a user lives in exactly
// one realm, which makes the cross-site contractor impossible.
// ─────────────────────────────────────────────────────────────────────────────

import { PRESSURE_ZONES } from "./austin";
import type { Role } from "./rbac";

// ─── Sites ───────────────────────────────────────────────────────────────────

export interface Site {
  id: string;
  /** What operators call it. */
  name: string;
  /** The utility that runs it. */
  utilityName: string;
  state: string;
  /** Organization that owns this site. */
  organizationId: string;
  /** Pressure zones that exist here. Empty until the network is imported. */
  zoneIds: string[];
  /**
   * Whether telemetry is connected. Only Austin has a generated network in this
   * build; the others are modelled so the multi-site machinery is real, and are
   * shown as onboarding rather than pretending to have data.
   */
  telemetry: "connected" | "onboarding";
  connections: number;
}

export const SITES: Site[] = [
  {
    id: "site-austin",
    name: "Austin",
    utilityName: "Austin Water",
    state: "TX",
    organizationId: "org-aw",
    zoneIds: PRESSURE_ZONES.map((z) => z.id),
    telemetry: "connected",
    connections: PRESSURE_ZONES.reduce((s, z) => s + z.connections, 0),
  },
  {
    id: "site-mcallen",
    name: "McAllen",
    utilityName: "McAllen Public Utility",
    state: "TX",
    organizationId: "org-mcallen",
    zoneIds: [],
    telemetry: "onboarding",
    connections: 48_900,
  },
  {
    id: "site-houston",
    name: "Houston",
    utilityName: "Houston Water",
    state: "TX",
    organizationId: "org-houston",
    zoneIds: [],
    telemetry: "onboarding",
    connections: 512_400,
  },
  {
    id: "site-dallas",
    name: "Dallas",
    utilityName: "Dallas Water Utilities",
    state: "TX",
    organizationId: "org-dallas",
    zoneIds: [],
    telemetry: "onboarding",
    connections: 313_700,
  },
];

export const SITES_BY_ID: Record<string, Site> = Object.fromEntries(SITES.map((s) => [s.id, s]));

export function siteById(id: string): Site | undefined {
  return SITES_BY_ID[id];
}

// ─── Organizations ───────────────────────────────────────────────────────────

export type OrganizationKind = "utility" | "contractor" | "customer";

export type SsoProvider = "entra" | "okta" | "google" | "oidc";

export const SSO_PROVIDER_LABEL: Record<SsoProvider, string> = {
  entra: "Microsoft Entra ID",
  okta: "Okta",
  google: "Google Workspace",
  oidc: "OpenID Connect",
};

/**
 * How roles are decided for someone arriving from this organization's identity
 * provider. The customer's directory never learns Waterline's role names — the
 * mapping from their claim onto our role lives here, on our side.
 */
export type RoleMappingMode = "jit-default" | "group-claim";

export interface SsoConfig {
  provider: SsoProvider;
  /** Shown on the sign-in button. */
  displayName: string;
  /** When true, password sign-in is refused for this organization's domains. */
  required: boolean;
  roleMapping: RoleMappingMode;
  /** Role granted on first sign-in when roleMapping is "jit-default". */
  defaultRole: Role;
  /** Their group claim value → our role. Used when roleMapping is "group-claim". */
  groupMap?: Record<string, Role>;
}

export interface Organization {
  id: string;
  name: string;
  kind: OrganizationKind;
  /**
   * Email domains this organization owns.
   *
   * Ownership MUST be verified before SSO is enabled against a domain —
   * see `domainVerifiedAt`. Without it, anyone who signs up claiming
   * austinwater.gov can intercept every Austin Water employee's sign-in.
   */
  domains: string[];
  domainVerifiedAt: Date | null;
  sso: SsoConfig | null;
}

const VERIFIED = new Date(2026, 1, 12);

export const ORGANIZATIONS: Organization[] = [
  {
    id: "org-aw",
    name: "Austin Water",
    kind: "utility",
    domains: ["austinwater.gov"],
    domainVerifiedAt: VERIFIED,
    sso: {
      provider: "entra",
      displayName: "Austin Water (Microsoft)",
      required: true,
      roleMapping: "group-claim",
      defaultRole: "operator",
      // Their Entra groups, mapped onto our roles. In a live deployment the
      // keys are group object GUIDs rather than names — Entra emits group
      // membership as object ids, not display names, which catches everyone out
      // exactly once.
      groupMap: {
        SG_Waterline_Admin: "admin",
        SG_Waterline_Analyst: "analyst",
        SG_Waterline_FieldOps: "operator",
      },
    },
  },
  {
    id: "org-houston",
    name: "Houston Water",
    kind: "utility",
    domains: ["houstonwater.gov"],
    domainVerifiedAt: VERIFIED,
    sso: {
      provider: "okta",
      displayName: "Houston Water (Okta)",
      required: false,
      roleMapping: "jit-default",
      defaultRole: "operator",
    },
  },
  {
    id: "org-mcallen",
    name: "McAllen Public Utility",
    kind: "utility",
    domains: ["mcallenpu.gov"],
    domainVerifiedAt: VERIFIED,
    sso: null,
  },
  {
    id: "org-dallas",
    name: "Dallas Water Utilities",
    kind: "utility",
    domains: ["dallaswater.gov"],
    // Claimed during onboarding but not yet proven. SSO stays unavailable
    // until the DNS record lands, however much the customer would like it.
    domainVerifiedAt: null,
    sso: null,
  },
  {
    id: "org-apex",
    name: "Apex Leak Detection",
    kind: "contractor",
    domains: ["apexleak.com"],
    domainVerifiedAt: VERIFIED,
    sso: {
      provider: "entra",
      displayName: "Apex Leak Detection (Microsoft)",
      required: false,
      roleMapping: "jit-default",
      defaultRole: "contractor",
    },
  },
  {
    id: "org-txutil",
    name: "Texas Utility Services",
    kind: "contractor",
    domains: ["txutility.com"],
    domainVerifiedAt: VERIFIED,
    sso: null,
  },
  {
    id: "org-barton",
    name: "Barton Creek Mall",
    kind: "customer",
    domains: ["bartoncreek.com"],
    domainVerifiedAt: null,
    sso: null,
  },
];

export const ORGANIZATIONS_BY_ID: Record<string, Organization> =
  Object.fromEntries(ORGANIZATIONS.map((o) => [o.id, o]));

export function organizationById(id: string): Organization | undefined {
  return ORGANIZATIONS_BY_ID[id];
}

// ─── Home-realm discovery ────────────────────────────────────────────────────

/** Domain portion of an email address, lower-cased. Null when unparseable. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domain.includes(".") ? domain : null;
}

export function organizationForDomain(domain: string): Organization | null {
  const needle = domain.toLowerCase();
  return ORGANIZATIONS.find((o) => o.domains.some((d) => d.toLowerCase() === needle)) ?? null;
}

export function organizationForEmail(email: string): Organization | null {
  const domain = emailDomain(email);
  return domain ? organizationForDomain(domain) : null;
}

/**
 * SSO is only offered once domain ownership is proven. An unverified domain
 * falls back to password, however the organization is configured — otherwise
 * claiming a domain would be enough to intercept its sign-ins.
 */
export function ssoAvailable(org: Organization | null): boolean {
  return Boolean(org?.sso && org.domainVerifiedAt);
}

export type SignInMethod = "sso" | "password" | "sso-or-password" | "unknown-domain";

/** What the sign-in screen should offer for this email. */
export function discoverSignIn(email: string): {
  organization: Organization | null;
  method: SignInMethod;
  /** Set when SSO is configured but the domain is not yet proven. */
  blockedReason: string | null;
} {
  const org = organizationForEmail(email);
  if (!org) return { organization: null, method: "unknown-domain", blockedReason: null };

  if (org.sso && !org.domainVerifiedAt) {
    return {
      organization: org,
      method: "password",
      blockedReason: `${org.name} has single sign-on configured, but ownership of ${org.domains[0]} has not been verified yet. Password sign-in until the DNS record is in place.`,
    };
  }

  if (ssoAvailable(org)) {
    return {
      organization: org,
      method: org.sso!.required ? "sso" : "sso-or-password",
      blockedReason: null,
    };
  }

  return { organization: org, method: "password", blockedReason: null };
}

// ─── Memberships & principals ────────────────────────────────────────────────

export interface Membership {
  siteId: string;
  role: Role;
  /**
   * Zones visible at that site. Empty means every zone the site has — the same
   * convention RoleDef used, kept so the two read alike.
   */
  zoneIds: string[];
}

export interface Principal {
  id: string;
  name: string;
  email: string;
  /** Where they authenticate. Not where they have access. */
  organizationId: string;
  jobTitle: string;
  memberships: Membership[];
  /** How this session was established, for the audit trail. */
  authenticatedVia: "sso" | "password" | "demo";
}

/**
 * Demo principals.
 *
 * C. Boateng is the one that matters: an Apex Leak Detection technician who
 * authenticates against Apex's own Entra tenant and holds memberships into four
 * different utilities. One account, four cities, a different zone scope at each
 * — which is the case a realm-per-customer design cannot express at all.
 */
export const PRINCIPALS: Principal[] = [
  {
    id: "u-1",
    name: "D. Villarreal",
    email: "dvillarreal@austinwater.gov",
    organizationId: "org-aw",
    jobTitle: "Utility Administrator",
    authenticatedVia: "sso",
    memberships: [{ siteId: "site-austin", role: "admin", zoneIds: [] }],
  },
  {
    id: "u-2",
    name: "P. Nakamura",
    email: "pnakamura@austinwater.gov",
    organizationId: "org-aw",
    jobTitle: "Systems Analyst",
    authenticatedVia: "sso",
    memberships: [{ siteId: "site-austin", role: "analyst", zoneIds: [] }],
  },
  {
    id: "u-3",
    name: "T. Okafor",
    email: "tokafor@austinwater.gov",
    organizationId: "org-aw",
    jobTitle: "Field Ops Central Lead",
    authenticatedVia: "sso",
    memberships: [
      { siteId: "site-austin", role: "operator", zoneIds: ["z-cen", "z-e", "z-sc"] },
    ],
  },
  {
    id: "u-4",
    name: "C. Boateng",
    email: "cboateng@apexleak.com",
    organizationId: "org-apex",
    jobTitle: "Leak Survey Technician",
    authenticatedVia: "sso",
    memberships: [
      { siteId: "site-austin", role: "contractor", zoneIds: ["z-nw", "z-fn"] },
      { siteId: "site-houston", role: "contractor", zoneIds: [] },
      { siteId: "site-dallas", role: "contractor", zoneIds: [] },
      { siteId: "site-mcallen", role: "analyst", zoneIds: [] },
    ],
  },
];

export const PRINCIPALS_BY_ID: Record<string, Principal> =
  Object.fromEntries(PRINCIPALS.map((p) => [p.id, p]));

export function principalByEmail(email: string): Principal | null {
  const needle = email.trim().toLowerCase();
  return PRINCIPALS.find((p) => p.email.toLowerCase() === needle) ?? null;
}

/** Sites this principal can reach, in the order the switcher should list them. */
export function sitesFor(principal: Principal): Site[] {
  return principal.memberships
    .map((m) => SITES_BY_ID[m.siteId])
    .filter((s): s is Site => Boolean(s))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function membershipAt(principal: Principal, siteId: string): Membership | null {
  return principal.memberships.find((m) => m.siteId === siteId) ?? null;
}

export function hasSiteAccess(principal: Principal, siteId: string): boolean {
  return principal.memberships.some((m) => m.siteId === siteId);
}

/**
 * Where to land after sign-in: the site they last used if they still have it,
 * otherwise the first they can reach.
 */
export function defaultSiteFor(principal: Principal, preferredSiteId?: string | null): string | null {
  if (preferredSiteId && hasSiteAccess(principal, preferredSiteId)) return preferredSiteId;
  return sitesFor(principal)[0]?.id ?? null;
}

// ─── Role resolution from an identity provider ───────────────────────────────

export interface ClaimSet {
  email: string;
  /** Group claim values from the customer's directory. */
  groups?: string[];
}

export interface RoleResolution {
  role: Role;
  /** How the role was arrived at, for the audit entry and the UI. */
  basis: string;
}

/**
 * Turn what the identity provider told us into a Waterline role.
 *
 * This is the whole answer to "how do they get roles specific to our project".
 * Their directory has no idea what a Waterline analyst is; it tells us which of
 * *their* groups the person is in, and this maps that onto one of ours. When
 * there is no usable group claim we fall back to the organization's default
 * role — deliberately the least privileged one — and somebody at that utility
 * promotes from there.
 */
export function resolveRole(org: Organization, claims: ClaimSet): RoleResolution | null {
  if (!org.sso) return null;

  if (org.sso.roleMapping === "group-claim" && org.sso.groupMap) {
    const map = org.sso.groupMap;
    // Most privileged wins when somebody is in more than one mapped group.
    const rank: Role[] = ["admin", "analyst", "operator", "contractor"];
    const matched = (claims.groups ?? [])
      .map((g) => map[g])
      .filter((r): r is Role => Boolean(r))
      .sort((a, b) => rank.indexOf(a) - rank.indexOf(b));

    if (matched.length) {
      return {
        role: matched[0],
        basis: `Mapped from directory group claim (${claims.groups?.filter((g) => map[g]).join(", ")})`,
      };
    }
    return {
      role: org.sso.defaultRole,
      basis: "No mapped group claim — fell back to the organization's default role",
    };
  }

  return {
    role: org.sso.defaultRole,
    basis: "Provisioned on first sign-in at the organization's default role",
  };
}
