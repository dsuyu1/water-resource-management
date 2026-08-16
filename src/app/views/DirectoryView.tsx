import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { useApp } from "../state/AppState";
import {
  DataTable, FONT_LABEL, Label, Modal, PageHeader,
  SolidButton, TextButton, type Column
} from "../components/strata/Primitives";
import { type CrmUser, type CrmOrganization } from "../lib/crm";
import { can } from "../lib/rbac";

export function DirectoryView() {
  const { role, crmUsers, crmOrgs } = useApp();
  const [tab, setTab] = useState<"users" | "orgs">("users");
  const [syncing, setSyncing] = useState(false);
  const [syncModal, setSyncModal] = useState(false);
  
  const [selectedUser, setSelectedUser] = useState<CrmUser | null>(null);
  const [selectedOrg, setSelectedOrg] = useState<CrmOrganization | null>(null);

  const canManage = can(role, "settings:write"); // Just reusing settings role check

  const doSync = () => {
    setSyncing(true);
    setTimeout(() => {
      setSyncing(false);
      setSyncModal(false);
    }, 2500);
  };

  const userColumns: Column<CrmUser>[] = [
    { key: "name", header: "Name", render: (u) => <span style={{ fontWeight: 500 }}>{u.name}</span> },
    { key: "role", header: "Role", render: (u) => u.roleTitle },
    { key: "email", header: "Email", render: (u) => u.email },
    { key: "org", header: "Organization", render: (u) => crmOrgs.find((o) => o.id === u.organizationId)?.name ?? "—" },
  ];

  const orgColumns: Column<CrmOrganization>[] = [
    { key: "name", header: "Organization", render: (o) => <span style={{ fontWeight: 500 }}>{o.name}</span> },
    { key: "type", header: "Type", render: (o) => o.type },
    { key: "users", header: "Users", render: (o) => crmUsers.filter(u => u.organizationId === o.id).length.toString() },
  ];

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        title="Directory"
        subtitle="Manage users and organizations"
        right={
          canManage && (
            <div className="flex gap-3">
              <SolidButton onClick={() => setSyncModal(true)} tone="quiet">
                Sync with Jira
              </SolidButton>
              <SolidButton onClick={() => setSyncModal(true)}>
                Sync with Microsoft 365
              </SolidButton>
            </div>
          )
        }
      />

      <div className="flex-1 p-6 flex flex-col" style={{ gap: 24, maxWidth: 1000, margin: "0 auto", width: "100%" }}>
        <div className="flex" style={{ gap: 16, borderBottom: "1px solid var(--hairline)", paddingBottom: 12 }}>
          <TextButton onClick={() => setTab("users")}>
            <span style={{ color: tab === "users" ? "var(--strata-ink)" : "var(--chip-color)", fontWeight: tab === "users" ? 500 : 400 }}>
              Users ({crmUsers.length})
            </span>
          </TextButton>
          <TextButton onClick={() => setTab("orgs")}>
            <span style={{ color: tab === "orgs" ? "var(--strata-ink)" : "var(--chip-color)", fontWeight: tab === "orgs" ? 500 : 400 }}>
              Organizations ({crmOrgs.length})
            </span>
          </TextButton>
        </div>

        <div>
          {tab === "users" ? (
            <DataTable 
              rows={crmUsers} columns={userColumns} rowKey={(u) => u.id} 
              onRowClick={(u) => setSelectedUser(u)}
            />
          ) : (
            <DataTable 
              rows={crmOrgs} columns={orgColumns} rowKey={(o) => o.id} 
              onRowClick={(o) => setSelectedOrg(o)}
            />
          )}
        </div>
      </div>

      {selectedUser && (
        <Modal title="User Profile" onClose={() => setSelectedUser(null)}>
          <div className="flex flex-col" style={{ gap: 24 }}>
            <div className="flex items-center" style={{ gap: 16 }}>
              <div style={{ width: 48, height: 48, borderRadius: "50%", background: "var(--strata-ink)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--strata-bg)", fontSize: 20 }}>
                {selectedUser.name.charAt(0)}
              </div>
              <div className="flex flex-col">
                <span style={{ fontSize: 18, fontWeight: 500, color: "var(--strata-ink)" }}>{selectedUser.name}</span>
                <span style={{ fontSize: 14, color: "var(--chip-color)" }}>{selectedUser.roleTitle}</span>
              </div>
            </div>

            <div className="flex flex-col" style={{ gap: 12 }}>
              <div className="flex justify-between" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 8 }}>
                <Label>Email</Label>
                <span style={{ fontSize: 14, color: "var(--strata-ink)" }}>{selectedUser.email}</span>
              </div>
              <div className="flex justify-between" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 8 }}>
                <Label>Organization</Label>
                <span style={{ fontSize: 14, color: "var(--strata-ink)" }}>
                  {crmOrgs.find(o => o.id === selectedUser.organizationId)?.name ?? "Internal"}
                </span>
              </div>
              <div className="flex justify-between" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 8 }}>
                <Label>Microsoft 365 / Entra ID</Label>
                {selectedUser.entraId ? (
                  <span style={{ fontSize: 13, color: "#5BA834", background: "#5BA83420", padding: "2px 8px", borderRadius: 12 }}>{selectedUser.entraId}</span>
                ) : (
                  <span style={{ fontSize: 13, color: "var(--chip-color)" }}>Not linked</span>
                )}
              </div>
              <div className="flex justify-between" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 8 }}>
                <Label>Jira Account</Label>
                <span style={{ fontSize: 13, color: "#5BA834", background: "#5BA83420", padding: "2px 8px", borderRadius: 12 }}>Linked</span>
              </div>
            </div>

            <div className="flex justify-end" style={{ marginTop: 8 }}>
              <TextButton onClick={() => {}} style={{ gap: 6, display: "flex", alignItems: "center" }}>
                <span>View in Jira</span>
                <ExternalLink size={14} />
              </TextButton>
            </div>
          </div>
        </Modal>
      )}

      {selectedOrg && (
        <Modal title="Organization Profile" onClose={() => setSelectedOrg(null)}>
          <div className="flex flex-col" style={{ gap: 24 }}>
            <div className="flex flex-col">
              <span style={{ fontSize: 18, fontWeight: 500, color: "var(--strata-ink)" }}>{selectedOrg.name}</span>
              <span style={{ fontSize: 14, color: "var(--chip-color)" }}>{selectedOrg.type} • ID: {selectedOrg.id}</span>
            </div>

            <div className="flex flex-col" style={{ gap: 8 }}>
              <Label>Associated Users</Label>
              <div className="flex flex-col" style={{ gap: 4, background: "var(--chrome-bg)", padding: 8, borderRadius: 6, border: "1px solid var(--hairline)", maxHeight: 200, overflowY: "auto" }}>
                {crmUsers.filter(u => u.organizationId === selectedOrg.id).length > 0 ? (
                  crmUsers.filter(u => u.organizationId === selectedOrg.id).map(u => (
                    <div key={u.id} className="flex justify-between items-center" style={{ padding: "4px 8px", background: "var(--strata-bg)", borderRadius: 4 }}>
                      <span style={{ fontSize: 14, color: "var(--strata-ink)" }}>{u.name}</span>
                      <span style={{ fontSize: 12, color: "var(--chip-color)" }}>{u.roleTitle}</span>
                    </div>
                  ))
                ) : (
                  <span style={{ fontSize: 13, color: "var(--chip-color)", padding: 8 }}>No users in this organization.</span>
                )}
              </div>
            </div>

            <div className="flex justify-end" style={{ marginTop: 8 }}>
              <TextButton onClick={() => {}} style={{ gap: 6, display: "flex", alignItems: "center" }}>
                <span>View in Jira</span>
                <ExternalLink size={14} />
              </TextButton>
            </div>
          </div>
        </Modal>
      )}

      {syncModal && (
        <Modal title="Sync Directory Integrations" onClose={() => setSyncModal(false)}>
          <div className="flex flex-col" style={{ gap: 24 }}>
            <p style={{ fontSize: 14, color: "var(--chip-color)" }}>
              Import and sync users from Microsoft Entra ID (Microsoft 365) or Jira Service Management. Active Directory object IDs will be mapped to local accounts.
            </p>
            <div className="flex flex-col" style={{ gap: 8 }}>
              <Label>Microsoft 365 Tenant ID</Label>
              <div style={{ background: "var(--chrome-bg)", padding: "10px 14px", borderRadius: 4, fontFamily: FONT_LABEL, fontSize: 13, border: "1px solid var(--hairline)" }}>
                austinwater.onmicrosoft.com
              </div>
            </div>
            
            <div className="flex justify-end" style={{ gap: 12, marginTop: 12 }}>
              <TextButton onClick={() => setSyncModal(false)}>Cancel</TextButton>
              <SolidButton onClick={doSync} disabled={syncing}>
                {syncing ? "Syncing (11/11)..." : "Start Sync"}
              </SolidButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
