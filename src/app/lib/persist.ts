// ─────────────────────────────────────────────────────────────────────────────
// Local persistence.
//
// A shift's triage work should survive a refresh. Everything operational —
// the alert queue, digitization jobs, uploads, the audit trail, tenant policy —
// is written to localStorage under a versioned key and revived on load.
//
// This is a stopgap, not an architecture: localStorage is per-browser, so two
// dispatchers still cannot see each other's work. It removes the worst failure
// (closing a tab discards an afternoon) without pretending to be a server. The
// serialised shape is deliberately the same shape an API would return, so the
// swap is a transport change rather than a rewrite.
// ─────────────────────────────────────────────────────────────────────────────

/** Bump to discard everything written by an older, incompatible build. */
export const STATE_VERSION = 3;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** JSON.parse reviver that turns ISO timestamps back into Dates. */
function reviveDates(_key: string, value: unknown): unknown {
  if (typeof value === "string" && ISO_DATE.test(value)) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return value;
}

interface Envelope<T> {
  version: number;
  savedAt: string;
  payload: T;
}

export interface LoadResult<T> {
  value: T | null;
  /** Why nothing came back, for the caller to log or surface. */
  reason: "ok" | "empty" | "stale" | "corrupt" | "unavailable";
}

export function loadState<T>(key: string): LoadResult<T> {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return { value: null, reason: "unavailable" };
  }
  if (!raw) return { value: null, reason: "empty" };

  try {
    const parsed = JSON.parse(raw, reviveDates) as Envelope<T>;
    if (!parsed || typeof parsed !== "object") return { value: null, reason: "corrupt" };
    if (parsed.version !== STATE_VERSION) return { value: null, reason: "stale" };
    return { value: parsed.payload, reason: "ok" };
  } catch {
    return { value: null, reason: "corrupt" };
  }
}

export type SaveResult = "ok" | "quota" | "unavailable";

export function saveState<T>(key: string, payload: T): SaveResult {
  const envelope: Envelope<T> = {
    version: STATE_VERSION,
    savedAt: new Date().toISOString(),
    payload,
  };
  try {
    localStorage.setItem(key, JSON.stringify(envelope));
    return "ok";
  } catch (err) {
    // A full quota is the realistic failure — a long-running session with a big
    // audit log. Drop the write rather than taking the app down with it.
    const name = err instanceof Error ? err.name : "";
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED"
      ? "quota"
      : "unavailable";
  }
}

export function clearState(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* storage disabled — nothing to clear */
  }
}

/** Approximate footprint of a stored key, in KB — shown in Settings. */
export function storedSizeKb(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    return raw ? Math.round((raw.length / 1024) * 10) / 10 : 0;
  } catch {
    return 0;
  }
}
