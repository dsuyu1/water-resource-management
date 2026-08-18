// The audit trail. Settings sells data residency, retention, encryption and a
// permission matrix; this is the record of who exercised any of it.
//
// The chain check at the top is the point. An audit log nobody can verify is
// a list, and a list is not evidence.

import { useMemo, useState } from "react";
import { useApp } from "../state/AppState";
import {
  DataTable, HAIRLINE, Label, Modal, Mono, Notice, PageHeader,
  SegmentedToggle, StatRow, StatTile, Tag, TextButton, type Column,
} from "../components/strata/Primitives";
import {
  AUDIT_ACTION_LABEL, isGovernance, verifyChain, type AuditEvent,
} from "../lib/audit";
import { can } from "../lib/rbac";
import { dateTime, relative } from "../lib/format";

type Scope = "all" | "governance";

export function AuditView() {
  const { audit, role, storage, storedKb, logAudit } = useApp();
  const [scope, setScope] = useState<Scope>("governance");
  const [selected, setSelected] = useState<AuditEvent | null>(null);

  const chain = useMemo(() => verifyChain(audit), [audit]);

  const rows = useMemo(() => {
    const filtered = scope === "governance" ? audit.filter((e) => isGovernance(e.action)) : audit;
    // Newest first — the question is almost always "what just happened".
    return [...filtered].reverse();
  }, [audit, scope]);

  const governanceCount = audit.filter((e) => isGovernance(e.action)).length;
  const actors = new Set(audit.map((e) => e.actor)).size;

  const columns: Column<AuditEvent>[] = [
    {
      key: "at", header: "When", width: 150,
      render: (e) => (
        <div className="flex flex-col" style={{ gap: 2 }}>
          <Mono>{dateTime(e.at)}</Mono>
          <Label style={{ fontSize: 10 }}>{relative(e.at)}</Label>
        </div>
      ),
      sort: (e) => e.at.getTime(),
    },
    {
      key: "actor", header: "Who", width: 150,
      render: (e) => (
        <div className="flex flex-col" style={{ gap: 2 }}>
          <span>{e.actor}</span>
          <Label style={{ fontSize: 10 }}>{e.actorRole}</Label>
        </div>
      ),
      sort: (e) => e.actor,
    },
    {
      key: "action", header: "Action", width: 190,
      render: (e) => (
        <div className="flex items-center" style={{ gap: 8 }}>
          <span>{AUDIT_ACTION_LABEL[e.action]}</span>
          {isGovernance(e.action) && <Tag tone="#F0A02E">GOV</Tag>}
        </div>
      ),
      sort: (e) => e.action,
    },
    { key: "target", header: "Target", render: (e) => <Label>{e.target}</Label> },
    {
      key: "change", header: "Change", width: 200,
      render: (e) =>
        e.before !== undefined || e.after !== undefined ? (
          <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>
            {e.before ?? "—"} → <span style={{ color: "var(--strata-ink)" }}>{e.after ?? "—"}</span>
          </Mono>
        ) : (
          <Label>—</Label>
        ),
    },
    {
      key: "outcome", header: "", width: 34,
      render: (e) =>
        e.outcome === "denied"
          ? <span title="Denied" style={{ color: "#D6342A" }}>✕</span>
          : <span title="Applied" style={{ color: "#5BA834" }}>✓</span>,
    },
  ];

  return (
    <div style={{ padding: "0 0 56px" }}>
      <PageHeader
        title="Audit trail"
        subtitle="Every change to tenant policy, access and detector tuning, hash-chained so an edit is detectable."
        right={
          <div className="flex items-center" style={{ gap: 12 }}>
            <SegmentedToggle
              options={[
                { key: "governance", label: "Governance" },
                { key: "all", label: "Everything" },
              ]}
              value={scope}
              onChange={(v) => setScope(v as Scope)}
            />
            {can(role, "data:export") && (
              <TextButton
                onClick={() => {
                  exportAudit(rows);
                  logAudit({
                    action: "data:export",
                    target: "Audit trail",
                    detail: `Exported ${rows.length} entries to CSV.`,
                  });
                }}
              >
                Export CSV
              </TextButton>
            )}
          </div>
        }
      />

      <div style={{ padding: "0 28px" }} className="flex flex-col">
        <div style={{ marginBottom: 28 }}>
          <StatRow>
            <StatTile label="Entries" value={audit.length.toLocaleString()} />
            <StatTile label="Governance events" value={governanceCount.toLocaleString()} />
            <StatTile label="Distinct actors" value={String(actors)} />
            <StatTile
              label="Chain"
              value={chain.intact ? "Intact" : "Broken"}
              sub={chain.intact ? `${chain.checked} entries verified` : `First mismatch at entry ${chain.brokenAt + 1}`}
              score={chain.intact ? 0 : 10}
              tip="Each entry hashes its own contents together with the previous entry's hash. Editing, removing or reordering any entry breaks every hash after it."
            />
          </StatRow>
        </div>

        {!chain.intact && (
          <div style={{ marginBottom: 20 }}>
            <Notice tone="error">
              The audit chain does not verify from entry {chain.brokenAt + 1} onward. Stored entries
              have been altered outside the application.
            </Notice>
          </div>
        )}

        <DataTable
          caption="Audit trail, newest first"
          rows={rows}
          columns={columns}
          rowKey={(e) => e.id}
          onRowClick={setSelected}
          empty="No events recorded under this filter."
        />

        <div style={{ marginTop: 24 }}>
          <Notice tone="warn">
            This log is written and held in the browser, which means the application is the
            custodian of its own audit record — enough to demonstrate the shape, not enough to rely
            on. In a real deployment these entries are written server-side in the same transaction
            as the change they describe. Current retention policy: {storage.retentionDays} days,{" "}
            {storage.mode} storage. Local snapshot is {storedKb} KB.
          </Notice>
        </div>
      </div>

      {selected && (
        <Modal
          title={AUDIT_ACTION_LABEL[selected.action]}
          subtitle={`${selected.actor} · ${dateTime(selected.at)}`}
          onClose={() => setSelected(null)}
        >
          <div className="flex flex-col" style={{ gap: 16 }}>
            {([
              ["Actor", selected.actor],
              ["Role at the time", selected.actorRole],
              ["Target", selected.target],
              ["Outcome", selected.outcome === "denied" ? "Denied" : "Applied"],
              ["Before", selected.before ?? "—"],
              ["After", selected.after ?? "—"],
            ] as const).map(([label, value]) => (
              <div
                key={label}
                className="flex items-center justify-between"
                style={{ gap: 16, paddingBottom: 8, borderBottom: HAIRLINE }}
              >
                <Label>{label}</Label>
                <span style={{ fontSize: 13, color: "var(--strata-ink)", textAlign: "right" }}>{value}</span>
              </div>
            ))}

            <div className="flex flex-col" style={{ gap: 6 }}>
              <Label>Detail</Label>
              <span style={{ fontSize: 14, lineHeight: "21px", color: "var(--strata-ink)" }}>
                {selected.detail}
              </span>
            </div>

            <div className="flex flex-col" style={{ gap: 6, background: "var(--chrome-bg)", padding: 14, borderRadius: 6 }}>
              <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Chain</Label>
              <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>prev {selected.prevHash}</Mono>
              <Mono style={{ fontSize: 11 }}>this {selected.hash}</Mono>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function exportAudit(rows: AuditEvent[]) {
  const head = ["timestamp", "actor", "role", "action", "target", "detail", "before", "after", "outcome", "hash", "prev_hash"];
  const csv = rows.map((e) =>
    [
      e.at.toISOString(), e.actor, e.actorRole, e.action, e.target, e.detail,
      e.before ?? "", e.after ?? "", e.outcome, e.hash, e.prevHash,
    ]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(","),
  );
  const blob = new Blob([[head.join(","), ...csv].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `waterline-audit-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
