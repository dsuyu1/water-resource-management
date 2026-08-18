// ─────────────────────────────────────────────────────────────────────────────
// Regulatory compliance: water audit, obligations register, submissions.
//
// The dashboard already computes production, consumption and detected losses.
// What it could not do was turn them into the thing a utility is obliged to
// file. This module does three jobs:
//
//   1. A real IWA/AWWA M36 water balance — the components split out rather than
//      the single "produced minus billed" figure the overview panel shows. NRW
//      as a percentage is a famously bad comparator (it moves with consumption,
//      so a wet summer flatters you); the audit's own answer is the
//      Infrastructure Leakage Index, which is what this computes.
//
//   2. An obligations register: what is due, to whom, when, and who owns it.
//
//   3. Submissions — a frozen, fingerprinted snapshot of the numbers as filed,
//      alongside the detector config version that produced them. Being able to
//      reproduce a number you filed two years ago is the whole point.
//
// The percentages applied to the loss components are AWWA's default starting
// assumptions, used when a utility has not yet measured its own. They are
// clearly marked as defaults and carry a low data-validity grade, because that
// is exactly how a real audit treats them — the grade is the honest part.
// ─────────────────────────────────────────────────────────────────────────────

import { PRESSURE_ZONES } from "./austin";
import { networkMiles } from "./network";
import { fingerprint } from "./detectorConfig";
import { METERS } from "./network";
import {
  TODAY, addDays, leakageAfterPressureChange, meterDay, systemHistory, type SystemDay,
} from "./flow";

// ─── Service-area constants ──────────────────────────────────────────────────

/** Service connections, from the pressure-zone register. */
export const SERVICE_CONNECTIONS = PRESSURE_ZONES.reduce((s, z) => s + z.connections, 0);

/**
 * Connection-weighted average operating pressure, psi — measured.
 *
 * This used to be derived from nominal zone pressures, which is a design figure
 * rather than an observation, and the audit graded it accordingly. It is now
 * read from meter telemetry, which matters because UARL is directly
 * proportional to it: a system audited at an assumed pressure is reporting an
 * unavoidable-loss figure nobody measured.
 */
export function measuredAveragePressurePsi(asOf: Date = TODAY): number {
  const potable = METERS.filter((m) => m.kind === "district" || m.kind === "distribution");
  let weighted = 0, connections = 0;
  for (const m of potable) {
    const day = meterDay(m.id, asOf);
    if (day.avgPsi <= 0) continue;
    weighted += day.avgPsi * m.connections;
    connections += m.connections;
  }
  if (!connections) {
    return Math.round(
      PRESSURE_ZONES.reduce((s, z) => s + z.nominalPsi * z.connections, 0) / SERVICE_CONNECTIONS,
    );
  }
  return Math.round(weighted / connections);
}

/** Nominal design pressure, kept for comparison against the measured figure. */
export const NOMINAL_PRESSURE_PSI = Math.round(
  PRESSURE_ZONES.reduce((s, z) => s + z.nominalPsi * z.connections, 0) / SERVICE_CONNECTIONS,
);

/** @deprecated Prefer `measuredAveragePressurePsi()`; kept for display fallbacks. */
export const AVERAGE_PRESSURE_PSI = NOMINAL_PRESSURE_PSI;

/** Mains length, miles. */
export const MAINS_MILES = Math.round(networkMiles("potable"));

/**
 * Average length of customer service line from the property boundary to the
 * meter, feet. AWWA's UARL term needs the total; utilities that meter at the
 * kerb enter zero. 40 ft is a common assumption for a city of this vintage.
 */
export const AVG_SERVICE_LINE_FT = 40;

export const CUSTOMER_LINE_MILES = Math.round((SERVICE_CONNECTIONS * AVG_SERVICE_LINE_FT) / 5280);

// ─── Data validity grading ───────────────────────────────────────────────────
//
// AWWA grades every input 1–10 by how well it is measured. The grade matters
// more than the number: an audit built on estimates with a high validity score
// is lying twice.

