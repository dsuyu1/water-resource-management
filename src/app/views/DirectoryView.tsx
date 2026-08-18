// Staff, contractors and customer contacts, and the identity integrations that
// would populate them.
//
// The Entra ID and Jira integrations here are SIMULATED — see the notice in the
// sync dialog and the badges on each profile. The rest of this project is
// careful to label what is real (the digitisation pipeline says so in its own
// UI), and identity is the last thing to be coy about with a public utility
// evaluating whether SSO actually works.

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { useApp } from "../state/AppState";
import {
  DataTable, FONT_LABEL, Label, Modal, Notice, PageHeader,
  SolidButton, Tag, TextButton, type Column
} from "../components/strata/Primitives";
import { type CrmUser, type CrmOrganization } from "../lib/crm";
import {
  ORGANIZATIONS, SITES, SSO_PROVIDER_LABEL, type Organization,
} from "../lib/tenancy";
import { can } from "../lib/rbac";
import { shortDate } from "../lib/format";
import { DataTable as Table } from "../components/strata/Primitives";

/**
 * Identity posture per organization: which domains they own, whether ownership
 * is proven, and how roles are decided for people arriving from their IdP.
 *
 * The verification column is the one that matters. An organization can claim a
 * domain during onboarding, but until ownership is proven, enabling SSO against
 * it would mean the claim itself is enough to intercept that domain's sign-ins.
 */
function IdentityTab() {
  const columns: Column<Organization>[] = [
    {
      key: "name", header: "Organization",
      render: (o) => (
        <div className="flex flex-col" style={{ gap: 2 }}>
          <span style={{ fontWeight: 500 }}>{o.name}</span>
          <Label style={{ fontSize: 11 }}>{o.kind}</Label>
        </div>
      ),
      sort: (o) => o.name,
    },
    {
      key: "domains", header: "Email domains",
      render: (o) => (
        <span style={{ fontFamily: "Geist Mono, monospace", fontSize: 12 }}>{o.domains.join(", ")}</span>
      ),
    },
    {
      key: "verified", header: "Domain ownership", width: 160,
      render: (o) => (o.domainVerifiedAt
        ? <Tag tone="#5BA834">Verified {shortDate(o.domainVerifiedAt)}</Tag>
        : <Tag tone="#F0A02E">Unverified</Tag>),
      sort: (o) => (o.domainVerifiedAt ? 1 : 0),
    },
    {
      key: "sso", header: "Sign-in", width: 190,
      render: (o) => {
        if (!o.sso) return <Label>Password only</Label>;
        if (!o.domainVerifiedAt) return <Label style={{ color: "#F0A02E" }}>Blocked — domain unproven</Label>;
        return (
          <div className="flex flex-col" style={{ gap: 2 }}>
            <span style={{ fontSize: 13 }}>{SSO_PROVIDER_LABEL[o.sso.provider]}</span>
            <Label style={{ fontSize: 11 }}>{o.sso.required ? "SSO required" : "SSO optional"}</Label>
          </div>
        );
      },
    },
    {
      key: "roles", header: "Role assignment", width: 200,
      render: (o) => {
        if (!o.sso) return <Label>—</Label>;
        return o.sso.roleMapping === "group-claim"
          ? <Label style={{ fontSize: 11 }}>
              Mapped from {Object.keys(o.sso.groupMap ?? {}).length} directory groups
            </Label>
          : <Label style={{ fontSize: 11 }}>
              Provisioned on first sign-in as {o.sso.defaultRole}
            </Label>;
      },
    },
    {
      key: "sites", header: "Sites", width: 80, align: "right",
      render: (o) => <span>{SITES.filter((s) => s.organizationId === o.id).length || "—"}</span>,
    },
  ];

  return (
    <div className="flex flex-col" style={{ gap: 20 }}>
      <Table caption="Organizations and their identity configuration" rows={ORGANIZATIONS} columns={columns} rowKey={(o) => o.id} />
      <Notice>
        Waterline never asks a customer's directory to know what a Waterline role is. Their
        directory reports which of <em>their</em> groups somebody belongs to; the mapping onto our
        roles is configuration held here. Organizations that have not set that up get the
        least-privileged role on first sign-in, and an administrator at that utility promotes from
        there.
      </Notice>
    </div>
  );
}

