// Compliance: the obligations register, the IWA/AWWA water audit, and the
// record of what was filed.
//
// The audit is the point of this view. The overview panel's "produced minus
// billed" is a headline, not a return — this splits the same volume into the
// components the audit form actually asks for, grades how well each one is
// known, and refuses to present a number the grades do not support.

import { useMemo, useState } from "react";
import { useApp } from "../state/AppState";
import {
  DataTable, HAIRLINE, Label, Modal, Mono, Notice, PageHeader, SectionTitle,
  SegmentedToggle, SolidButton, StatRow, StatTile, Tag, TextButton, type Column,
} from "../components/strata/Primitives";
import {
  CADENCE_LABEL, MAINS_MILES, MIN_SERVICE_TARGET_PSI, NOMINAL_PRESSURE_PSI,
  OBLIGATION_STATUS_LABEL, SERVICE_CONNECTIONS, auditForPeriod, auditWarnings,
  buildSubmission, daysUntil, gradeBand, iliBand, obligationUrgency,
  pressureOpportunities, verifySubmission,
  type AuditInput, type Obligation, type PressureOpportunity, type Submission, type WaterAudit,
} from "../lib/compliance";
import { runDetectors, totalLeakLossGpd } from "../lib/anomaly";
import { METERS_BY_ID } from "../lib/network";
import { can } from "../lib/rbac";
import { gpd, shortDate } from "../lib/format";

type Tab = "obligations" | "audit" | "submissions";

const PERIODS = [
  { key: "365", label: "12 months" },
  { key: "180", label: "6 months" },
  { key: "90", label: "90 days" },
];

export function ComplianceView() {
  const { role } = useApp();
  const [tab, setTab] = useState<Tab>("obligations");

  return (
    <div style={{ padding: "0 0 56px" }}>
      <PageHeader
        title="Compliance"
        subtitle="What is due, to whom, and the numbers behind it. Returns are generated from the same telemetry the detectors read, and frozen when filed."
        right={
          <SegmentedToggle
            options={[
              { key: "obligations", label: "Register" },
              { key: "audit", label: "Water audit" },
              { key: "submissions", label: "Submissions" },
            ]}
            value={tab}
            onChange={(v) => setTab(v as Tab)}
          />
        }
      />

      <div style={{ padding: "0 28px" }}>
        {tab === "obligations" && <ObligationsTab />}
        {tab === "audit" && <AuditTab canGenerate={can(role, "compliance:generate")} />}
        {tab === "submissions" && <SubmissionsTab canSubmit={can(role, "compliance:submit")} />}
      </div>
    </div>
  );
}

// ─── Register ────────────────────────────────────────────────────────────────

const URGENCY_TONE: Record<string, string> = {
  overdue: "#D6342A",
  "due-soon": "#F0A02E",
  scheduled: "var(--chip-color)",
  done: "#5BA834",
};

const URGENCY_LABEL: Record<string, string> = {
  overdue: "Overdue",
  "due-soon": "Due soon",
  scheduled: "Scheduled",
  done: "Filed",
};

