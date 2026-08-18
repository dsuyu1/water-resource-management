import { useApp } from "../state/AppState";
import {
  PageHeader, SectionTitle, Label, Notice, SolidButton, HAIRLINE, FONT_LABEL,
} from "../components/strata/Primitives";
import { roleDef } from "../lib/rbac";
import { SSO_PROVIDER_LABEL, organizationById, siteById } from "../lib/tenancy";
import { Shield, Key, Users, MapPin } from "lucide-react";

export function ProfileView() {
  const { user, role, scope, principal, session, site, signOut } = useApp();
  const def = roleDef(role);
  const org = principal ? organizationById(principal.organizationId) : undefined;

  const zones = scope.allZones
    ? "All pressure zones at this site"
    : `${scope.zoneIds.length} zones (${scope.zoneIds.join(", ")})`;

  return (
    <div className="flex flex-col w-full h-full max-w-4xl mx-auto px-6 py-8" style={{ gap: 40 }}>
      <PageHeader
        title="My Profile"
        subtitle="Your account, the sites it reaches, and the permissions each membership grants."
        right={<SolidButton tone="quiet" onClick={signOut}>Sign out</SolidButton>}
      />

      <div className="flex flex-col" style={{ gap: 32 }}>
        
        {/* Microsoft 365 Header Card */}
        <div className="flex items-center" style={{ gap: 24, padding: 32, background: "var(--strata-panel)", borderRadius: 12, border: HAIRLINE, boxShadow: "0 4px 12px rgba(0,0,0,0.05)" }}>
          <div style={{ width: 80, height: 80, borderRadius: "50%", background: "var(--strata-ink)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--strata-bg)", fontSize: 32, fontWeight: 500 }}>
            {user.name.charAt(0)}
          </div>
          <div className="flex flex-col" style={{ gap: 4 }}>
            <span style={{ fontSize: 28, fontWeight: 600, color: "var(--strata-ink)" }}>{user.name}</span>
            <span style={{ fontSize: 16, color: "var(--chip-color-strong)" }}>{principal?.email ?? "—"}</span>
            <span style={{ fontSize: 14, color: "var(--chip-color)", marginTop: 4 }}>
              {principal?.jobTitle} · {org?.name}
            </span>
          </div>
        </div>

        {/* Sites — the multi-site model made concrete */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <SectionTitle>Site access</SectionTitle>
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>
            One account, one sign-in. Role and zone scope are properties of each membership, not
            of you — which is why the same person can be an analyst at one utility and a
            contractor at another.
          </Label>
          <div className="flex flex-col" style={{ border: HAIRLINE, borderRadius: 8, overflow: "hidden" }}>
            {(principal?.memberships ?? []).map((m, i, arr) => {
              const s = siteById(m.siteId);
              const active = m.siteId === site?.id;
              return (
                <div
                  key={m.siteId}
                  className="flex items-center justify-between"
                  style={{
                    padding: "16px 20px",
                    background: active ? "var(--chrome-bg)" : "var(--strata-panel)",
                    borderBottom: i === arr.length - 1 ? "none" : HAIRLINE,
                    gap: 16,
                  }}
                >
                  <div className="flex items-center" style={{ gap: 16, minWidth: 0 }}>
                    <div style={{ background: "var(--chrome-bg)", padding: 8, borderRadius: "50%", color: "var(--chip-color-strong)" }}>
                      <MapPin size={16} />
                    </div>
                    <div className="flex flex-col" style={{ gap: 4, minWidth: 0 }}>
                      <span style={{ fontFamily: FONT_LABEL, fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>
                        {s?.utilityName ?? m.siteId}
                        {active && <span style={{ color: "var(--chip-color)", fontWeight: 400 }}> · viewing</span>}
                      </span>
                      <span style={{ fontSize: 13, color: "var(--chip-color)" }}>
                        {roleDef(m.role).name}
                        {" · "}
                        {m.zoneIds.length === 0 ? "all zones" : `${m.zoneIds.length} zones`}
                        {s?.telemetry === "onboarding" && " · telemetry not connected"}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Identity provider */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <SectionTitle>Identity provider</SectionTitle>
          <Notice tone="warn">
            Simulated. Domain routing and the role mapping below are real logic, but no identity
            provider was contacted and no credential was verified for this session.
          </Notice>
          <div className="grid grid-cols-2" style={{ gap: 16 }}>
            <div className="flex flex-col" style={{ gap: 8, background: "var(--chrome-bg)", padding: "16px 20px", borderRadius: 8, border: HAIRLINE }}>
              <div className="flex items-center" style={{ gap: 8, color: "var(--chip-color-strong)" }}>
                <Key size={16} />
                <Label>Authenticated against</Label>
              </div>
              <span style={{ fontFamily: "Geist Mono, monospace", fontSize: 13, color: "var(--strata-ink)" }}>
                {org?.sso ? SSO_PROVIDER_LABEL[org.sso.provider] : "Password"}
              </span>
              <Label style={{ fontSize: 11 }}>{org?.name}</Label>
            </div>
            <div className="flex flex-col" style={{ gap: 8, background: "var(--chrome-bg)", padding: "16px 20px", borderRadius: 8, border: HAIRLINE }}>
              <div className="flex items-center" style={{ gap: 8, color: "var(--chip-color-strong)" }}>
                <Key size={16} />
                <Label>How your role was decided</Label>
              </div>
              <span style={{ fontSize: 13, color: "var(--strata-ink)", lineHeight: "19px" }}>
                {session?.roleBasis ?? "—"}
              </span>
            </div>
          </div>
        </div>

        {/* Security Groups */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <SectionTitle>Directory groups</SectionTitle>
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>
            Illustrative. Your organization keeps these in its own directory; Waterline maps them
            onto its roles rather than asking your directory to know what a Waterline role is.
          </Label>
          <div className="flex flex-col" style={{ border: HAIRLINE, borderRadius: 8, overflow: "hidden" }}>
            {[
              { name: "SG_All_Employees", desc: "General access to company resources." },
              { name: `SG_WaterOps_${role}`, desc: "Access to Water Operations applications and dashboards." },
              { name: "DL_Austin_Facilities", desc: "Distribution list for facility announcements." }
            ].map((g, i) => (
              <div key={i} className="flex items-center" style={{ padding: "16px 20px", background: "var(--strata-panel)", borderBottom: i === 2 ? "none" : HAIRLINE, gap: 16 }}>
                <div style={{ background: "var(--chrome-bg)", padding: 8, borderRadius: "50%", color: "var(--chip-color-strong)" }}>
                  <Users size={16} />
                </div>
                <div className="flex flex-col" style={{ gap: 4 }}>
                  <span style={{ fontFamily: FONT_LABEL, fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>{g.name}</span>
                  <span style={{ fontSize: 13, color: "var(--chip-color)" }}>{g.desc}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* App Permissions */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <SectionTitle>Application permissions</SectionTitle>
          <p style={{ fontSize: 14, color: "var(--chip-color)" }}>
            What this role can do, and how much of the network it can see. Enforced in the UI by
            lib/rbac.ts — in a real deployment the same checks belong on the server too.
          </p>
          <div className="flex flex-col" style={{ border: HAIRLINE, borderRadius: 8, overflow: "hidden" }}>
            <div className="flex items-center" style={{ padding: "16px 20px", background: "var(--strata-panel)", borderBottom: HAIRLINE, gap: 16 }}>
              <div style={{ background: "#5BA83420", padding: 8, borderRadius: "50%", color: "#5BA834" }}>
                <Shield size={16} />
              </div>
              <div className="flex flex-col" style={{ gap: 4 }}>
                <span style={{ fontFamily: FONT_LABEL, fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>Assigned Role</span>
                <span style={{ fontSize: 13, color: "var(--strata-ink)" }}>{def.name}</span>
              </div>
            </div>
            <div className="flex items-center" style={{ padding: "16px 20px", background: "var(--strata-panel)", gap: 16 }}>
              <div style={{ width: 32 }} /> {/* spacer */}
              <div className="flex flex-col" style={{ gap: 4 }}>
                <span style={{ fontFamily: FONT_LABEL, fontSize: 14, fontWeight: 500, color: "var(--strata-ink)" }}>Data Visibility</span>
                <span style={{ fontSize: 13, color: "var(--strata-ink)" }}>{zones}</span>
              </div>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
