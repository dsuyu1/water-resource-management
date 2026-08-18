// Single store for everything the app mutates: the signed-in role, the alert
// queue, digitization jobs, uploaded files, the audit trail and workspace
// preferences.
//
// Navigation state (which view, which entity, which date, which filter) lives
// in the URL rather than here — see lib/router.ts. Operational state persists
// to localStorage so a reload does not discard a shift's triage work.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  buildAlerts, nextStatus, suggestedCrew, type Alert, type AlertStatus,
} from "../lib/alerts";
import {
  buildCandidateSegments, seedDigitizeJobs, type DigitizeJob, type DigitizeStage,
} from "../lib/ingest";
import { SEED_USERS, SEED_ORGANIZATIONS, type CrmUser, type CrmOrganization } from "../lib/crm";
import {
  canSeeView, emptyScope, roleDef, scopeFor, type AccessScope, type Role,
} from "../lib/rbac";
import {
  PRINCIPALS_BY_ID, membershipAt, organizationById, siteById, sitesFor,
  type Principal, type Site,
} from "../lib/tenancy";
import { signIn as completeSignIn, type Session } from "../lib/auth";
import { TODAY, startOfDay } from "../lib/flow";
import { METERS_BY_ID } from "../lib/network";
import { severityByKey, type SeverityKey } from "../lib/severity";
import {
  fromDateParam, navigate, toDateParam, useRoute, type ViewKey,
} from "../lib/router";
import {
  DEFAULT_DETECTOR_CONFIG, configVersion, type DetectorConfig,
} from "../lib/detectorConfig";
import { appendAudit, seedAudit, verifyChain, type AuditEvent, type AuditInput } from "../lib/audit";
import { loadState, saveState, storedSizeKb } from "../lib/persist";
import {
  DEFAULT_OBLIGATIONS, type Obligation, type ObligationStatus, type Submission,
} from "../lib/compliance";

export type { ViewKey };

export type StorageMode = "cloud" | "hybrid" | "on-prem" | "none";

export interface StoragePolicy {
  mode: StorageMode;
  region: string;
  retentionDays: number;
  /** Telemetry is processed but never written to disk. */
  transientOnly: boolean;
  encryptAtRest: boolean;
}

export interface UploadRecord {
  id: string;
  fileName: string;
  sizeKb: number;
  rows: number;
  tags: number;
  at: Date;
  by: string;
}

export interface DrawnPipe {
  id: string;
  a: [number, number];
  b: [number, number];
  kind: "potable" | "wastewater";
}

export interface DrawnNode {
  id: string;
  latlng: [number, number];
  kind: "meter" | "junction";
  name?: string;
}

/** Overview panel sections the user can show or hide. */
export const PANEL_SECTIONS = [
  { key: "status", label: "System status" },
  { key: "detectors", label: "Detector scores" },
  { key: "composition", label: "Alert composition" },
  { key: "balance", label: "Water balance" },
  { key: "rainfall", label: "Rainfall & inflow" },
  { key: "hourly", label: "Night-flow profile" },
  { key: "zones", label: "Pressure zones" },
  { key: "assets", label: "Asset inventory" },
  { key: "year", label: "Year at a Glance" },
] as const;

export type PanelSectionKey = (typeof PANEL_SECTIONS)[number]["key"];

export type AlertsStatusFilter = "open" | "all" | AlertStatus;

interface AppStateValue {
  // ── Identity ──────────────────────────────────────────────────────────────
  /** Null when signed out — App renders the sign-in screen instead of the app. */
  principal: Principal | null;
  session: Session | null;
  signInAs: (principal: Principal, via: "sso" | "password" | "demo") => string | null;
  signOut: () => void;

  // ── Tenancy ───────────────────────────────────────────────────────────────
  /** Site currently being viewed. */
  site: Site | null;
  /** Sites this principal holds a membership at. */
  availableSites: Site[];
  setActiveSite: (siteId: string) => void;

  // ── Authorization ─────────────────────────────────────────────────────────
  /** Role at the active site. Not a property of the person. */
  role: Role;
  /** What this person may see at this site — zones included. */
  scope: AccessScope;
  user: { name: string; org: string };

  view: ViewKey;
  setView: (v: ViewKey) => void;
  alertsStatusFilter: AlertsStatusFilter;
  setAlertsStatusFilter: (f: AlertsStatusFilter) => void;

