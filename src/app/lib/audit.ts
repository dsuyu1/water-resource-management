// ─────────────────────────────────────────────────────────────────────────────
// Audit trail.
//
// Settings sells data residency, retention, encryption and a permission matrix.
// None of that means anything without a record of who exercised it. Alerts
// already carry an activity trail; this is the same idea for the tenant.
//
// Append-only by construction: `appendAudit` is the only way in, entries carry
// a hash chain, and `verifyChain` will say so if one is edited or removed. In a
// real deployment this belongs on the server, written in the same transaction
// as the change it describes — the client cannot be the custodian of its own
// audit log. The shape is what would move.
// ─────────────────────────────────────────────────────────────────────────────

import { fingerprint } from "./detectorConfig";

export type AuditAction =
  | "auth:sign-in"
  | "auth:sign-out"
  | "auth:site-switch"
  | "residency:change"
  | "retention:change"
  | "encryption:change"
  | "data:export"
  | "detector:config-change"
  | "directory:sync"
  | "alert:status-change"
  | "alert:assign"
  | "alert:create"
  | "ingest:upload"
  | "ingest:merge"
  | "compliance:generate"
  | "compliance:submit";

export type AuditOutcome = "ok" | "denied";

export interface AuditEvent {
  id: string;
  at: Date;
  /** Who did it, as the display name of the acting role. */
  actor: string;
  actorRole: string;
  action: AuditAction;
  /** What it was done to — an alert ref, a source id, a setting name. */
  target: string;
  /** Human-readable one-liner, written at the call site. */
  detail: string;
  outcome: AuditOutcome;
  /** Previous value, where the action changed something. */
  before?: string;
  after?: string;
  /** Chain link over the entry's own content plus the previous hash. */
  hash: string;
  prevHash: string;
}

export const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
  "auth:sign-in": "Signed in",
  "auth:sign-out": "Signed out",
  "auth:site-switch": "Switched site",
  "residency:change": "Data residency changed",
  "retention:change": "Retention period changed",
  "encryption:change": "Encryption setting changed",
  "data:export": "Data exported",
  "detector:config-change": "Detector tuning changed",
  "directory:sync": "Directory sync",
  "alert:status-change": "Alert status changed",
  "alert:assign": "Alert assigned",
  "alert:create": "Alert raised",
  "ingest:upload": "File uploaded",
  "ingest:merge": "Segments merged to asset layer",
  "compliance:generate": "Report generated",
  "compliance:submit": "Report marked submitted",
};

/** Actions worth surfacing as security-relevant rather than routine operations. */
export const GOVERNANCE_ACTIONS: AuditAction[] = [
  "auth:sign-in", "auth:sign-out", "auth:site-switch",
  "residency:change", "retention:change", "encryption:change",
  "data:export", "detector:config-change", "directory:sync",
];

export function isGovernance(action: AuditAction): boolean {
  return GOVERNANCE_ACTIONS.includes(action);
}

export const GENESIS_HASH = "0".repeat(8);

export interface AuditInput {
  actor: string;
  actorRole: string;
  action: AuditAction;
  target: string;
  detail: string;
  outcome?: AuditOutcome;
  before?: string;
  after?: string;
  /** Injectable for tests; defaults to now. */
  at?: Date;
}

function hashEntry(entry: Omit<AuditEvent, "hash">): string {
  return fingerprint({
    at: entry.at.toISOString(),
    actor: entry.actor,
    actorRole: entry.actorRole,
    action: entry.action,
    target: entry.target,
    detail: entry.detail,
    outcome: entry.outcome,
    before: entry.before ?? null,
    after: entry.after ?? null,
    prevHash: entry.prevHash,
  });
}

/** Returns a new log with the entry appended. Never mutates the input. */
export function appendAudit(log: AuditEvent[], input: AuditInput): AuditEvent[] {
  const prev = log[log.length - 1];
  const at = input.at ?? new Date();
  const base: Omit<AuditEvent, "hash"> = {
    id: `au-${at.getTime().toString(36)}-${log.length.toString(36)}`,
    at,
    actor: input.actor,
    actorRole: input.actorRole,
    action: input.action,
    target: input.target,
    detail: input.detail,
    outcome: input.outcome ?? "ok",
    before: input.before,
    after: input.after,
    prevHash: prev?.hash ?? GENESIS_HASH,
  };
  return [...log, { ...base, hash: hashEntry(base) }];
}

export interface ChainResult {
  intact: boolean;
  /** Index of the first entry that failed, or -1. */
  brokenAt: number;
  checked: number;
}

/** Recompute the chain. Any edit, reorder or deletion shows up here. */
export function verifyChain(log: AuditEvent[]): ChainResult {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < log.length; i++) {
    const entry = log[i];
    if (entry.prevHash !== prevHash) return { intact: false, brokenAt: i, checked: log.length };
    const { hash, ...rest } = entry;
    if (hashEntry(rest) !== hash) return { intact: false, brokenAt: i, checked: log.length };
    prevHash = hash;
  }
  return { intact: true, brokenAt: -1, checked: log.length };
}

/** Seed entries so the log is not empty on a first run. */
export function seedAudit(now: Date = new Date()): AuditEvent[] {
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
  let log: AuditEvent[] = [];
  const entries: AuditInput[] = [
    {
      at: hoursAgo(74), actor: "D. Villarreal", actorRole: "Utility Administrator",
      action: "residency:change", target: "Tenant storage policy",
      detail: "Storage model set during onboarding.", before: "—", after: "Cloud · Azure South Central US (San Antonio)",
    },
    {
      at: hoursAgo(73), actor: "D. Villarreal", actorRole: "Utility Administrator",
      action: "retention:change", target: "Tenant retention", detail: "Retention aligned to the records schedule.",
      before: "365 days", after: "1095 days",
    },
    {
      at: hoursAgo(50), actor: "D. Villarreal", actorRole: "Utility Administrator",
      action: "directory:sync", target: "Microsoft Entra ID", detail: "Simulated directory sync — 11 accounts matched.",
    },
    {
      at: hoursAgo(26), actor: "P. Nakamura", actorRole: "Systems Analyst",
      action: "data:export", target: "Meter register", detail: "Exported 92 rows to CSV.",
    },
    {
      at: hoursAgo(6), actor: "P. Nakamura", actorRole: "Systems Analyst",
      action: "detector:config-change", target: "LEAK-NET · minimum z-score",
      detail: "Tightened after a run of marginal findings.", before: "1.80", after: "2.00",
    },
  ];
  for (const e of entries) log = appendAudit(log, e);
  return log;
}
