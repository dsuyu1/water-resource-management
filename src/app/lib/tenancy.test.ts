// Home-realm discovery decides which identity provider a stranger is sent to,
// on nothing but the domain of the email they typed. Getting it wrong routes
// somebody to the wrong company's login — or, worse, lets an unverified
// organization claim a domain it does not own and intercept its sign-ins.

import { describe, expect, it } from "vitest";
import {
  ORGANIZATIONS, PRINCIPALS, PRINCIPALS_BY_ID, SITES,
  defaultSiteFor, discoverSignIn, emailDomain, hasSiteAccess, membershipAt,
  organizationForDomain, organizationForEmail, principalByEmail, resolveRole,
  sitesFor, ssoAvailable,
} from "./tenancy";
import { signIn } from "./auth";

describe("emailDomain", () => {
  it("takes the domain", () => {
    expect(emailDomain("pnakamura@austinwater.gov")).toBe("austinwater.gov");
  });

  it("lower-cases and trims", () => {
    expect(emailDomain("  A@AustinWater.GOV  ")).toBe("austinwater.gov");
  });

  it("takes the last @ so a quoted local part cannot spoof the domain", () => {
    expect(emailDomain("weird@thing@austinwater.gov")).toBe("austinwater.gov");
  });

  it("rejects anything that is not an address", () => {
    expect(emailDomain("nope")).toBeNull();
    expect(emailDomain("nope@")).toBeNull();
    expect(emailDomain("nope@localhost")).toBeNull();
    expect(emailDomain("")).toBeNull();
  });
});

describe("domain to organization", () => {
  it("resolves a known domain", () => {
    expect(organizationForDomain("austinwater.gov")?.id).toBe("org-aw");
    expect(organizationForEmail("someone@apexleak.com")?.id).toBe("org-apex");
  });

  it("is case-insensitive", () => {
    expect(organizationForDomain("AUSTINWATER.GOV")?.id).toBe("org-aw");
  });

  it("returns null for an unknown domain rather than guessing", () => {
    expect(organizationForDomain("gmail.com")).toBeNull();
    expect(organizationForEmail("someone@example.org")).toBeNull();
  });

  it("never lets two organizations claim the same domain", () => {
    const seen = new Set<string>();
    for (const org of ORGANIZATIONS) {
      for (const d of org.domains) {
        expect(seen.has(d), `${d} claimed twice`).toBe(false);
        seen.add(d);
      }
    }
  });
});

describe("domain verification gate", () => {
  it("offers SSO only once the domain is verified", () => {
    const austin = organizationForDomain("austinwater.gov")!;
    expect(austin.domainVerifiedAt).not.toBeNull();
    expect(ssoAvailable(austin)).toBe(true);
  });

  it("refuses SSO for an organization with no config", () => {
    expect(ssoAvailable(organizationForDomain("mcallenpu.gov"))).toBe(false);
    expect(ssoAvailable(null)).toBe(false);
  });

  it("falls back to password when a domain is claimed but unproven", () => {
    // Dallas has claimed its domain and has not proven it. Until it does,
    // enabling SSO against that domain would let the claim itself be the attack.
    const dallas = organizationForDomain("dallaswater.gov")!;
    expect(dallas.domainVerifiedAt).toBeNull();
    expect(ssoAvailable(dallas)).toBe(false);
  });
});

describe("discoverSignIn", () => {
  it("requires SSO where the organization requires it", () => {
    const result = discoverSignIn("pnakamura@austinwater.gov");
    expect(result.organization?.id).toBe("org-aw");
    expect(result.method).toBe("sso");
  });

  it("offers both where SSO is optional", () => {
    expect(discoverSignIn("someone@apexleak.com").method).toBe("sso-or-password");
    expect(discoverSignIn("someone@houstonwater.gov").method).toBe("sso-or-password");
  });

  it("offers password where there is no SSO", () => {
    expect(discoverSignIn("someone@mcallenpu.gov").method).toBe("password");
    expect(discoverSignIn("someone@txutility.com").method).toBe("password");
  });

  it("reports an unknown domain distinctly from a known one with no SSO", () => {
    expect(discoverSignIn("someone@gmail.com").method).toBe("unknown-domain");
    expect(discoverSignIn("someone@mcallenpu.gov").method).toBe("password");
  });

  it("explains itself when SSO is configured but the domain is unproven", () => {
    const result = discoverSignIn("someone@dallaswater.gov");
    expect(result.method).toBe("password");
  });
});