  theme: "light" | "dark";
  toggleTheme: () => void;

  /** Date the whole dashboard is looking at. */
  asOf: Date;
  setAsOf: React.Dispatch<React.SetStateAction<Date>>;

  alerts: Alert[];
  allAlerts: Alert[];
  alertsMonthFilter: number | null;
  setAlertsMonthFilter: (m: number | null) => void;
  selectedAlertId: string | null;
  selectAlert: (id: string | null) => void;
  addAlert: (input: { title: string; severity: SeverityKey; zoneId: string; detail: string }) => string;
  advanceAlert: (id: string, note?: string) => void;
  setAlertStatus: (id: string, status: AlertStatus, note?: string) => void;
  assignAlert: (id: string, assigneeId: string, crew: string) => void;
  updateAlertCrm: (id: string, updates: Partial<Alert>) => void;
  rebuildDetectorQueue: () => void;

  crmUsers: CrmUser[];
  setCrmUsers: (u: CrmUser[]) => void;
  crmOrgs: CrmOrganization[];
  setCrmOrgs: (o: CrmOrganization[]) => void;

  addNote: (id: string, text: string, isInternal?: boolean) => void;

  selectedMeterId: string | null;
  selectMeter: (id: string | null) => void;

  jobs: DigitizeJob[];
  startJob: (fileName: string, sizeKb: number) => string;
  advanceJob: (id: string, stage: DigitizeStage, progress: number) => void;
  approveSegments: (jobId: string, segmentIds: string[]) => void;
  mergeJob: (jobId: string) => void;

  uploads: UploadRecord[];
  addUpload: (u: Omit<UploadRecord, "id" | "at" | "by">) => void;

  storage: StoragePolicy;
  setStorage: (p: StoragePolicy) => void;

  detectorConfig: DetectorConfig;
  setDetectorConfig: (c: DetectorConfig, changeNote?: { field: string; before: string; after: string }) => void;
  resetDetectorConfig: () => void;
  detectorVersion: string;

  audit: AuditEvent[];
  logAudit: (input: Omit<AuditInput, "actor" | "actorRole">) => void;
  auditIntact: boolean;

  obligations: Obligation[];
  setObligationStatus: (id: string, status: ObligationStatus) => void;
  submissions: Submission[];
  addSubmission: (s: Submission) => void;

  enabledSections: PanelSectionKey[];
  toggleSection: (k: PanelSectionKey) => void;

  /** Size of the persisted snapshot, KB — shown in Settings. */
  storedKb: number;
  clearOperationalState: () => void;

  drawnPipes: DrawnPipe[];
  addDrawnPipe: (pipe: DrawnPipe) => void;
  updateDrawnPipe: (id: string, updates: Partial<{ kind: "potable" | "wastewater" }>) => void;
  removeDrawnPipe: (id: string) => void;
  drawnNodes: DrawnNode[];
  addDrawnNode: (node: DrawnNode) => void;
  updateDrawnNode: (id: string, updates: Partial<{ kind: "meter" | "junction"; name?: string }>) => void;
  removeDrawnNode: (id: string) => void;
  undoDraw: () => void;
  redoDraw: () => void;
}

const Ctx = createContext<AppStateValue | null>(null);

const PREF_KEY = "waterline.prefs.v1";
const STATE_KEY = "waterline.state.v3";
const SESSION_KEY = "waterline.session.v1";

function loadPrefs(): Partial<{ theme: "light" | "dark"; sections: PanelSectionKey[] }> {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    // A stored session naming a principal or site this build no longer has is
    // discarded rather than half-applied.
    const principal = PRINCIPALS_BY_ID[parsed.principalId];
    if (!principal || !principal.memberships.some((m) => m.siteId === parsed.siteId)) return null;
    return { ...parsed, startedAt: new Date(parsed.startedAt) };
  } catch {
    return null;
  }
}

/** Everything written to disk. Shaped like an API payload so the swap is a transport change. */
interface PersistedOperationalState {
  alerts: Alert[];
  jobs: DigitizeJob[];
  uploads: UploadRecord[];
  storage: StoragePolicy;
  audit: AuditEvent[];
  detectorConfig: DetectorConfig;
  obligations: Obligation[];
  submissions: Submission[];
  drawnPipes: DrawnPipe[];
  drawnNodes: DrawnNode[];
}