export type Grade = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface AuditInput {
  key: string;
  label: string;
  /** Volume for the period, gallons. */
  gallons: number;
  grade: Grade;
  /** Where the number came from, shown next to it. */
  basis: string;
  /** True when this is an AWWA default rather than a measured value. */
  isDefault: boolean;
}

export const GRADE_LABEL: Record<number, string> = {
  1: "No data", 2: "No data", 3: "Rough estimate", 4: "Rough estimate",
  5: "Estimate", 6: "Estimate", 7: "Measured, unverified", 8: "Measured, verified",
  9: "Measured, audited", 10: "Measured, audited",
};

export function gradeBand(grade: Grade): "poor" | "fair" | "good" {
  return grade <= 4 ? "poor" : grade <= 7 ? "fair" : "good";
}

// ─── Default loss assumptions ────────────────────────────────────────────────

export interface AuditAssumptions {
  /** Unbilled but authorised: flushing, firefighting, street cleaning. Share of input. */
  unbilledUnmeteredPct: number;
  /** Municipal buildings and similar, metered but not billed. Share of input. */
  unbilledMeteredPct: number;
  /** Theft, illegal connections, meter tampering. Share of input. */
  unauthorisedPct: number;
  /** Customer meters under-registering. Share of billed volume. */
  meterInaccuracyPct: number;
  /** Billing transfer and estimation error. Share of billed volume. */
  dataHandlingPct: number;
}

/** AWWA's default starting assumptions for a utility that has not measured its own. */
export const AWWA_DEFAULTS: AuditAssumptions = {
  unbilledUnmeteredPct: 0.0125,
  unbilledMeteredPct: 0.0015,
  unauthorisedPct: 0.0025,
  meterInaccuracyPct: 0.015,
  dataHandlingPct: 0.0025,
};

// ─── The balance ─────────────────────────────────────────────────────────────

export interface WaterAudit {
  periodFrom: Date;
  periodTo: Date;
  days: number;

  /** Treated water into supply for the period, gallons. */
  systemInputVolume: number;

  billedMetered: number;
  billedUnmetered: number;
  unbilledMetered: number;
  unbilledUnmetered: number;
  authorisedConsumption: number;

  unauthorisedConsumption: number;
  meterInaccuracy: number;
  dataHandlingError: number;
  apparentLosses: number;

  realLosses: number;
  waterLosses: number;

  revenueWater: number;
  nonRevenueWater: number;
  nonRevenuePct: number;

  /** Real losses the detectors have actually located, gallons for the period. */
  detectedRealLosses: number;
  /** Real losses with no finding attached — the survey backlog. */
  unlocatedRealLosses: number;

  // Performance indicators
  /** Current annual real losses, gallons/day. */
  carlGpd: number;
  /** Unavoidable annual real losses, gallons/day. */
  uarlGpd: number;
  /** CARL / UARL. Below 2.0 is good for a system this size; above 8 is poor. */
  ili: number;
  realLossesPerConnectionGpd: number;
  apparentLossesPerConnectionGpd: number;

  /** Connection-weighted average operating pressure used for UARL, psi. */
  averagePressurePsi: number;
  inputs: AuditInput[];
  /** 0–100, weighted by how much each input moves the answer. */
  validityScore: number;
  assumptions: AuditAssumptions;
}

export interface AuditOptions {
  assumptions?: AuditAssumptions;
  /** Override the measured average pressure, for what-if analysis. */
  averagePressurePsi?: number;
  /** Detected leak loss for the period, gallons/day — from the detectors. */
  detectedLeakGpd?: number;
}

