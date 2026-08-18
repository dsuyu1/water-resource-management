// ─────────────────────────────────────────────────────────────────────────────
// Sign-in and session.
//
// The flow is email-first — "home-realm discovery" — because in a multi-tenant
// product you cannot know which identity provider to send somebody to until you
// know who they work for, and the only thing they can tell you before
// authenticating is their email address:
//
//   1. Take an email, resolve its domain to an organization.
//   2. That organization's configuration decides what happens next: redirect to
//      their identity provider, offer a password, or offer both.
//   3. If the organization requires SSO, the password path is not offered at
//      all — that policy is why enterprises ask for the feature by name.
//
// WHAT IS REAL HERE AND WHAT IS NOT
//
// The discovery logic is real: domain resolution, the verification gate, the
// SSO-required policy and the group-claim role mapping all execute exactly as
// they would in production. What is simulated is the leg that leaves the
// browser — no identity provider is contacted, no token is issued, and no
// credential is verified. Every screen says so.
// ─────────────────────────────────────────────────────────────────────────────

import {
  discoverSignIn, defaultSiteFor, organizationById, principalByEmail, resolveRole,
  type Organization, type Principal, type SignInMethod,
} from "./tenancy";
import type { Role } from "./rbac";

export interface Session {
  principalId: string;
  /** Site currently being viewed. Always one the principal has a membership at. */
  siteId: string;
  method: "sso" | "password" | "demo";
  /** Organization the principal authenticated against. */
  organizationId: string;
  startedAt: Date;
  /** How the role was arrived at, surfaced on the profile screen. */
  roleBasis: string;
}

// ─── Step one: who are you with ──────────────────────────────────────────────

export interface DiscoveryResult {
  email: string;
  organization: Organization | null;
  method: SignInMethod;
  blockedReason: string | null;
  /** Present when this email matches a seeded demo account. */
  principal: Principal | null;
  /** Why no account was found, when that is the case. */
  notice: string | null;
}

export function discover(email: string): DiscoveryResult {
  const trimmed = email.trim();
  const { organization, method, blockedReason } = discoverSignIn(trimmed);
  const principal = principalByEmail(trimmed);

  let notice: string | null = null;
  if (!organization) {
    notice = "No organization is registered for that email domain. In production this is where you would either reject the sign-in or start a self-service trial.";
  } else if (!principal) {
    notice = `${organization.name} is recognised, but there is no seeded account for that address in this build. Try one of the demo accounts below.`;
  }

  return { email: trimmed, organization, method, blockedReason, principal, notice };
}

// ─── Step two: establish the session ─────────────────────────────────────────

export interface SignInResult {
  session: Session;
  /** Role the principal holds at the landing site. */
  role: Role;
  principal: Principal;
}

export type SignInFailure = { error: string };

export function isFailure(r: SignInResult | SignInFailure): r is SignInFailure {
  return "error" in r;
}

/**
 * Complete a sign-in. `via` is what the user actually chose, and is checked
 * against the organization's policy rather than trusted — a client that offers
 * a password box for an SSO-required org should still be refused.
 */
export function signIn(
  principal: Principal,
  via: "sso" | "password" | "demo",
  preferredSiteId?: string | null,
  now: Date = new Date(),
): SignInResult | SignInFailure {
  const org = organizationById(principal.organizationId);
  if (!org) return { error: "That account is not attached to a known organization." };

  if (via === "password" && org.sso?.required && org.domainVerifiedAt) {
    return { error: `${org.name} requires single sign-on. Password sign-in is disabled for this organization.` };
  }
  if (via === "sso" && !(org.sso && org.domainVerifiedAt)) {
    return { error: `${org.name} does not have a verified single sign-on connection.` };
  }

  const siteId = defaultSiteFor(principal, preferredSiteId);
  if (!siteId) {
    return { error: "That account has no site memberships. Ask an administrator to grant access to a site." };
  }

  const membership = principal.memberships.find((m) => m.siteId === siteId)!;

  // What the identity provider would have told us, and what we make of it.
  let roleBasis = "Assigned directly on the site membership.";
  if (via === "sso" && org.sso) {
    const groups = org.sso.roleMapping === "group-claim"
      ? Object.keys(org.sso.groupMap ?? {}).filter((g) => (org.sso!.groupMap ?? {})[g] === membership.role)
      : [];
    const resolved = resolveRole(org, { email: principal.email, groups });
    if (resolved) roleBasis = resolved.basis;
  }

  return {
    principal,
    role: membership.role,
    session: {
      principalId: principal.id,
      siteId,
      method: via,
      organizationId: org.id,
      startedAt: now,
      roleBasis,
    },
  };
}

/** Label for the button that starts the SSO leg. */
export function ssoButtonLabel(org: Organization): string {
  return org.sso ? `Continue with ${org.sso.displayName}` : "Continue with single sign-on";
}
