// ─────────────────────────────────────────────────────────────────────────────
// Routing.
//
// Every view has an address, so a dispatcher can send a crew a link to a ticket
// and it opens on the ticket. Hash routing rather than the History API: this
// ships as a static bundle and hash links need no rewrite rule on the host, so
// a shared URL survives whatever it is served from.
//
// Entities are addressed by the identifier people say out loud — the alert's
// ref (AN-1041) and the meter's tag (DMA-CEN-01), not the internal row id.
// A link is only useful if someone can read it back over a radio.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useSyncExternalStore } from "react";

export type ViewKey =
  | "overview" | "alerts" | "meters" | "ingest"
  | "compliance" | "directory" | "settings" | "profile" | "audit";

export const VIEW_KEYS: ViewKey[] = [
  "overview", "alerts", "meters", "ingest",
  "compliance", "directory", "settings", "profile", "audit",
];

const DEFAULT_VIEW: ViewKey = "overview";

export interface Route {
  view: ViewKey;
  /** Ref or tag of the selected entity, when the view addresses one. */
  id: string | null;
  /** Date the dashboard is looking at, as yyyy-mm-dd, or null for "today". */
  asOf: string | null;
  /** Alerts status filter, carried so a shared queue link reproduces the queue. */
  status: string | null;
}

export const EMPTY_ROUTE: Route = { view: DEFAULT_VIEW, id: null, asOf: null, status: null };

function isView(v: string): v is ViewKey {
  return (VIEW_KEYS as string[]).includes(v);
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const segments = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(queryPart ?? "");

  const view = segments[0] && isView(segments[0]) ? segments[0] : DEFAULT_VIEW;
  return {
    view,
    id: segments[1] ?? null,
    asOf: query.get("as"),
    status: query.get("status"),
  };
}

export function buildHash(route: Route): string {
  const path = [route.view, route.id].filter(Boolean).map((s) => encodeURIComponent(s!)).join("/");
  const query = new URLSearchParams();
  if (route.asOf) query.set("as", route.asOf);
  if (route.status) query.set("status", route.status);
  const qs = query.toString();
  return `#/${path}${qs ? `?${qs}` : ""}`;
}

// ─── Store ───────────────────────────────────────────────────────────────────

const listeners = new Set<() => void>();

function currentHash(): string {
  return typeof window === "undefined" ? "" : window.location.hash;
}

let snapshotHash = currentHash();
let snapshot: Route = parseHash(snapshotHash);

/** Reparse only when the hash actually changed, so the snapshot stays stable. */
function getSnapshot(): Route {
  const h = currentHash();
  if (h !== snapshotHash) {
    snapshotHash = h;
    snapshot = parseHash(h);
  }
  return snapshot;
}

function emit() {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== "undefined") {
    window.addEventListener("hashchange", emit);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("hashchange", emit);
    }
  };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_ROUTE);
}

export interface NavigateOptions {
  /** Replace rather than push — for filter changes that shouldn't fill history. */
  replace?: boolean;
}

export function navigate(next: Partial<Route>, options: NavigateOptions = {}) {
  if (typeof window === "undefined") return;
  const merged: Route = { ...getSnapshot(), ...next };
  const hash = buildHash(merged);
  if (hash === currentHash()) return;

  if (options.replace) {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${hash}`);
    // replaceState does not fire hashchange, so the store has to be nudged.
    emit();
  } else {
    window.location.hash = hash;
  }
}

export function useNavigate() {
  return useCallback(navigate, []);
}

/** Everything a link needs, for anchors that should behave like real links. */
export function href(route: Partial<Route>): string {
  return buildHash({ ...EMPTY_ROUTE, ...route });
}

// ─── Date helpers ────────────────────────────────────────────────────────────

/** yyyy-mm-dd in local time — toISOString would shift the day across zones. */
export function toDateParam(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromDateParam(s: string | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
