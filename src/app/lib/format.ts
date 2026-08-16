/** Shared display formatting, so units read the same everywhere. */

export const BRAND = "Waterline";
export const TENANT = "Austin Water";

export function gpd(value: number): string {
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(2)} MGD`;
  if (Math.abs(value) >= 1e3) return `${Math.round(value / 1e3).toLocaleString()}k gal/day`;
  return `${Math.round(value).toLocaleString()} gal/day`;
}

export function gallons(value: number): string {
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(2)}M gal`;
  if (Math.abs(value) >= 1e3) return `${Math.round(value / 1e3).toLocaleString()}k gal`;
  return `${Math.round(value).toLocaleString()} gal`;
}

export function gpm(value: number): string {
  return `${Math.round(value).toLocaleString()} GPM`;
}

export function pct(value: number, digits = 1): string {
  return `${value.toFixed(digits)}%`;
}

export function inches(value: number): string {
  return `${value.toFixed(2)} in`;
}

export function miles(value: number): string {
  return `${Math.round(value).toLocaleString()} mi`;
}

export function shortDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function longDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function dateTime(d: Date): string {
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "3 d ago", "in 6 h" — relative to now. */
export function relative(d: Date, now: Date = new Date()): string {
  const ms = d.getTime() - now.getTime();
  const abs = Math.abs(ms);
  const future = ms > 0;
  const hours = abs / 3600_000;
  let text: string;
  if (hours < 1) text = `${Math.max(1, Math.round(abs / 60_000))} min`;
  else if (hours < 48) text = `${Math.round(hours)} h`;
  else text = `${Math.round(hours / 24)} d`;
  return future ? `in ${text}` : `${text} ago`;
}

export function titleCase(s: string): string {
  return s.replace(/(^|[\s-])(\w)/g, (_, p, c) => p + c.toUpperCase());
}