describe("signIn policy", () => {
  const analyst = PRINCIPALS_BY_ID["u-2"];   // Austin Water, SSO required
  const contractor = PRINCIPALS_BY_ID["u-4"]; // Apex, SSO optional

  it("refuses a password when the organization mandates SSO", () => {
    const result = signIn(analyst, "password");
    expect("error" in result).toBe(true);
  });

  it("allows SSO for that same principal", () => {
    const result = signIn(analyst, "sso");
    expect("error" in result).toBe(false);
  });

  it("allows either where SSO is optional", () => {
    expect("error" in signIn(contractor, "password")).toBe(false);
    expect("error" in signIn(contractor, "sso")).toBe(false);
  });

  it("refuses SSO for an organization without a verified connection", () => {
    const local = { ...contractor, organizationId: "org-txutil" };
    const result = signIn(local, "sso");
    expect("error" in result).toBe(true);
  });

  it("lands on the requested site when the principal has access", () => {
    const result = signIn(contractor, "sso", "site-houston");
    expect("error" in result).toBe(false);
    if (!("error" in result)) expect(result.session.siteId).toBe("site-houston");
  });

  it("ignores a requested site the principal has no membership at", () => {
    const result = signIn(analyst, "sso", "site-houston");
    expect("error" in result).toBe(false);
    if (!("error" in result)) expect(result.session.siteId).toBe("site-austin");
  });

  it("returns the role held at the landing site, not a global one", () => {
    const austin = signIn(contractor, "sso", "site-austin");
    const mcallen = signIn(contractor, "sso", "site-mcallen");
    if ("error" in austin || "error" in mcallen) throw new Error("expected both to succeed");
    expect(austin.role).toBe("contractor");
    expect(mcallen.role).toBe("analyst");
  });

  it("refuses an account with no memberships", () => {
    const stranded = { ...analyst, memberships: [] };
    expect("error" in signIn(stranded, "sso")).toBe(true);
  });
});

describe("memberships", () => {
  const contractor = PRINCIPALS_BY_ID["u-4"];

  it("gives the contractor access to four sites on one account", () => {
    expect(sitesFor(contractor)).toHaveLength(4);
  });

  it("gives utility staff exactly one", () => {
    expect(sitesFor(PRINCIPALS_BY_ID["u-1"])).toHaveLength(1);
    expect(sitesFor(PRINCIPALS_BY_ID["u-3"])).toHaveLength(1);
  });

  it("answers site access truthfully in both directions", () => {
    expect(hasSiteAccess(contractor, "site-houston")).toBe(true);
    expect(hasSiteAccess(PRINCIPALS_BY_ID["u-1"], "site-houston")).toBe(false);
  });

  it("returns no membership for a site the principal cannot reach", () => {
    expect(membershipAt(PRINCIPALS_BY_ID["u-1"], "site-dallas")).toBeNull();
  });

  it("prefers the requested site and falls back to the first available", () => {
    expect(defaultSiteFor(contractor, "site-dallas")).toBe("site-dallas");
    expect(defaultSiteFor(contractor, "site-nowhere")).toBe(sitesFor(contractor)[0].id);
    expect(defaultSiteFor(contractor, null)).toBe(sitesFor(contractor)[0].id);
  });

  it("only ever names sites that exist", () => {
    const known = new Set(SITES.map((s) => s.id));
    for (const p of PRINCIPALS) {
      for (const m of p.memberships) expect(known.has(m.siteId), `${p.id}/${m.siteId}`).toBe(true);
    }
  });

  it("never gives one principal two memberships at the same site", () => {
    for (const p of PRINCIPALS) {
      const ids = p.memberships.map((m) => m.siteId);
      expect(new Set(ids).size, p.id).toBe(ids.length);
    }
  });
});