export function buildWaterAudit(
  history: SystemDay[],
  options: AuditOptions = {},
): WaterAudit {
  const assumptions = options.assumptions ?? AWWA_DEFAULTS;
  const days = Math.max(1, history.length);
  const periodFrom = history[0]?.date ?? new Date();
  const periodTo = history[history.length - 1]?.date ?? new Date();

  const systemInputVolume = history.reduce((s, d) => s + d.producedMgd * 1e6, 0);
  const billedMetered = history.reduce((s, d) => s + d.billedMgd * 1e6, 0);

  // A fully metered retail system bills nothing unmetered. Kept as an explicit
  // zero rather than omitted, because the audit form has a line for it and a
  // blank line and a zero mean different things.
  const billedUnmetered = 0;

  const unbilledMetered = systemInputVolume * assumptions.unbilledMeteredPct;
  const unbilledUnmetered = systemInputVolume * assumptions.unbilledUnmeteredPct;
  const authorisedConsumption = billedMetered + billedUnmetered + unbilledMetered + unbilledUnmetered;

  const unauthorisedConsumption = systemInputVolume * assumptions.unauthorisedPct;
  const meterInaccuracy = billedMetered * assumptions.meterInaccuracyPct;
  const dataHandlingError = billedMetered * assumptions.dataHandlingPct;
  const apparentLosses = unauthorisedConsumption + meterInaccuracy + dataHandlingError;

  const waterLosses = Math.max(0, systemInputVolume - authorisedConsumption);
  const realLosses = Math.max(0, waterLosses - apparentLosses);

  const revenueWater = billedMetered + billedUnmetered;
  const nonRevenueWater = Math.max(0, systemInputVolume - revenueWater);

  const detectedRealLosses = Math.min(realLosses, (options.detectedLeakGpd ?? 0) * days);
  const unlocatedRealLosses = Math.max(0, realLosses - detectedRealLosses);

  const carlGpd = realLosses / days;

  // AWWA/IWA UARL, US customary units:
  //   (5.41 × mains miles + 0.15 × connections + 7.5 × customer line miles) × psi
  const averagePsi = options.averagePressurePsi ?? measuredAveragePressurePsi();
  const uarlGpd =
    (5.41 * MAINS_MILES + 0.15 * SERVICE_CONNECTIONS + 7.5 * CUSTOMER_LINE_MILES) * averagePsi;

  const inputs: AuditInput[] = [
    {
      key: "input", label: "System input volume", gallons: systemInputVolume, grade: 8,
      basis: "Plant production meters, SCADA historian, 5-minute poll", isDefault: false,
    },
    {
      key: "billed", label: "Billed metered consumption", gallons: billedMetered, grade: 8,
      basis: "Billing extract, nightly", isDefault: false,
    },
    {
      key: "billedUnmetered", label: "Billed unmetered consumption", gallons: billedUnmetered, grade: 10,
      basis: "No unmetered retail accounts on this system", isDefault: false,
    },
    {
      key: "unbilledMetered", label: "Unbilled metered consumption", gallons: unbilledMetered, grade: 5,
      basis: `AWWA default, ${(assumptions.unbilledMeteredPct * 100).toFixed(2)}% of input`, isDefault: true,
    },
    {
      key: "unbilledUnmetered", label: "Unbilled unmetered consumption", gallons: unbilledUnmetered, grade: 4,
      basis: `AWWA default, ${(assumptions.unbilledUnmeteredPct * 100).toFixed(2)}% of input — flushing and firefighting not logged`, isDefault: true,
    },
    {
      key: "unauthorised", label: "Unauthorised consumption", gallons: unauthorisedConsumption, grade: 3,
      basis: `AWWA default, ${(assumptions.unauthorisedPct * 100).toFixed(2)}% of input`, isDefault: true,
    },
    {
      key: "meterInaccuracy", label: "Customer metering inaccuracy", gallons: meterInaccuracy, grade: 4,
      basis: `AWWA default, ${(assumptions.meterInaccuracyPct * 100).toFixed(1)}% of billed — no meter test programme on record`, isDefault: true,
    },
    {
      key: "dataHandling", label: "Systematic data handling error", gallons: dataHandlingError, grade: 5,
      basis: `AWWA default, ${(assumptions.dataHandlingPct * 100).toFixed(2)}% of billed`, isDefault: true,
    },
    {
      key: "mains", label: "Length of mains", gallons: 0, grade: 7,
      basis: `${MAINS_MILES.toLocaleString()} miles from the asset layer — partially digitised`, isDefault: false,
    },
    {
      key: "connections", label: "Service connections", gallons: 0, grade: 8,
      basis: `${SERVICE_CONNECTIONS.toLocaleString()} from the billing system`, isDefault: false,
    },
    {
      key: "pressure", label: "Average operating pressure", gallons: 0, grade: 7,
      basis: `${averagePsi} psi, connection-weighted from meter telemetry (design nominal ${NOMINAL_PRESSURE_PSI} psi)`,
      isDefault: false,
    },
  ];

  return {
    periodFrom, periodTo, days,
    systemInputVolume,
    billedMetered, billedUnmetered, unbilledMetered, unbilledUnmetered, authorisedConsumption,
    unauthorisedConsumption, meterInaccuracy, dataHandlingError, apparentLosses,
    realLosses, waterLosses,
    revenueWater, nonRevenueWater,
    nonRevenuePct: systemInputVolume > 0 ? (nonRevenueWater / systemInputVolume) * 100 : 0,
    detectedRealLosses, unlocatedRealLosses,
    carlGpd,
    uarlGpd,
    ili: uarlGpd > 0 ? carlGpd / uarlGpd : 0,
    realLossesPerConnectionGpd: carlGpd / SERVICE_CONNECTIONS,
    apparentLossesPerConnectionGpd: apparentLosses / days / SERVICE_CONNECTIONS,
    averagePressurePsi: averagePsi,
    inputs,
    validityScore: validityScore(inputs),
    assumptions,
  };
}

