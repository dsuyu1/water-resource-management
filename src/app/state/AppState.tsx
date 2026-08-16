// Single in-memory store for everything the demo mutates: the signed-in role,
// the alert queue, digitization jobs, uploaded files and workspace preferences.
// Preferences persist to localStorage; operational data does not, so a reload
// returns to the seeded scenario.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  buildAlerts, nextStatus, suggestedCrew, type Alert, type AlertStatus,
} from "../lib/alerts";
import {
  buildCandidateSegments, seedDigitizeJobs, type DigitizeJob, type DigitizeStage,
} from "../lib/ingest";
import { SEED_USERS, SEED_ORGANIZATIONS, type CrmUser, type CrmOrganization } from "../lib/crm";
import { ROLE_USER, type Role } from "../lib/rbac";
import { TODAY } from "../lib/flow";
import { severityByKey, type SeverityKey } from "../lib/severity";

export type ViewKey = "overview" | "alerts" | "meters" | "ingest" | "settings" | "directory" | "profile";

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

interface AppStateValue {
  role: Role;
  setRole: (r: Role) => void;
  user: { name: string; org: string };

  view: ViewKey;
  setView: (v: ViewKey) => void;
  alertsStatusFilter: "open" | "all" | import("../lib/alerts").AlertStatus;
  setAlertsStatusFilter: (f: "open" | "all" | import("../lib/alerts").AlertStatus) => void;

  theme: "light" | "dark";
  toggleTheme: () => void;

  /** Date the whole dashboard is looking at. */
  asOf: Date;
  setAsOf: (d: Date) => void;

  alerts: Alert[];
  selectedAlertId: string | null;
  selectAlert: (id: string | null) => void;
  addAlert: (input: { title: string; severity: SeverityKey; zoneId: string; detail: string }) => string;
  advanceAlert: (id: string, note?: string) => void;
  setAlertStatus: (id: string, status: AlertStatus, note?: string) => void;
  assignAlert: (id: string, assigneeId: string, crew: string) => void;
  updateAlertCrm: (id: string, updates: Partial<Alert>) => void;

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

  enabledSections: PanelSectionKey[];
  toggleSection: (k: PanelSectionKey) => void;
}

const Ctx = createContext<AppStateValue | null>(null);

const PREF_KEY = "waterline.prefs.v1";