const DEFAULT_STORAGE: StoragePolicy = {
  mode: "cloud",
  region: "Azure — South Central US (San Antonio)",
  retentionDays: 1095,
  transientOnly: false,
  encryptAtRest: true,
};

function seedOperationalState(): PersistedOperationalState {
  return {
    alerts: buildAlerts(),
    jobs: seedDigitizeJobs(),
    uploads: [],
    storage: DEFAULT_STORAGE,
    audit: seedAudit(),
    detectorConfig: DEFAULT_DETECTOR_CONFIG,
    obligations: DEFAULT_OBLIGATIONS(),
    submissions: [],
    drawnPipes: [],
    drawnNodes: [],
  };
}

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const prefs = useMemo(loadPrefs, []);
  const route = useRoute();

  // ── Persisted operational state ────────────────────────────────────────────
  const initial = useMemo(() => {
    const { value } = loadState<PersistedOperationalState>(STATE_KEY);
    const seed = seedOperationalState();
    // Merge rather than replace: a payload written by an older build may be
    // missing keys added since, and a missing key should fall back to its seed
    // rather than taking the app down.
    return value ? { ...seed, ...value } : seed;
  }, []);

  const [session, setSession] = useState<Session | null>(loadSession);
  const [theme, setTheme] = useState<"light" | "dark">(prefs.theme ?? "dark");
  const [allAlerts, setAlerts] = useState<Alert[]>(initial.alerts);
  const [alertsMonthFilter, setAlertsMonthFilter] = useState<number | null>(null);
  const [jobs, setJobs] = useState<DigitizeJob[]>(initial.jobs);
  const [uploads, setUploads] = useState<UploadRecord[]>(initial.uploads);
  const [storage, setStorageState] = useState<StoragePolicy>(initial.storage);
  const [audit, setAudit] = useState<AuditEvent[]>(initial.audit);
  const [detectorConfig, setDetectorConfigState] = useState<DetectorConfig>(initial.detectorConfig);
  const [obligations, setObligations] = useState<Obligation[]>(initial.obligations);
  const [submissions, setSubmissions] = useState<Submission[]>(initial.submissions);
  const [crmUsers, setCrmUsers] = useState<CrmUser[]>(SEED_USERS);
  const [crmOrgs, setCrmOrgs] = useState<CrmOrganization[]>(SEED_ORGANIZATIONS);
  const [storedKb, setStoredKb] = useState(0);

  const [enabledSections, setEnabledSections] = useState<PanelSectionKey[]>(
    prefs.sections ?? PANEL_SECTIONS.map((s) => s.key),
  );
  const [drawState, setDrawState] = useState({
    history: [{ pipes: initial.drawnPipes, nodes: initial.drawnNodes }],
    index: 0,
  });

  const drawnPipes = drawState.history[drawState.index].pipes;
  const drawnNodes = drawState.history[drawState.index].nodes;

  // ── Derived identity, tenancy and scope ────────────────────────────────────
  const principal = session ? PRINCIPALS_BY_ID[session.principalId] ?? null : null;
  const site = session ? siteById(session.siteId) ?? null : null;
  const availableSites = useMemo(() => (principal ? sitesFor(principal) : []), [principal]);

  // Role is a property of the membership at the *active site*, not of the
  // person. The same principal can be an analyst here and a contractor there.
  const membership = principal && site ? membershipAt(principal, site.id) : null;
  const role: Role = membership?.role ?? "contractor";
  const scope: AccessScope = useMemo(
    () => (membership && site ? scopeFor(membership, site) : emptyScope(site?.id)),
    [membership, site],
  );

  const actor = principal?.name ?? "Unknown";
  const actorRole = roleDef(role).name;
  const organization = principal ? organizationById(principal.organizationId) : undefined;

  // ── Route-derived navigation state ─────────────────────────────────────────
  const view: ViewKey = canSeeView(role, route.view) ? route.view : "overview";

  // A deep link into a view this role cannot open lands on the overview rather
  // than an empty shell — and the URL is corrected so a refresh stays put.
  useEffect(() => {
    if (!canSeeView(role, route.view)) {
      navigate({ view: "overview", id: null }, { replace: true });
    }
  }, [role, route.view]);

  const asOf = useMemo(() => fromDateParam(route.asOf) ?? TODAY, [route.asOf]);

  const setAsOf = useCallback<React.Dispatch<React.SetStateAction<Date>>>((action) => {
    const current = fromDateParam(route.asOf) ?? TODAY;
    const next = startOfDay(typeof action === "function" ? (action as (d: Date) => Date)(current) : action);
    const param = next.getTime() === TODAY.getTime() ? null : toDateParam(next);
    // Scrubbing the timeline should not fill the back stack with every frame.
    navigate({ asOf: param }, { replace: true });
  }, [route.asOf]);

  const alertsStatusFilter = (route.status ?? "open") as AlertsStatusFilter;
  const setAlertsStatusFilter = useCallback((f: AlertsStatusFilter) => {
    navigate({ status: f === "open" ? null : f }, { replace: true });
  }, []);

  const setView = useCallback((v: ViewKey) => {
    navigate({ view: v, id: null });
  }, []);

  // Entities are addressed in the URL by the identifier people say out loud.
  const selectedAlertId = useMemo(() => {
    if (view !== "alerts" || !route.id) return null;
    return allAlerts.find((a) => a.ref === route.id)?.id ?? null;
  }, [view, route.id, allAlerts]);

  const selectedMeterId = useMemo(() => {
    if ((view !== "meters" && view !== "overview") || !route.id) return null;
    const byTag = Object.values(METERS_BY_ID).find((m) => m.tag === route.id);
    return byTag?.id ?? null;
  }, [view, route.id]);

  const selectAlert = useCallback((id: string | null) => {
    if (!id) return navigate({ id: null });
    const ref = allAlerts.find((a) => a.id === id)?.ref ?? null;
    navigate({ view: "alerts", id: ref });
  }, [allAlerts]);

  const selectMeter = useCallback((id: string | null) => {
    const tag = id ? METERS_BY_ID[id]?.tag ?? null : null;
    // On the map this is a highlight, not a page — don't fill the back stack.
    navigate({ id: tag }, { replace: view === "overview" });
  }, [view]);

  const alerts = useMemo(() => {
    if (alertsMonthFilter === null) return allAlerts;
    return allAlerts.filter(
      (a) => a.openedAt.getMonth() === alertsMonthFilter && a.openedAt.getFullYear() === asOf.getFullYear(),
    );
  }, [allAlerts, alertsMonthFilter, asOf]);

  // ── Effects ────────────────────────────────────────────────────────────────
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({ theme, sections: enabledSections }));
    } catch {
      /* storage disabled — preferences just won't persist */
    }
  }, [theme, enabledSections]);

  // The session is a separate key from preferences: signing out clears one and
  // leaves the other, and a stale session must not take the workspace with it.
  useEffect(() => {
    try {
      if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_KEY);
    } catch {
      /* storage disabled — the session just won't survive a reload */
    }
  }, [session]);

  // Debounced so timeline scrubbing and rapid triage don't thrash localStorage.
  const saveTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const payload: PersistedOperationalState = {
      alerts: allAlerts, jobs, uploads, storage, audit, detectorConfig,
      obligations, submissions, drawnPipes, drawnNodes,
    };
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveState(STATE_KEY, payload);
      setStoredKb(storedSizeKb(STATE_KEY));
    }, 400);
    return () => window.clearTimeout(saveTimer.current);
  }, [allAlerts, jobs, uploads, storage, audit, detectorConfig, obligations, submissions, drawnPipes, drawnNodes]);

  const auditIntact = useMemo(() => verifyChain(audit).intact, [audit]);

  // ── Audit ──────────────────────────────────────────────────────────────────
  const logAudit = useCallback((input: Omit<AuditInput, "actor" | "actorRole">) => {
    setAudit((log) => appendAudit(log, { ...input, actor, actorRole }));
  }, [actor, actorRole]);

  const signInAs = useCallback(
    (who: Principal, via: "sso" | "password" | "demo"): string | null => {
      const result = completeSignIn(who, via, session?.siteId ?? null);
      if ("error" in result) return result.error;

      const landing = siteById(result.session.siteId);
      setSession(result.session);
      setAudit((log) => appendAudit(log, {
        actor: who.name,
        actorRole: roleDef(result.role).name,
        action: "auth:sign-in",
        target: landing ? `${landing.utilityName} (${landing.name})` : result.session.siteId,
        detail: via === "demo"
          ? "Demo account selected — no credential was verified and no identity provider was contacted."
          : `Signed in via ${via === "sso" ? "single sign-on" : "password"}. ${result.session.roleBasis}`,
        after: roleDef(result.role).name,
      }));
      navigate({ view: "overview", id: null }, { replace: true });
      return null;
    },
    [session?.siteId],
  );

  const signOut = useCallback(() => {
    if (principal) {
      setAudit((log) => appendAudit(log, {
        actor: principal.name, actorRole,
        action: "auth:sign-out", target: "Session", detail: "Session ended.",
      }));
    }
    setSession(null);
    navigate({ view: "overview", id: null }, { replace: true });
  }, [principal, actorRole]);

  /**
   * Switch site. Not a re-authentication — one identity, many memberships, so
   * this is a scope change on the session that is already open. Selection is
   * checked against membership rather than trusted from the caller.
   */
  const setActiveSite = useCallback((siteId: string) => {
    if (!principal || !session) return;
    if (!principal.memberships.some((m) => m.siteId === siteId)) return;
    if (session.siteId === siteId) return;

    const from = siteById(session.siteId);
    const to = siteById(siteId);
    const nextRole = membershipAt(principal, siteId)?.role;

    setSession({ ...session, siteId });
    setAudit((log) => appendAudit(log, {
      actor: principal.name, actorRole,
      action: "auth:site-switch",
      target: to ? `${to.utilityName} (${to.name})` : siteId,
      detail: nextRole
        ? `Now acting as ${roleDef(nextRole).name} at ${to?.name ?? siteId}.`
        : "Site changed.",
      before: from?.name, after: to?.name,
    }));
    // The previous site's entity ids mean nothing here.
    navigate({ id: null }, { replace: true });
  }, [principal, session, actorRole]);

  // ── Alerts ─────────────────────────────────────────────────────────────────
  const mutate = useCallback((id: string, fn: (a: Alert) => Alert) => {
    setAlerts((list) => list.map((a) => (a.id === id ? fn(a) : a)));
  }, []);

  // Note on the pattern used through this section: everything the audit entry
  // needs is read from current state *before* the setter is called. Reading it
  // out of the updater closure instead would look like it works and silently
  // log blanks — React runs updaters during render, not at the call site.
  const setAlertStatus = useCallback((id: string, status: AlertStatus, note?: string) => {
    const current = allAlerts.find((a) => a.id === id);
    if (!current) return;
    const text = note ?? `Status changed to ${status}.`;

    setAlerts((list) => list.map((a) => (
      a.id === id
        ? { ...a, status, activity: [...a.activity, { at: new Date(), actor, text }] }
        : a
    )));
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "alert:status-change", target: current.ref,
      detail: text, before: current.status, after: status,
    }));
  }, [actor, actorRole, allAlerts]);

  const addAlert = useCallback(
    (input: { title: string; severity: SeverityKey; zoneId: string; detail: string }) => {
      const id = `a-m${Date.now().toString(36)}`;
      const now = new Date();
      const sev = severityByKey(input.severity);
      const ref = `CR-${String(2200 + allAlerts.filter((a) => a.source === "customer").length).padStart(4, "0")}`;

      setAlerts((list) => [
        {
          id,
          ref,
          source: "customer",
          zoneId: input.zoneId,
          title: input.title,
          severity: input.severity,
          score: { info: 1, low: 2.4, moderate: 4.5, high: 6.8, critical: 8.6 }[input.severity],
          confidence: 0.5,
          status: "new",
          openedAt: now,
          dueAt: new Date(now.getTime() + sev.slaHours * 3600_000),
          features: [{ label: "Reported by", value: "Manual intake", weight: 0.5 }],
          impactGpd: 0,
          activity: [{ at: now, actor, text: input.detail || "Report logged." }],
        },
        ...list,
      ]);
      setAudit((log) => appendAudit(log, {
        actor, actorRole, action: "alert:create", target: ref,
        detail: `${input.title} — raised by hand at ${input.severity} severity.`,
      }));
      return id;
    },
    [actor, actorRole, allAlerts],
  );

  const advanceAlert = useCallback((id: string, note?: string) => {
    const current = allAlerts.find((a) => a.id === id);
    if (!current) return;
    const next = nextStatus(current.status);
    if (!next) return;

    // Dispatching has to actually dispatch: a ticket cannot sit in "assigned"
    // with nobody's name on it.
    const dispatching = next === "assigned" && !current.assigneeId;
    const crew = dispatching ? suggestedCrew(current) : null;
    const workOrder = dispatching
      ? current.workOrder ?? `WO-${String(26000 + Math.floor(Math.random() * 900)).padStart(5, "0")}`
      : current.workOrder;
    const text = note ?? (crew
      ? `Dispatched to ${crew.name} (${crew.lead}). Work order ${workOrder}.`
      : `Moved to ${next}.`);

    setAlerts((list) =>
      list.map((a) => {
        if (a.id !== id) return a;
        const activity = [...a.activity, { at: new Date(), actor, text }];
        return crew
          ? {
              ...a,
              status: next,
              crew: crew.name,
              assigneeId: crmUsers.find((u) => u.name === crew.lead)?.id,
              workOrder,
              activity,
            }
          : { ...a, status: next, activity };
      }),
    );
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "alert:status-change", target: current.ref,
      detail: text, before: current.status, after: next,
    }));
  }, [actor, actorRole, crmUsers, allAlerts]);

  const assignAlert = useCallback((id: string, assigneeId: string, crew: string) => {
    const current = allAlerts.find((a) => a.id === id);
    if (!current) return;
    const assigneeName = crmUsers.find((u) => u.id === assigneeId)?.name ?? assigneeId;
    const text = `Assigned to ${crew} (${assigneeName}).`;

    setAlerts((list) =>
      list.map((a) => (
        a.id === id
          ? { ...a, status: "assigned" as AlertStatus, assigneeId, crew, activity: [...a.activity, { at: new Date(), actor, text }] }
          : a
      )),
    );
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "alert:assign", target: current.ref,
      detail: text, before: current.crew ?? "Unassigned", after: crew,
    }));
  }, [actor, actorRole, crmUsers, allAlerts]);

  const updateAlertCrm = useCallback((id: string, updates: Partial<Alert>) => {
    setAlerts((list) => list.map((a) => (a.id === id ? { ...a, ...updates } : a)));
  }, []);

  const addNote = useCallback((id: string, text: string, isInternal?: boolean) => {
    setAlerts((list) => list.map((alert) => {
      if (alert.id !== id) return alert;
      return { ...alert, activity: [...alert.activity, { at: new Date(), actor, text, isInternal }] };
    }));
  }, [actor]);

  /**
   * Re-run the detectors and replace the detector-sourced tickets. Retuning does
   * not retroactively rewrite history, so this is deliberately an explicit
   * action rather than a side effect of changing a threshold: customer reports
   * and any triage work on them survive untouched.
   */
  const rebuildDetectorQueue = useCallback(() => {
    setAlerts((list) => {
      const kept = list.filter((a) => a.source !== "detector");
      const rebuilt = buildAlerts(asOf, detectorConfig).filter((a) => a.source === "detector");
      return [...rebuilt, ...kept].sort((a, b) => b.score - a.score);
    });
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "detector:config-change", target: "Alert queue",
      detail: `Detector queue rebuilt at config ${configVersion(detectorConfig)}. Customer reports preserved.`,
    }));
  }, [asOf, detectorConfig, actor, actorRole]);

  // ── Jobs & uploads ─────────────────────────────────────────────────────────
  const startJob = useCallback((fileName: string, sizeKb: number) => {
    const id = `dz-${Date.now().toString(36)}`;
    setJobs((list) => [
      {
        id,
        fileName,
        fileSizeKb: sizeKb,
        sheetLabel: fileName.replace(/\.[^.]+$/, "").replace(/[-_]/g, " "),
        submittedBy: organization?.name ?? "Unknown organization",
        submittedAt: new Date(),
        stage: "queued",
        progress: 0,
        segments: [],
        notes: [],
      },
      ...list,
    ]);
    return id;
  }, [organization]);

  const advanceJob = useCallback((id: string, stage: DigitizeStage, progress: number) => {
    setJobs((list) =>
      list.map((j) => {
        if (j.id !== id) return j;
        const segments = stage === "review" && j.segments.length === 0
          ? buildCandidateSegments(j.id, 18 + Math.floor(Math.random() * 22))
          : j.segments;
        const notes = stage === "review" && j.notes.length === 0
          ? [
              "Control points matched against the parcel base layer.",
              `${segments.filter((s) => s.needsReview).length} of ${segments.length} segments fell below the auto-accept threshold.`,
            ]
          : j.notes;
        return { ...j, stage, progress, segments, notes };
      }),
    );
  }, []);

  const approveSegments = useCallback((jobId: string, segmentIds: string[]) => {
    const set = new Set(segmentIds);
    setJobs((list) =>
      list.map((j) =>
        j.id === jobId
          ? { ...j, segments: j.segments.map((s) => (set.has(s.id) ? { ...s, approved: true, needsReview: false } : s)) }
          : j,
      ),
    );
  }, []);

  const mergeJob = useCallback((jobId: string) => {
    const current = jobs.find((j) => j.id === jobId);
    if (!current) return;
    const count = current.segments.filter((s) => s.approved).length;
    const note = `Merged ${count} approved segments into the asset layer.`;

    setJobs((list) =>
      list.map((j) => (
        j.id === jobId ? { ...j, stage: "done" as DigitizeStage, notes: [...j.notes, note] } : j
      )),
    );
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "ingest:merge", target: current.sheetLabel, detail: note,
    }));
  }, [actor, actorRole, jobs]);

  const addUpload = useCallback((u: Omit<UploadRecord, "id" | "at" | "by">) => {
    setUploads((list) => [{ ...u, id: `up-${Date.now().toString(36)}`, at: new Date(), by: actor }, ...list]);
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "ingest:upload", target: u.fileName,
      detail: `${u.rows.toLocaleString()} rows across ${u.tags} tags, ${u.sizeKb} KB.`,
    }));
  }, [actor, actorRole]);

  // ── Tenant policy ──────────────────────────────────────────────────────────
  const setStorage = useCallback((p: StoragePolicy) => {
    const prev = storage;
    const changes: AuditInput[] = [];

    if (prev.mode !== p.mode || prev.region !== p.region) {
      changes.push({
        actor, actorRole, action: "residency:change", target: "Tenant storage policy",
        detail: "Data residency changed.",
        before: `${prev.mode} · ${prev.region}`, after: `${p.mode} · ${p.region}`,
      });
    }
    if (prev.retentionDays !== p.retentionDays) {
      changes.push({
        actor, actorRole, action: "retention:change", target: "Tenant retention",
        detail: "Retention period changed.",
        before: `${prev.retentionDays} days`, after: `${p.retentionDays} days`,
      });
    }
    if (prev.encryptAtRest !== p.encryptAtRest || prev.transientOnly !== p.transientOnly) {
      changes.push({
        actor, actorRole, action: "encryption:change", target: "Tenant encryption",
        detail: "Storage handling changed.",
        before: `encrypted ${prev.encryptAtRest}, transient ${prev.transientOnly}`,
        after: `encrypted ${p.encryptAtRest}, transient ${p.transientOnly}`,
      });
    }

    setStorageState(p);
    if (changes.length) {
      setAudit((log) => changes.reduce((acc, c) => appendAudit(acc, c), log));
    }
  }, [actor, actorRole, storage]);

  const setDetectorConfig = useCallback(
    (c: DetectorConfig, changeNote?: { field: string; before: string; after: string }) => {
      setDetectorConfigState(c);
      setAudit((log) => appendAudit(log, {
        actor, actorRole, action: "detector:config-change",
        target: changeNote?.field ?? "Detector configuration",
        detail: `Configuration now ${configVersion(c)}.`,
        before: changeNote?.before, after: changeNote?.after,
      }));
    },
    [actor, actorRole],
  );

  const resetDetectorConfig = useCallback(() => {
    setDetectorConfigState(DEFAULT_DETECTOR_CONFIG);
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "detector:config-change", target: "Detector configuration",
      detail: "Reset to shipped defaults.", after: configVersion(DEFAULT_DETECTOR_CONFIG),
    }));
  }, [actor, actorRole]);

  // ── Compliance ─────────────────────────────────────────────────────────────
  const setObligationStatus = useCallback((id: string, status: ObligationStatus) => {
    setObligations((list) => list.map((o) => (o.id === id ? { ...o, status } : o)));
  }, []);

  const addSubmission = useCallback((s: Submission) => {
    setSubmissions((list) => [s, ...list]);
  }, []);

  // ── Workspace ──────────────────────────────────────────────────────────────
  const toggleSection = useCallback((k: PanelSectionKey) => {
    setEnabledSections((list) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]));
  }, []);

  const clearOperationalState = useCallback(() => {
    const seed = seedOperationalState();
    setAlerts(seed.alerts);
    setJobs(seed.jobs);
    setUploads(seed.uploads);
    setStorageState(seed.storage);
    setDetectorConfigState(seed.detectorConfig);
    setObligations(seed.obligations);
    setSubmissions(seed.submissions);
    setDrawState({ history: [{ pipes: [], nodes: [] }], index: 0 });
    // The audit log is deliberately not cleared — a wipe is itself an event.
    setAudit((log) => appendAudit(log, {
      actor, actorRole, action: "residency:change", target: "Local operational state",
      detail: "Operational state reset to the seeded scenario.",
    }));
  }, [actor, actorRole]);

  // ── Drawing ────────────────────────────────────────────────────────────────
  type DrawFrame = { pipes: DrawnPipe[]; nodes: DrawnNode[] };

  const pushDrawState = useCallback((updater: (state: DrawFrame) => DrawFrame) => {
    setDrawState((prev) => {
      const next = updater(prev.history[prev.index]);
      const newHistory = prev.history.slice(0, prev.index + 1);
      newHistory.push(next);
      return { history: newHistory, index: newHistory.length - 1 };
    });
  }, []);

  const undoDraw = useCallback(() => {
    setDrawState((prev) => ({ ...prev, index: Math.max(0, prev.index - 1) }));
  }, []);

  const redoDraw = useCallback(() => {
    setDrawState((prev) => ({ ...prev, index: Math.min(prev.history.length - 1, prev.index + 1) }));
  }, []);

  const addDrawnPipe = useCallback((pipe: DrawnPipe) => {
    pushDrawState((prev) => ({ ...prev, pipes: [...prev.pipes, pipe] }));
  }, [pushDrawState]);

  const updateDrawnPipe = useCallback((id: string, updates: Partial<{ kind: "potable" | "wastewater" }>) => {
    pushDrawState((prev) => ({ ...prev, pipes: prev.pipes.map((p) => (p.id === id ? { ...p, ...updates } : p)) }));
  }, [pushDrawState]);

  const removeDrawnPipe = useCallback((id: string) => {
    pushDrawState((prev) => ({ ...prev, pipes: prev.pipes.filter((p) => p.id !== id) }));
  }, [pushDrawState]);

  const addDrawnNode = useCallback((node: DrawnNode) => {
    pushDrawState((prev) => ({ ...prev, nodes: [...prev.nodes, node] }));
  }, [pushDrawState]);

  const updateDrawnNode = useCallback((id: string, updates: Partial<{ kind: "meter" | "junction"; name?: string }>) => {
    pushDrawState((prev) => ({ ...prev, nodes: prev.nodes.map((n) => (n.id === id ? { ...n, ...updates } : n)) }));
  }, [pushDrawState]);

  const removeDrawnNode = useCallback((id: string) => {
    pushDrawState((prev) => ({ ...prev, nodes: prev.nodes.filter((n) => n.id !== id) }));
  }, [pushDrawState]);

  const value: AppStateValue = {
    principal, session, signInAs, signOut,
    site, availableSites, setActiveSite,
    role, scope,
    user: { name: principal?.name ?? "—", org: organization?.name ?? "—" },
    view, setView,
    theme,
    toggleTheme: () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    alertsStatusFilter, setAlertsStatusFilter,
    asOf, setAsOf,
    alerts, allAlerts,
    alertsMonthFilter, setAlertsMonthFilter,
    selectedAlertId, selectAlert,
    addAlert, advanceAlert, setAlertStatus, assignAlert, updateAlertCrm, addNote,
    rebuildDetectorQueue,
    crmUsers, setCrmUsers,
    crmOrgs, setCrmOrgs,
    selectedMeterId, selectMeter,
    jobs, startJob, advanceJob, approveSegments, mergeJob,
    uploads, addUpload,
    storage, setStorage,
    detectorConfig, setDetectorConfig, resetDetectorConfig,
    detectorVersion: configVersion(detectorConfig),
    audit, logAudit, auditIntact,
    obligations, setObligationStatus,
    submissions, addSubmission,
    enabledSections, toggleSection,
    storedKb, clearOperationalState,
    drawnPipes, addDrawnPipe, updateDrawnPipe, removeDrawnPipe,
    drawnNodes, addDrawnNode, updateDrawnNode, removeDrawnNode,
    undoDraw, redoDraw,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppStateValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp must be used inside <AppStateProvider>");
  return v;
}