/**
 * Weighted rollup of the input grades onto AWWA's 0–100 scale. Inputs that move
 * the answer most carry the most weight — grading the input volume badly should
 * cost far more than grading unauthorised consumption badly.
 */
const VALIDITY_WEIGHTS: Record<string, number> = {
  input: 20, billed: 20, billedUnmetered: 2, unbilledMetered: 3, unbilledUnmetered: 6,
  unauthorised: 4, meterInaccuracy: 12, dataHandling: 5, mains: 10, connections: 8, pressure: 10,
};

export function validityScore(inputs: AuditInput[]): number {
  let weighted = 0, total = 0;
  for (const i of inputs) {
    const w = VALIDITY_WEIGHTS[i.key] ?? 1;
    weighted += (i.grade / 10) * w;
    total += w;
  }
  return total > 0 ? Math.round((weighted / total) * 100) : 0;
}

/**
 * AWWA's own reading of an ILI, for a system of this size.
 *
 * An index below 1.0 says the system is losing less than is theoretically
 * unavoidable, which cannot be true. Real audit software flags it rather than
 * congratulating you, because it almost always means the input volume is
 * under-read or the billed volume is over-stated — so that is what this does.
 */
export function iliBand(ili: number): {
  label: string; note: string; tone: "good" | "fair" | "poor" | "bad" | "invalid";
} {
  if (ili < 1) {
    return {
      label: "—",
      note: "Below the unavoidable minimum, which is not physically possible. Check production metering and the billed volume before filing.",
      tone: "invalid",
    };
  }
  if (ili < 3) return { label: "A", note: "Further loss reduction may be uneconomic.", tone: "good" };
  if (ili < 5) return { label: "B", note: "Potential for improvement; consider pressure management.", tone: "fair" };
  if (ili < 8) return { label: "C", note: "Poor leakage record. Intensify loss reduction.", tone: "poor" };
  return { label: "D", note: "Very inefficient. Loss reduction programmes are imperative.", tone: "bad" };
}

/** Checks a real audit reviewer would run before accepting the numbers. */
export interface AuditWarning {
  severity: "error" | "warn";
  message: string;
}

