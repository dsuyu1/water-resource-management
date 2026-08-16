import { useApp } from "../state/AppState";
import { PageHeader, SectionTitle, Label, HAIRLINE, FONT_LABEL } from "../components/strata/Primitives";
import { roleDef, seesAllZones, visibleZones } from "../lib/rbac";
import { Shield, Key, Users } from "lucide-react";

export function ProfileView() {
  const { user, role, crmUsers, crmOrgs } = useApp();
  const def = roleDef(role as any);
  const me = crmUsers.find(u => u.name === user.name);

  const zones = seesAllZones(role as any) ? "All pressure zones" : `${visibleZones(role as any).length} zones (${visibleZones(role as any).join(", ")})`;

  return (
    <div className="flex flex-col w-full h-full max-w-4xl mx-auto px-6 py-8" style={{ gap: 40 }}>
      <PageHeader 
        title="My Profile" 
        subtitle="Manage your account, groups, and application permissions." 
      />

      <div className="flex flex-col" style={{ gap: 32 }}>
        
        {/* Microsoft 365 Header Card */}
        <div className="flex items-center" style={{ gap: 24, padding: 32, background: "var(--strata-panel)", borderRadius: 12, border: HAIRLINE, boxShadow: "0 4px 12px rgba(0,0,0,0.05)" }}>
          <div style={{ width: 80, height: 80, borderRadius: "50%", background: "var(--strata-ink)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--strata-bg)", fontSize: 32, fontWeight: 500 }}>
            {user.name.charAt(0)}
          </div>
          <div className="flex flex-col" style={{ gap: 4 }}>
            <span style={{ fontSize: 28, fontWeight: 600, color: "var(--strata-ink)" }}>{user.name}</span>
            <span style={{ fontSize: 16, color: "var(--chip-color-strong)" }}>{me?.email ?? `${user.name.replace(" ", ".").toLowerCase()}@austinwater.gov`}</span>
            <span style={{ fontSize: 14, color: "var(--chip-color)", marginTop: 4 }}>{def.name} • {def.org}</span>
          </div>
        </div>

        {/* Entra ID Details */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <SectionTitle>Microsoft Entra ID</SectionTitle>
          <div className="grid grid-cols-2" style={{ gap: 16 }}>
            <div className="flex flex-col" style={{ gap: 8, background: "var(--chrome-bg)", padding: "16px 20px", borderRadius: 8, border: HAIRLINE }}>
              <div className="flex items-center" style={{ gap: 8, color: "var(--chip-color-strong)" }}>
                <Key size={16} />
                <Label>Tenant ID</Label>
              </div>
              <span style={{ fontFamily: "Geist Mono, monospace", fontSize: 14, color: "var(--strata-ink)" }}>austinwater.onmicrosoft.com</span>
            </div>
            <div className="flex flex-col" style={{ gap: 8, background: "var(--chrome-bg)", padding: "16px 20px", borderRadius: 8, border: HAIRLINE }}>
              <div className="flex items-center" style={{ gap: 8, color: "var(--chip-color-strong)" }}>
                <Key size={16} />
                <Label>Object ID</Label>
              </div>
              <span style={{ fontFamily: "Geist Mono, monospace", fontSize: 14, color: "var(--strata-ink)" }}>{me?.entraId ?? "obj-8f92-4b31-9c8e-2d937c"}</span>
            </div>
          </div>
        </div>

        {/* Security Groups */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <SectionTitle>Directory Groups</SectionTitle>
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
          <SectionTitle>Application Permissions</SectionTitle>
          <p style={{ fontSize: 14, color: "var(--chip-color)" }}>Your permissions are automatically provisioned by your Entra ID groups.</p>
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