function loadPrefs(): Partial<{ theme: "light" | "dark"; sections: PanelSectionKey[]; role: Role }> {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const prefs = useMemo(loadPrefs, []);

  const [role, setRole] = useState<Role>(prefs.role ?? "analyst");
  const [view, setView] = useState<ViewKey>("overview");
  const [alertsStatusFilter, setAlertsStatusFilter] = useState<"open" | "all" | import("../lib/alerts").AlertStatus>("open");
  const [theme, setTheme] = useState<"light" | "dark">(prefs.theme ?? "dark");
  const [asOf, setAsOf] = useState<Date>(TODAY);
  const [crmUsers, setCrmUsers] = useState<CrmUser[]>(SEED_USERS);
  const [crmOrgs, setCrmOrgs] = useState<CrmOrganization[]>(SEED_ORGANIZATIONS);
  const [alerts, setAlerts] = useState<Alert[]>(() => buildAlerts());
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [selectedMeterId, setSelectedMeterId] = useState<string | null>(null);
  const [jobs, setJobs] = useState<DigitizeJob[]>(() => seedDigitizeJobs());
  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [storage, setStorage] = useState<StoragePolicy>({
    mode: "cloud",
    region: "Azure — South Central US (San Antonio)",
    retentionDays: 1095,
    transientOnly: false,
    encryptAtRest: true,
  });
  const [enabledSections, setEnabledSections] = useState<PanelSectionKey[]>(
    prefs.sections ?? PANEL_SECTIONS.map((s) => s.key),
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({ theme, sections: enabledSections, role }));
    } catch {
      /* storage disabled — preferences just won't persist */
    }
  }, [theme, enabledSections, role]);

  const actor = ROLE_USER[role].name;

  const mutate = useCallback((id: string, fn: (a: Alert) => Alert) => {
    setAlerts((list) => list.map((a) => (a.id === id ? fn(a) : a)));
  }, []);

  const setAlertStatus = useCallback((id: string, status: AlertStatus, note?: string) => {
    mutate(id, (a) => ({
      ...a,
      status,
      activity: [...a.activity, { at: new Date(), actor, text: note ?? `Status changed to ${status}.` }],
    }));
  }, [mutate, actor]);

  const addAlert = useCallback(
    (input: { title: string; severity: SeverityKey; zoneId: string; detail: string }) => {
      const id = `a-m${Date.now().toString(36)}`;
      const now = new Date();
      const sev = severityByKey(input.severity);
      setAlerts((list) => [
        {
          id,
          ref: `CR-${String(2200 + list.filter((a) => a.source === "customer").length).padStart(4, "0")}`,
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
      return id;
    },
    [actor],
  );

  const advanceAlert = useCallback((id: string, note?: string) => {
    setAlerts((list) =>
      list.map((a) => {
        if (a.id !== id) return a;
        const next = nextStatus(a.status);
        if (!next) return a;

        // Dispatching has to actually dispatch: a ticket cannot sit in
        // "assigned" with nobody's name on it.
        if (next === "assigned" && !("assigneeId" in a && a.assigneeId)) {
          const crew = suggestedCrew(a);
          const workOrder = a.workOrder ?? `WO-${String(26000 + Math.floor(Math.random() * 900)).padStart(5, "0")}`;
          return {
            ...a,
            status: next,
            crew: crew.name,
            assigneeId: crmUsers.find(u => u.name === crew.lead)?.id,
            workOrder,
            activity: [
              ...a.activity,
              { at: new Date(), actor, text: note ?? `Dispatched to ${crew.name} (${crew.lead}). Work order ${workOrder}.` },
            ],
          };
        }

        return {
          ...a,
          status: next,
          activity: [...a.activity, { at: new Date(), actor, text: note ?? `Moved to ${next}.` }],
        };
      }),
    );
  }, [actor, crmUsers]);

  const assignAlert = useCallback((id: string, assigneeId: string, crew: string) => {
    const assigneeName = crmUsers.find(u => u.id === assigneeId)?.name ?? assigneeId;
    setAlerts((alerts) =>
      alerts.map((a) =>
        a.id === id
          ? {
              ...a,
              status: "assigned",
              assigneeId,
              crew,
              activity: [...a.activity, { at: new Date(), actor, text: `Assigned to ${crew} (${assigneeName}).` }],
            }
          : a
      )
    );
  }, [actor, crmUsers]);

  const updateAlertCrm = useCallback((id: string, updates: Partial<Alert>) => {
    setAlerts((alerts) => alerts.map((a) => (a.id === id ? { ...a, ...updates } : a)));
  }, []);

  const addNote = useCallback((id: string, text: string, isInternal?: boolean) => {
    setAlerts((a) => a.map((alert) => {
      if (alert.id !== id) return alert;
      const activity = [...alert.activity, { at: new Date(), actor: actor, text, isInternal }];
      return { ...alert, activity };
    }));
  }, [actor]);

  const startJob = useCallback((fileName: string, sizeKb: number) => {
    const id = `dz-${Date.now().toString(36)}`;
    setJobs((list) => [
      {
        id,
        fileName,
        fileSizeKb: sizeKb,
        sheetLabel: fileName.replace(/\.[^.]+$/, "").replace(/[-_]/g, " "),
        submittedBy: ROLE_USER[role].org,
        submittedAt: new Date(),
        stage: "queued",
        progress: 0,
        segments: [],
        notes: [],
      },
      ...list,
    ]);
    return id;
  }, [role]);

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
    setJobs((list) =>
      list.map((j) =>
        j.id === jobId
          ? {
              ...j,
              stage: "done" as DigitizeStage,
              notes: [...j.notes, `Merged ${j.segments.filter((s) => s.approved).length} approved segments into the asset layer.`],
            }
          : j,
      ),
    );
  }, []);

  const addUpload = useCallback((u: Omit<UploadRecord, "id" | "at" | "by">) => {
    setUploads((list) => [{ ...u, id: `up-${Date.now().toString(36)}`, at: new Date(), by: actor }, ...list]);
  }, [actor]);

  const toggleSection = useCallback((k: PanelSectionKey) => {
    setEnabledSections((list) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]));
  }, []);

  const value: AppStateValue = {
    role,
    setRole: (r) => { setRole(r); setSelectedAlertId(null); },
    user: ROLE_USER[role],
    view, setView,
    theme,
    toggleTheme: () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    alertsStatusFilter, setAlertsStatusFilter,
    asOf, setAsOf,
    alerts,
    selectedAlertId,
    selectAlert: setSelectedAlertId,
    addAlert,
    advanceAlert, setAlertStatus, assignAlert, updateAlertCrm, addNote,
    crmUsers, setCrmUsers,
    crmOrgs, setCrmOrgs,
    selectedMeterId,
    selectMeter: setSelectedMeterId,
    jobs, startJob, advanceJob, approveSegments, mergeJob,
    uploads, addUpload,
    storage, setStorage,
    enabledSections, toggleSection,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppStateValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp must be used inside <AppStateProvider>");
  return v;
}