export function auditWarnings(audit: WaterAudit): AuditWarning[] {
  const out: AuditWarning[] = [];
  if (audit.ili > 0 && audit.ili < 1) {
    out.push({
      severity: "error",
      message: "Infrastructure Leakage Index is below 1.0 — the system cannot be losing less than the unavoidable minimum. Production metering or billed volume is likely wrong.",
    });
  }
  if (audit.validityScore < 50) {
    out.push({
      severity: "error",
      message: `Data validity score is ${audit.validityScore}/100. Too much of this audit rests on default assumptions to support a loss-reduction decision.`,
    });
  } else if (audit.validityScore < 70) {
    out.push({
      severity: "warn",
      message: `Data validity score is ${audit.validityScore}/100. Usable for trending, but measure the defaulted components before setting targets.`,
    });
  }
  const defaults = audit.inputs.filter((i) => i.isDefault).length;
  if (defaults > 4) {
    out.push({
      severity: "warn",
      message: `${defaults} of ${audit.inputs.length} inputs are AWWA defaults rather than measured values.`,
    });
  }
  if (audit.realLosses > 0 && audit.detectedRealLosses / audit.realLosses < 0.5) {
    out.push({
      severity: "warn",
      message: `Detectors account for only ${Math.round((audit.detectedRealLosses / audit.realLosses) * 100)}% of estimated real losses. The remainder is unlocated — survey backlog, not measurement error.`,
    });
  }
  return out;
}

/** Convenience: build the audit straight off the telemetry for a period ending `asOf`. */
export function auditForPeriod(asOf: Date, days: number, options: AuditOptions = {}): WaterAudit {
  return buildWaterAudit(systemHistory(asOf, days), options);
}

// ─── Obligations register ────────────────────────────────────────────────────

export type ObligationCadence = "annual" | "quarterly" | "monthly" | "event-driven" | "five-yearly";
export type ObligationStatus = "not-started" | "in-progress" | "ready" | "submitted";

export interface Obligation {
  id: string;
  code: string;
  name: string;
  /** Who receives the filing. */
  authority: string;
  cadence: ObligationCadence;
  dueAt: Date;
  /** Display name of the accountable person. */
  owner: string;
  status: ObligationStatus;
  /** What this return is built from — plain language, shown in the UI. */
  basis: string;
  /** Set when this app can generate the return rather than just track it. */
  generator?: "water-audit";
}

export const CADENCE_LABEL: Record<ObligationCadence, string> = {
  annual: "Annual",
  quarterly: "Quarterly",
  monthly: "Monthly",
  "event-driven": "Per event",
  "five-yearly": "Every 5 years",
};

export const OBLIGATION_STATUS_LABEL: Record<ObligationStatus, string> = {
  "not-started": "Not started",
  "in-progress": "In progress",
  ready: "Ready to file",
  submitted: "Submitted",
};

/**
 * The register a US retail water utility of this size typically carries.
 *
 * Which agency receives which filing, and on what deadline, varies by state —
 * Texas splits these between the TWDB and the TCEQ. Treat this as the shape of
 * the register, not as legal advice: confirm the set, thresholds and dates with
 * the utility's own compliance officer before relying on them. The UI says so
 * too, on the register itself.
 */