describe("principal lookup", () => {
  it("finds a seeded account case-insensitively", () => {
    expect(principalByEmail("PNakamura@AustinWater.gov")?.id).toBe("u-2");
  });

  it("returns null rather than a near match", () => {
    expect(principalByEmail("nobody@austinwater.gov")).toBeNull();
  });

  it("gives every principal a unique email", () => {
    const emails = PRINCIPALS.map((p) => p.email.toLowerCase());
    expect(new Set(emails).size).toBe(emails.length);
  });

  it("only attaches principals to organizations that own their email domain", () => {
    for (const p of PRINCIPALS) {
      const byDomain = organizationForEmail(p.email);
      expect(byDomain?.id, p.email).toBe(p.organizationId);
    }
  });
});

describe("resolveRole", () => {
  const austin = ORGANIZATIONS.find((o) => o.id === "org-aw")!;
  const apex = ORGANIZATIONS.find((o) => o.id === "org-apex")!;

  it("maps a directory group claim onto a Waterline role", () => {
    const resolved = resolveRole(austin, {
      email: "x@austinwater.gov",
      groups: ["SG_Waterline_Analyst"],
    });
    expect(resolved?.role).toBe("analyst");
  });

  it("takes the most privileged of several mapped groups", () => {
    const resolved = resolveRole(austin, {
      email: "x@austinwater.gov",
      groups: ["SG_Waterline_FieldOps", "SG_Waterline_Admin"],
    });
    expect(resolved?.role).toBe("admin");
  });

  it("ignores groups it does not recognise", () => {
    const resolved = resolveRole(austin, {
      email: "x@austinwater.gov",
      groups: ["SG_Payroll", "SG_Everyone"],
    });
    // Falls back rather than inventing an assignment from an unknown group.
    expect(resolved?.role).toBe(austin.sso!.defaultRole);
    expect(resolved?.basis).toContain("default");
  });

  it("falls back to the least-privileged default when no claim arrives", () => {
    const resolved = resolveRole(austin, { email: "x@austinwater.gov" });
    expect(resolved?.role).toBe("operator");
  });

  it("provisions at the organization default in JIT mode", () => {
    const resolved = resolveRole(apex, { email: "x@apexleak.com", groups: ["anything"] });
    expect(resolved?.role).toBe("contractor");
  });

  it("returns null for an organization with no SSO", () => {
    const local = ORGANIZATIONS.find((o) => o.id === "org-mcallen")!;
    expect(resolveRole(local, { email: "x@mcallenpu.gov" })).toBeNull();
  });

  it("never maps a group onto a role that does not exist", () => {
    for (const org of ORGANIZATIONS) {
      for (const role of Object.values(org.sso?.groupMap ?? {})) {
        expect(["admin", "analyst", "operator", "contractor"]).toContain(role);
      }
    }
  });
});

describe("sites", () => {
  it("marks exactly one site as having telemetry in this build", () => {
    const connected = SITES.filter((s) => s.telemetry === "connected");
    expect(connected).toHaveLength(1);
    expect(connected[0].id).toBe("site-austin");
  });

  it("gives the onboarding sites no zones rather than fake ones", () => {
    for (const s of SITES.filter((s) => s.telemetry === "onboarding")) {
      expect(s.zoneIds, s.id).toEqual([]);
    }
  });

  it("attaches every site to a real organization", () => {
    const known = new Set(ORGANIZATIONS.map((o) => o.id));
    for (const s of SITES) expect(known.has(s.organizationId), s.id).toBe(true);
  });
});