function ObligationsTab() {
  const { obligations, setObligationStatus, role } = useApp();
  const [selected, setSelected] = useState<Obligation | null>(null);
  const now = new Date();

  const sorted = useMemo(
    () => [...obligations].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()),
    [obligations],
  );

  const overdue = sorted.filter((o) => obligationUrgency(o, now) === "overdue").length;
  const soon = sorted.filter((o) => obligationUrgency(o, now) === "due-soon").length;

  const columns: Column<Obligation>[] = [
    {
      key: "code", header: "Code", width: 70,
      render: (o) => <Mono style={{ fontWeight: 500 }}>{o.code}</Mono>,
      sort: (o) => o.code,
    },
    { key: "name", header: "Return", render: (o) => o.name, sort: (o) => o.name },
    { key: "authority", header: "Filed with", render: (o) => <Label>{o.authority}</Label> },
    { key: "cadence", header: "Cadence", width: 110, render: (o) => <Label>{CADENCE_LABEL[o.cadence]}</Label> },
    { key: "owner", header: "Owner", width: 120, render: (o) => o.owner, sort: (o) => o.owner },
    {
      key: "due", header: "Due", width: 130, align: "right",
      sort: (o) => o.dueAt.getTime(),
      render: (o) => {
        const urgency = obligationUrgency(o, now);
        const days = daysUntil(o.dueAt, now);
        return (
          <div className="flex flex-col items-end" style={{ gap: 2 }}>
            <Mono>{shortDate(o.dueAt)}</Mono>
            <Label style={{ fontSize: 10, color: URGENCY_TONE[urgency] }}>
              {urgency === "done"
                ? "Filed"
                : days < 0 ? `${Math.abs(days)} d overdue` : `${days} d`}
            </Label>
          </div>
        );
      },
    },
    {
      key: "status", header: "Status", width: 120,
      render: (o) => (
        <Tag tone={URGENCY_TONE[obligationUrgency(o, now)]}>
          {OBLIGATION_STATUS_LABEL[o.status]}
        </Tag>
      ),
    },
  ];

  return (
    <div className="flex flex-col" style={{ gap: 28 }}>
      <StatRow>
        <StatTile label="Obligations tracked" value={String(obligations.length)} />
        <StatTile label="Overdue" value={String(overdue)} score={overdue > 0 ? 9 : 0} />
        <StatTile label="Due within 30 days" value={String(soon)} score={soon > 0 ? 5 : 0} />
        <StatTile
          label="Generated here"
          value={String(obligations.filter((o) => o.generator).length)}
          sub="The rest are tracked only"
        />
      </StatRow>

      <DataTable
        caption="Regulatory obligations, soonest due first"
        rows={sorted}
        columns={columns}
        rowKey={(o) => o.id}
        onRowClick={setSelected}
      />

      <Notice tone="warn">
        This register is the shape of what a US retail water utility of this size typically
        carries. Which agency receives which filing, and on what deadline, varies by state —
        Texas splits these between the TWDB and the TCEQ. Confirm the set, the thresholds and
        the dates with the utility's own compliance officer before relying on them.
      </Notice>

      {selected && (
        <Modal
          title={selected.name}
          subtitle={`${selected.code} · ${selected.authority} · ${CADENCE_LABEL[selected.cadence]}`}
          onClose={() => setSelected(null)}
        >
          <div className="flex flex-col" style={{ gap: 22 }}>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>
                What it is built from
              </Label>
              <span style={{ fontSize: 14, lineHeight: "21px", color: "var(--strata-ink)" }}>
                {selected.basis}
              </span>
            </div>

            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 18 }}>
              <StatTile label="Owner" value={selected.owner} />
              <StatTile label="Due" value={shortDate(selected.dueAt)} />
              <StatTile label="Status" value={OBLIGATION_STATUS_LABEL[selected.status]} />
            </div>

            {selected.generator === "water-audit" ? (
              <Notice>
                This return is generated from live data. Open the <strong>Water audit</strong> tab
                to review the balance and produce a filing snapshot.
              </Notice>
            ) : (
              <Notice tone="warn">
                Tracked only. The data this return needs is not held in this system yet, so it has
                to be prepared elsewhere and the status updated here.
              </Notice>
            )}

            {can(role, "compliance:generate") && (
              <div className="flex items-center justify-end" style={{ gap: 10 }}>
                <Label>Mark as</Label>
                {(["not-started", "in-progress", "ready"] as const).map((s) => (
                  <SolidButton
                    key={s}
                    tone={selected.status === s ? "default" : "quiet"}
                    onClick={() => {
                      setObligationStatus(selected.id, s);
                      setSelected({ ...selected, status: s });
                    }}
                  >
                    {OBLIGATION_STATUS_LABEL[s]}
                  </SolidButton>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── Water audit ─────────────────────────────────────────────────────────────

function AuditTab({ canGenerate }: { canGenerate: boolean }) {
  const { asOf, detectorConfig, detectorVersion, user, obligations, addSubmission, setObligationStatus, logAudit } = useApp();
  const [period, setPeriod] = useState("365");
  const [confirming, setConfirming] = useState(false);

  const days = Number(period);
  const audit = useMemo(
    () => auditForPeriod(asOf, days, { detectedLeakGpd: totalLeakLossGpd(asOf, detectorConfig) }),
    [asOf, days, detectorConfig],
  );
  const warnings = useMemo(() => auditWarnings(audit), [audit]);
  const band = iliBand(audit.ili);
  const wla = obligations.find((o) => o.generator === "water-audit");

  const generate = () => {
    if (!wla) return;
    const submission = buildSubmission({
      obligation: wla, audit, generatedBy: user.name, detectorVersion,
    });
    addSubmission(submission);
    setObligationStatus(wla.id, "ready");
    logAudit({
      action: "compliance:generate",
      target: `${wla.code} — ${shortDate(audit.periodFrom)} to ${shortDate(audit.periodTo)}`,
      detail: `Water audit generated. ILI ${audit.ili.toFixed(2)}, validity ${audit.validityScore}/100, fingerprint ${submission.hash}.`,
    });
    setConfirming(false);
  };

  return (
    <div className="flex flex-col" style={{ gap: 34 }}>
      <div className="flex items-center justify-between flex-wrap" style={{ gap: 12 }}>
        <SectionTitle small>IWA / AWWA M36 water balance</SectionTitle>
        <div className="flex items-center" style={{ gap: 12 }}>
          <SegmentedToggle options={PERIODS} value={period} onChange={setPeriod} />
          {canGenerate && wla && (
            <SolidButton onClick={() => setConfirming(true)}>Generate return</SolidButton>
          )}
        </div>
      </div>

      {warnings.map((w, i) => (
        <Notice key={i} tone={w.severity === "error" ? "error" : "warn"}>{w.message}</Notice>
      ))}

      <StatRow>
        <StatTile
          label="Infrastructure Leakage Index"
          value={audit.ili.toFixed(2)}
          sub={band.tone === "invalid" ? "Not physically possible" : `Band ${band.label} — ${band.note}`}
          score={band.tone === "invalid" ? 10 : Math.min(10, audit.ili * 1.25)}
          tip="Current annual real losses divided by the unavoidable minimum for a system of this size, pressure and connection count. Unlike non-revenue percentage, it does not move when consumption does."
        />
        <StatTile
          label="Non-revenue water"
          value={`${audit.nonRevenuePct.toFixed(1)}%`}
          sub={`${(audit.nonRevenueWater / 1e6).toFixed(0)} MG over ${audit.days} days`}
          score={audit.nonRevenuePct / 3}
        />
        <StatTile
          label="Real losses"
          value={`${Math.round(audit.carlGpd / 1000).toLocaleString()}k gal/day`}
          sub={`${audit.realLossesPerConnectionGpd.toFixed(1)} gal per connection per day`}
        />
        <StatTile
          label="Data validity"
          value={`${audit.validityScore}/100`}
          sub={`${audit.inputs.filter((i) => i.isDefault).length} of ${audit.inputs.length} inputs are defaults`}
          score={(100 - audit.validityScore) / 10}
          tip="AWWA grades every input by how well it is measured. A confident number built on estimates is the failure mode this score exists to expose."
        />
      </StatRow>

      <BalanceTree audit={audit} />

      <div className="flex flex-col" style={{ gap: 14 }}>
        <SectionTitle small>Detection coverage</SectionTitle>
        <Label style={{ fontSize: 12, lineHeight: "18px" }}>
          How much of the estimated physical loss the detectors have actually located. The
          remainder is not a measurement error — it is survey backlog, and it is the argument for
          the next tranche of acoustic work.
        </Label>
        <CoverageBar audit={audit} />
      </div>

      <PressureManagement />

      <div className="flex flex-col" style={{ gap: 14 }}>
        <SectionTitle small>Inputs and data grades</SectionTitle>
        <InputsTable inputs={audit.inputs} />
        <Label style={{ fontSize: 11 }}>
          Physical inputs: {MAINS_MILES.toLocaleString()} miles of main ·{" "}
          {SERVICE_CONNECTIONS.toLocaleString()} service connections ·{" "}
          {audit.averagePressurePsi} psi average operating pressure, measured
          (design nominal {NOMINAL_PRESSURE_PSI} psi).
        </Label>
      </div>

      {confirming && wla && (
        <Modal
          title="Generate water loss audit"
          subtitle={`${shortDate(audit.periodFrom)} — ${shortDate(audit.periodTo)}`}
          onClose={() => setConfirming(false)}
        >
          <div className="flex flex-col" style={{ gap: 20 }}>
            <span style={{ fontSize: 14, lineHeight: "21px", color: "var(--strata-ink)" }}>
              This freezes the figures below alongside the detector configuration in force, and
              fingerprints them. Re-generating later produces a separate record rather than
              overwriting this one.
            </span>

            {warnings.some((w) => w.severity === "error") && (
              <Notice tone="error">
                This audit has unresolved data problems. It can still be generated — a bad audit
                with an honest validity score is a legitimate filing — but read the warnings first.
              </Notice>
            )}

            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 18 }}>
              <StatTile label="ILI" value={audit.ili.toFixed(2)} />
              <StatTile label="NRW" value={`${audit.nonRevenuePct.toFixed(1)}%`} />
              <StatTile label="Validity" value={`${audit.validityScore}/100`} />
              <StatTile label="Detector config" value={detectorVersion.split("+")[1] ?? detectorVersion} />
            </div>

            <div className="flex justify-end" style={{ gap: 12 }}>
              <TextButton onClick={() => setConfirming(false)}>Cancel</TextButton>
              <SolidButton onClick={generate}>Generate and freeze</SolidButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** The IWA balance, as the nested bar the audit form is drawn as. */
function BalanceTree({ audit }: { audit: WaterAudit }) {
  const total = Math.max(1, audit.systemInputVolume);
  const pct = (v: number) => (v / total) * 100;
  const mg = (v: number) => `${(v / 1e6).toFixed(1)} MG`;

  const rows: { label: string; value: number; color: string; depth: number; note?: string }[] = [
    { label: "Billed metered consumption", value: audit.billedMetered, color: "#5BA834", depth: 1, note: "Revenue water" },
    { label: "Billed unmetered consumption", value: audit.billedUnmetered, color: "#94C13D", depth: 1, note: "Revenue water" },
    { label: "Unbilled metered consumption", value: audit.unbilledMetered, color: "#C9D97A", depth: 1 },
    { label: "Unbilled unmetered consumption", value: audit.unbilledUnmetered, color: "#E0C53C", depth: 1, note: "Flushing, firefighting" },
    { label: "Unauthorised consumption", value: audit.unauthorisedConsumption, color: "#F0A02E", depth: 1, note: "Apparent loss" },
    { label: "Customer metering inaccuracy", value: audit.meterInaccuracy, color: "#E8862A", depth: 1, note: "Apparent loss" },
    { label: "Systematic data handling error", value: audit.dataHandlingError, color: "#E8662A", depth: 1, note: "Apparent loss" },
    { label: "Real losses", value: audit.realLosses, color: "#D6342A", depth: 1, note: "Physical leakage" },
  ];

  return (
    <div className="flex flex-col" style={{ gap: 16 }}>
      <div className="flex items-baseline justify-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <SectionTitle small>System input volume — {mg(audit.systemInputVolume)}</SectionTitle>
        <Label>
          Revenue water {mg(audit.revenueWater)} · Non-revenue water {mg(audit.nonRevenueWater)}
        </Label>
      </div>

      {/* Single stacked bar first: the shape of the balance at a glance. */}
      <div
        className="flex"
        style={{ height: 26, borderRadius: 3, overflow: "hidden", border: HAIRLINE }}
        role="img"
        aria-label={`Water balance: ${rows.map((r) => `${r.label} ${pct(r.value).toFixed(1)} percent`).join(", ")}`}
      >
        {rows.filter((r) => r.value > 0).map((r) => (
          <div key={r.label} style={{ width: `${pct(r.value)}%`, background: r.color }} title={`${r.label} — ${mg(r.value)}`} />
        ))}
      </div>

      <div className="flex flex-col">
        {rows.map((r) => (
          <div
            key={r.label}
            className="flex items-center"
            style={{ gap: 12, padding: "9px 0", borderBottom: HAIRLINE }}
          >
            <span style={{ width: 10, height: 10, borderRadius: 2, background: r.color, flexShrink: 0 }} aria-hidden="true" />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "var(--strata-ink)" }}>{r.label}</span>
            {r.note && <Label style={{ fontSize: 11, whiteSpace: "nowrap" }}>{r.note}</Label>}
            <Mono style={{ width: 92, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{mg(r.value)}</Mono>
            <Mono style={{ width: 56, textAlign: "right", color: "var(--chip-color)", fontVariantNumeric: "tabular-nums" }}>
              {pct(r.value).toFixed(1)}%
            </Mono>
          </div>
        ))}
      </div>
    </div>
  );
}

function CoverageBar({ audit }: { audit: WaterAudit }) {
  const total = Math.max(1, audit.realLosses);
  const detectedPct = (audit.detectedRealLosses / total) * 100;

  return (
    <div className="flex flex-col" style={{ gap: 10 }}>
      <div
        className="flex"
        style={{ height: 22, borderRadius: 3, overflow: "hidden", border: HAIRLINE }}
        role="img"
        aria-label={`${detectedPct.toFixed(0)} percent of real losses located by detectors`}
      >
        <div style={{ width: `${detectedPct}%`, background: "#5BA834" }} />
        <div style={{ flex: 1, background: "var(--chrome-bg)" }} />
      </div>
      <div className="flex items-center justify-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <Label>
          Located by LEAK-NET — {(audit.detectedRealLosses / 1e6).toFixed(0)} MG ({detectedPct.toFixed(0)}%)
        </Label>
        <Label>
          Unlocated — {(audit.unlocatedRealLosses / 1e6).toFixed(0)} MG
        </Label>
      </div>
    </div>
  );
}

const GRADE_TONE: Record<string, string> = {
  poor: "#D6342A",
  fair: "#F0A02E",
  good: "#5BA834",
};

function InputsTable({ inputs }: { inputs: AuditInput[] }) {
  const columns: Column<AuditInput>[] = [
    { key: "label", header: "Input", render: (i) => i.label, sort: (i) => i.label },
    {
      key: "volume", header: "Volume", align: "right", width: 110,
      render: (i) => (i.gallons > 0
        ? <Mono style={{ fontVariantNumeric: "tabular-nums" }}>{(i.gallons / 1e6).toFixed(1)} MG</Mono>
        : <Label>—</Label>),
      sort: (i) => i.gallons,
    },
    {
      key: "grade", header: "Grade", align: "right", width: 90,
      sort: (i) => i.grade,
      render: (i) => <Tag tone={GRADE_TONE[gradeBand(i.grade)]}>{i.grade}/10</Tag>,
    },
    { key: "basis", header: "Basis", render: (i) => <Label style={{ fontSize: 11 }}>{i.basis}</Label> },
  ];
  return <DataTable caption="Water audit inputs and their data grades" rows={inputs} columns={columns} rowKey={(i) => i.key} />;
}

// ─── Submissions ─────────────────────────────────────────────────────────────

function SubmissionsTab({ canSubmit }: { canSubmit: boolean }) {
  const { submissions, obligations, setObligationStatus, logAudit } = useApp();
  const [selected, setSelected] = useState<Submission | null>(null);

  const columns: Column<Submission>[] = [
    { key: "code", header: "Return", width: 80, render: (s) => <Mono style={{ fontWeight: 500 }}>{s.obligationCode}</Mono> },
    {
      key: "period", header: "Period", render: (s) => `${shortDate(s.periodFrom)} — ${shortDate(s.periodTo)}`,
      sort: (s) => s.periodFrom.getTime(),
    },
    { key: "by", header: "Generated by", width: 140, render: (s) => s.generatedBy },
    {
      key: "at", header: "Generated", width: 110, align: "right",
      render: (s) => <Mono>{shortDate(s.generatedAt)}</Mono>, sort: (s) => s.generatedAt.getTime(),
    },
    {
      key: "hash", header: "Fingerprint", width: 130, align: "right",
      render: (s) => (
        <div className="flex items-center justify-end" style={{ gap: 6 }}>
          <Mono style={{ color: "var(--chip-color)" }}>{s.hash}</Mono>
          {verifySubmission(s)
            ? <span title="Verified" style={{ color: "#5BA834" }}>✓</span>
            : <span title="Does not match its contents" style={{ color: "#D6342A" }}>✕</span>}
        </div>
      ),
    },
    {
      key: "status", header: "Status", width: 100,
      render: (s) => <Tag tone={s.status === "filed" ? "#5BA834" : "var(--chip-color)"}>{s.status === "filed" ? "Filed" : "Generated"}</Tag>,
    },
  ];

  if (!submissions.length) {
    return (
      <Notice>
        Nothing generated yet. Open the <strong>Water audit</strong> tab, review the balance, and
        generate a return — it will be frozen and fingerprinted here.
      </Notice>
    );
  }

  return (
    <div className="flex flex-col" style={{ gap: 24 }}>
      <DataTable
        caption="Generated compliance returns"
        rows={submissions}
        columns={columns}
        rowKey={(s) => s.id}
        onRowClick={setSelected}
      />

      <Notice>
        Each record is a snapshot of the figures as generated, fingerprinted alongside the detector
        configuration in force at the time. Re-computing the fingerprint from the stored contents is
        what the tick in the table means — it is how you show a filed number has not been edited since.
      </Notice>

      {selected && (
        <Modal
          title={selected.obligationName}
          subtitle={`${selected.obligationCode} · ${shortDate(selected.periodFrom)} — ${shortDate(selected.periodTo)}`}
          onClose={() => setSelected(null)}
        >
          <div className="flex flex-col" style={{ gap: 22 }}>
            <div className="flex flex-col">
              {selected.figures.map((f) => (
                <div
                  key={f.label}
                  className="flex items-center justify-between"
                  style={{ gap: 16, padding: "9px 0", borderBottom: HAIRLINE }}
                >
                  <span style={{ fontSize: 13, color: "var(--strata-ink)" }}>{f.label}</span>
                  <Mono style={{ fontVariantNumeric: "tabular-nums" }}>{f.value}</Mono>
                </div>
              ))}
            </div>

            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 18 }}>
              <StatTile label="Generated by" value={selected.generatedBy} sub={shortDate(selected.generatedAt)} />
              <StatTile label="Detector config" value={selected.detectorVersion.split("+")[1] ?? "—"} sub={selected.detectorVersion.split("+")[0]} />
              <StatTile
                label="Fingerprint"
                value={selected.hash}
                sub={verifySubmission(selected) ? "Verified against contents" : "Does not match — contents altered"}
              />
            </div>

            {selected.status !== "filed" && canSubmit && (
              <div className="flex justify-end" style={{ gap: 12 }}>
                <SolidButton
                  onClick={() => {
                    const obligation = obligations.find((o) => o.id === selected.obligationId);
                    if (obligation) setObligationStatus(obligation.id, "submitted");
                    logAudit({
                      action: "compliance:submit",
                      target: `${selected.obligationCode} — ${shortDate(selected.periodFrom)} to ${shortDate(selected.periodTo)}`,
                      detail: `Marked as filed with ${selected.authority}. Fingerprint ${selected.hash}.`,
                    });
                    setSelected(null);
                  }}
                >
                  Mark as filed
                </SolidButton>
              </div>
            )}
            {selected.status !== "filed" && !canSubmit && (
              <Notice tone="warn">
                Only a utility administrator can mark a return as filed.
              </Notice>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}


/**
 * Pressure management — the actionable half of measuring pressure.
 *
 * Leak flow goes with pressure to the N1 power, so holding a zone lower reduces
 * what every existing defect loses. No excavation, no repair crew, effective the
 * day the valve is adjusted. It is usually the cheapest water a utility can
 * recover, and it is completely invisible without per-meter pressure.
 */
function PressureManagement() {
  const { asOf, detectorConfig } = useApp();

  const opportunities = useMemo(() => {
    const byZone: Record<string, number> = {};
    for (const f of runDetectors(asOf, detectorConfig)) {
      if (f.detector !== "LEAK-NET") continue;
      const zoneId = METERS_BY_ID[f.meterId]?.zoneId;
      if (zoneId) byZone[zoneId] = (byZone[zoneId] ?? 0) + f.impactGpd;
    }
    return pressureOpportunities(byZone, asOf);
  }, [asOf, detectorConfig]);

  const totalSaving = opportunities.reduce((s, o) => s + o.savingGpd, 0);

  if (!opportunities.length) {
    return (
      <div className="flex flex-col" style={{ gap: 14 }}>
        <SectionTitle small>Pressure management</SectionTitle>
        <Notice>
          No zone is running far enough above the {MIN_SERVICE_TARGET_PSI} psi minimum service
          target to give water back through pressure reduction.
        </Notice>
      </div>
    );
  }

  const columns: Column<PressureOpportunity>[] = [
    { key: "zone", header: "Pressure zone", render: (o) => o.zoneName, sort: (o) => o.zoneName },
    {
      key: "psi", header: "Night pressure", align: "right", width: 130,
      sort: (o) => o.nightPsi,
      render: (o) => (
        <Mono style={{ fontVariantNumeric: "tabular-nums" }}>
          {o.nightPsi.toFixed(0)} → {o.targetPsi} psi
        </Mono>
      ),
    },
    {
      key: "current", header: "Leakage now", align: "right", width: 110,
      sort: (o) => o.currentLeakGpd,
      render: (o) => <Mono style={{ fontVariantNumeric: "tabular-nums" }}>{gpd(o.currentLeakGpd)}</Mono>,
    },
    {
      key: "after", header: "After", align: "right", width: 100,
      sort: (o) => o.residualLeakGpd,
      render: (o) => <Mono style={{ fontVariantNumeric: "tabular-nums" }}>{gpd(o.residualLeakGpd)}</Mono>,
    },
    {
      key: "saving", header: "Recovered", align: "right", width: 110,
      sort: (o) => o.savingGpd,
      render: (o) => (
        <Mono style={{ color: "#5BA834", fontVariantNumeric: "tabular-nums" }}>{gpd(o.savingGpd)}</Mono>
      ),
    },
    {
      key: "connections", header: "Connections", align: "right", width: 110,
      sort: (o) => o.connections,
      render: (o) => <Label>{o.connections.toLocaleString()}</Label>,
    },
  ];

  return (
    <div className="flex flex-col" style={{ gap: 14 }}>
      <div className="flex items-baseline justify-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <SectionTitle small>Pressure management</SectionTitle>
        <Label>
          {gpd(totalSaving)} recoverable across {opportunities.length} zones, with no repair work
        </Label>
      </div>
      <Label style={{ fontSize: 12, lineHeight: "18px" }}>
        Leak flow rises with pressure, so holding a zone at the minimum service target shrinks what
        every existing defect loses — effective the day the valve is adjusted, without excavating
        anything. Figures below apply the same pressure–leakage relationship the detectors use.
      </Label>
      <DataTable
        caption="Pressure reduction opportunities by zone"
        rows={opportunities}
        columns={columns}
        rowKey={(o) => o.zoneId}
      />
      <Notice tone="warn">
        Check each zone's critical point before acting. This ranks by water recovered at a uniform
        {" "}{MIN_SERVICE_TARGET_PSI} psi target; the pressure a zone can actually be held at depends
        on its highest customer and its firefighting requirement.
      </Notice>
    </div>
  );
}