export function DEFAULT_OBLIGATIONS(now: Date = new Date()): Obligation[] {
  const year = now.getFullYear();
  const at = (m: number, d: number, y = year) => new Date(y, m - 1, d);
  // Next month-end, for the monthly returns.
  const nextMonthEnd = new Date(year, now.getMonth() + 1, 0);

  const rows: Omit<Obligation, "id">[] = [
    {
      code: "WLA", name: "Annual water loss audit", authority: "Texas Water Development Board",
      cadence: "annual", dueAt: at(5, 1, now.getMonth() >= 4 ? year + 1 : year),
      owner: "P. Nakamura", status: "in-progress", generator: "water-audit",
      basis: "Production, billed consumption and loss components — generated from telemetry and the billing extract.",
    },
    {
      code: "CCR", name: "Consumer Confidence Report", authority: "TCEQ / EPA, and every customer",
      cadence: "annual", dueAt: at(7, 1, now.getMonth() >= 6 ? year + 1 : year),
      owner: "D. Villarreal", status: "not-started",
      basis: "Water quality sampling results for the calendar year. Needs the sampling register — not yet held in this system.",
    },
    {
      code: "DMR", name: "Discharge monitoring report", authority: "TCEQ (TPDES permit)",
      cadence: "monthly", dueAt: nextMonthEnd, owner: "J. Whitfield", status: "in-progress",
      basis: "Effluent quality and flow at each wastewater plant, against permit limits.",
    },
    {
      code: "SSO", name: "Sanitary sewer overflow notification", authority: "TCEQ",
      cadence: "event-driven", dueAt: addDays(now, 1), owner: "J. Whitfield", status: "ready",
      basis: "Filed per overflow event, on a short clock. INFLOW-RDII findings are the leading indicator, not the trigger.",
    },
    {
      code: "LSLI", name: "Lead service line inventory update", authority: "TCEQ / EPA",
      cadence: "annual", dueAt: at(10, 16, now.getMonth() >= 9 ? year + 1 : year),
      owner: "A. Lindqvist", status: "not-started",
      basis: "Material of record for every service line. The as-built digitisation queue feeds this; coverage is currently partial.",
    },
    {
      code: "MWU", name: "Monthly water use report", authority: "TCEQ",
      cadence: "monthly", dueAt: nextMonthEnd, owner: "P. Nakamura", status: "ready",
      basis: "Treated volume and connection counts. Generated from the same production figures as the water audit.",
    },
    {
      code: "WCP", name: "Water conservation & drought contingency plan", authority: "TWDB / TCEQ",
      cadence: "five-yearly", dueAt: at(5, 1, year + 2), owner: "D. Villarreal", status: "not-started",
      basis: "Five-year plan with measurable targets. The loss audit trend is the evidence base for the targets.",
    },
  ];

  return rows.map((r, i) => ({ ...r, id: `ob-${i + 1}` }));
}

export function daysUntil(due: Date, now: Date = new Date()): number {
  return Math.ceil((due.getTime() - now.getTime()) / 86_400_000);
}

export function obligationUrgency(o: Obligation, now: Date = new Date()): "overdue" | "due-soon" | "scheduled" | "done" {
  if (o.status === "submitted") return "done";
  const days = daysUntil(o.dueAt, now);
  if (days < 0) return "overdue";
  if (days <= 30) return "due-soon";
  return "scheduled";
}

// ─── Submissions ─────────────────────────────────────────────────────────────

export interface Submission {
  id: string;
  obligationId: string;
  obligationCode: string;
  obligationName: string;
  authority: string;
  periodFrom: Date;
  periodTo: Date;
  generatedAt: Date;
  generatedBy: string;
  /** Detector config in force when the numbers were produced. */
  detectorVersion: string;
  /** Headline figures, frozen at generation. */
  figures: { label: string; value: string }[];
  /** Fingerprint of the frozen payload — recompute to prove nothing moved. */
  hash: string;
  status: "generated" | "filed";
  filedAt?: Date;
}

export interface SubmissionDraft {
  obligation: Obligation;
  audit: WaterAudit;
  generatedBy: string;
  detectorVersion: string;
}

export function buildSubmission(draft: SubmissionDraft, now: Date = new Date()): Submission {
  const { obligation, audit } = draft;
  const figures = [
    { label: "System input volume", value: `${(audit.systemInputVolume / 1e6).toFixed(1)} MG` },
    { label: "Billed metered consumption", value: `${(audit.billedMetered / 1e6).toFixed(1)} MG` },
    { label: "Non-revenue water", value: `${audit.nonRevenuePct.toFixed(1)}%` },
    { label: "Real losses", value: `${(audit.realLosses / 1e6).toFixed(1)} MG` },
    { label: "Apparent losses", value: `${(audit.apparentLosses / 1e6).toFixed(1)} MG` },
    { label: "CARL", value: `${Math.round(audit.carlGpd).toLocaleString()} gal/day` },
    { label: "UARL", value: `${Math.round(audit.uarlGpd).toLocaleString()} gal/day` },
    { label: "Infrastructure Leakage Index", value: audit.ili.toFixed(2) },
    { label: "Data validity score", value: `${audit.validityScore}/100` },
  ];

  const payload = {
    obligation: obligation.code,
    from: audit.periodFrom.toISOString(),
    to: audit.periodTo.toISOString(),
    figures,
    detectorVersion: draft.detectorVersion,
  };

  return {
    id: `sub-${now.getTime().toString(36)}`,
    obligationId: obligation.id,
    obligationCode: obligation.code,
    obligationName: obligation.name,
    authority: obligation.authority,
    periodFrom: audit.periodFrom,
    periodTo: audit.periodTo,
    generatedAt: now,
    generatedBy: draft.generatedBy,
    detectorVersion: draft.detectorVersion,
    figures,
    hash: fingerprint(payload),
    status: "generated",
  };
}