export function DirectoryView() {
  const { role, crmUsers, crmOrgs, logAudit } = useApp();
  const [tab, setTab] = useState<"users" | "orgs" | "identity">("users");
  const [syncing, setSyncing] = useState(false);
  const [syncModal, setSyncModal] = useState<"entra" | "jira" | null>(null);

  const [selectedUser, setSelectedUser] = useState<CrmUser | null>(null);
  const [selectedOrg, setSelectedOrg] = useState<CrmOrganization | null>(null);

  const canManage = can(role, "directory:manage");

  const doSync = () => {
    const provider = syncModal === "jira" ? "Jira Service Management" : "Microsoft Entra ID";
    setSyncing(true);
    setTimeout(() => {
      setSyncing(false);
      setSyncModal(null);
      logAudit({
        action: "directory:sync",
        target: provider,
        detail: `Simulated sync — ${crmUsers.length} accounts matched. No external call was made.`,
      });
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
              <SolidButton onClick={() => setSyncModal("jira")} tone="quiet">
                Sync with Jira
              </SolidButton>
              <SolidButton onClick={() => setSyncModal("entra")}>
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
          <TextButton onClick={() => setTab("identity")}>
            <span style={{ color: tab === "identity" ? "var(--strata-ink)" : "var(--chip-color)", fontWeight: tab === "identity" ? 500 : 400 }}>
              Identity &amp; SSO ({ORGANIZATIONS.length})
            </span>
          </TextButton>
        </div>

        <div>
          {tab === "users" && (
            <DataTable
              caption="Directory users"
              rows={crmUsers} columns={userColumns} rowKey={(u) => u.id}
              onRowClick={(u) => setSelectedUser(u)}
            />
          )}
          {tab === "orgs" && (
            <DataTable
              caption="Directory organizations"
              rows={crmOrgs} columns={orgColumns} rowKey={(o) => o.id}
              onRowClick={(o) => setSelectedOrg(o)}
            />
          )}
          {tab === "identity" && <IdentityTab />}
        </div>

        <Notice tone="warn">
          Identity integrations on this screen are simulated. Accounts are seeded locally, no
          Entra ID or Jira tenant is contacted, and the sync button runs a timer rather than a
          directory query. Single sign-on is not wired up.
        </Notice>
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
                  <span style={{ fontSize: 13, color: "var(--strata-ink)" }}>{selectedUser.entraId}</span>
                ) : (
                  <span style={{ fontSize: 13, color: "var(--chip-color)" }}>Not linked</span>
                )}
              </div>
              <div className="flex justify-between items-center" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 8 }}>
                <Label>Jira account</Label>
                <Tag tone="var(--chip-color)">Not connected</Tag>
              </div>
            </div>

            <Notice tone="warn">
              This profile is seeded local data. No identity provider is connected, so the link
              status above reflects nothing about the real account.
            </Notice>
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

          </div>
        </Modal>
      )}

      {syncModal && (
        <Modal
          title={syncModal === "jira" ? "Sync with Jira Service Management" : "Sync with Microsoft Entra ID"}
          subtitle="Simulated — no external system is contacted"
          onClose={() => setSyncModal(null)}
        >
          <div className="flex flex-col" style={{ gap: 22 }}>
            <Notice tone="warn">
              This is a demonstration of the sync workflow, not a working integration. Running it
              waits, writes an audit entry, and changes nothing else. Wiring up the real thing means
              an OAuth app registration and a Graph or Jira REST client, neither of which exists yet.
            </Notice>

            <p style={{ fontSize: 14, lineHeight: "21px", color: "var(--strata-ink)" }}>
              Once connected, accounts would be imported from{" "}
              {syncModal === "jira" ? "Jira Service Management" : "Microsoft Entra ID"} and directory
              object IDs mapped onto local records, so role assignment follows the group membership
              the utility already maintains.
            </p>

            <div className="flex flex-col" style={{ gap: 8 }}>
              <Label>{syncModal === "jira" ? "Jira site" : "Microsoft 365 tenant"}</Label>
              <div style={{ background: "var(--chrome-bg)", padding: "10px 14px", borderRadius: 4, fontFamily: FONT_LABEL, fontSize: 13, border: "1px solid var(--hairline)", color: "var(--chip-color)" }}>
                {syncModal === "jira" ? "not configured" : "not configured"}
              </div>
            </div>

            <div className="flex justify-end" style={{ gap: 12, marginTop: 4 }}>
              <TextButton onClick={() => setSyncModal(null)}>Cancel</TextButton>
              <SolidButton onClick={doSync} disabled={syncing}>
                {syncing ? "Running simulation…" : "Run simulated sync"}
              </SolidButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