/** Recompute a submission's fingerprint from its own frozen contents. */
export function verifySubmission(s: Submission): boolean {
  return (
    fingerprint({
      obligation: s.obligationCode,
      from: s.periodFrom.toISOString(),
      to: s.periodTo.toISOString(),
      figures: s.figures,
      detectorVersion: s.detectorVersion,
    }) === s.hash
  );
}

// ─── Pressure management ─────────────────────────────────────────────────────

export interface PressureOpportunity {
  zoneId: string;
  zoneName: string;
  /** Measured average night pressure across the zone, psi. */
  nightPsi: number;
  /** Pressure the zone would be managed down to, psi. */
  targetPsi: number;
  /** Detected leakage in this zone today, gallons/day. */
  currentLeakGpd: number;
  /** Leakage remaining after the reduction, gallons/day. */
  residualLeakGpd: number;
  /** Water saved per day with no repair work at all. */
  savingGpd: number;
  connections: number;
}

/**
 * Lowest pressure a zone can be held at and still serve its highest customer.
 *
 * Utilities work to a minimum service pressure at the critical point; anything
 * above that is headroom, and headroom is leakage.
 */
export const MIN_SERVICE_TARGET_PSI = 50;

/**
 * Where pressure management would pay, ranked by water saved.
 *
 * This is the output the pressure modelling exists for. Because leak flow goes
 * with pressure to the N1 power, holding a zone 10 psi lower reduces what every
 * existing defect loses — no excavation, no repair crew, effective the day the
 * valve is adjusted. It is usually the cheapest water a utility can recover, and
 * it is invisible without per-meter pressure.
 */
export function pressureOpportunities(
  leakGpdByZone: Record<string, number>,
  asOf: Date = TODAY,
  targetPsi: number = MIN_SERVICE_TARGET_PSI,
): PressureOpportunity[] {
  const out: PressureOpportunity[] = [];

  for (const zone of PRESSURE_ZONES) {
    const meters = METERS.filter(
      (m) => m.zoneId === zone.id && (m.kind === "district" || m.kind === "distribution"),
    );
    if (!meters.length) continue;

    let weighted = 0, connections = 0;
    for (const m of meters) {
      const day = meterDay(m.id, asOf);
      if (day.nightPsi <= 0) continue;
      weighted += day.nightPsi * m.connections;
      connections += m.connections;
    }
    if (!connections) continue;

    const nightPsi = weighted / connections;
    // Nothing to give back if the zone is already at or below target.
    if (nightPsi <= targetPsi) continue;

    const currentLeakGpd = leakGpdByZone[zone.id] ?? 0;
    if (currentLeakGpd <= 0) continue;

    const residualLeakGpd = currentLeakGpd * leakageAfterPressureChange(nightPsi, targetPsi);
    out.push({
      zoneId: zone.id,
      zoneName: zone.name,
      nightPsi: Math.round(nightPsi * 10) / 10,
      targetPsi,
      currentLeakGpd: Math.round(currentLeakGpd),
      residualLeakGpd: Math.round(residualLeakGpd),
      savingGpd: Math.round(currentLeakGpd - residualLeakGpd),
      connections,
    });
  }

  return out.sort((a, b) => b.savingGpd - a.savingGpd);
}
