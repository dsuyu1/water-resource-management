import { useEffect, useRef, useState } from "react";
import { Play, Pause } from "lucide-react";
import type { Viewport } from "./MapPanel";

/** Granularity the scrubber steps through. */
export type Range = "day" | "month" | "year";

interface Props {
  date: Date;
  onChangeDate: (d: Date) => void;
  range: Range;
  onChangeRange: (r: Range) => void;
  playing: boolean;
  onTogglePlay: () => void;
  viewport?: Viewport;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TODAY_YEAR = new Date().getFullYear();
// Telemetry only exists in the past — there is nothing to scrub forward into.
const YEAR_MIN = TODAY_YEAR - 3;
const YEAR_MAX = TODAY_YEAR;

function daysInMonth(year: number, month: number) {
  return new Date(year, month + 1, 0).getDate();
}

function getT(date: Date, range: Range): number {
  const y = date.getFullYear();
  const m = date.getMonth();
  const d = date.getDate();
  const ms = date.getTime() - new Date(y, m, d).getTime();
  const frac = ms / 86400000;

  if (range === "day") {
    const isCurrentMonth = y === TODAY_YEAR && m === new Date().getMonth();
    const maxDay = isCurrentMonth ? new Date().getDate() : daysInMonth(y, m);
    return (d - 1 + frac) / Math.max(1, maxDay - 1);
  }
  if (range === "month") {
    const maxMonth = y === TODAY_YEAR ? new Date().getMonth() : 11;
    const monthFrac = (d - 1 + frac) / daysInMonth(y, m);
    return (m + monthFrac) / Math.max(1, maxMonth);
  }
  const startY = new Date(y, 0, 1).getTime();
  const endY = new Date(y + 1, 0, 1).getTime();
  const yearFrac = (date.getTime() - startY) / (endY - startY);
  return Math.max(0, Math.min(1, (y + yearFrac - YEAR_MIN) / (YEAR_MAX - YEAR_MIN)));
}

// Build tick array: [{label, t}] for rendering
function getTicks(date: Date, range: Range, viewport: Viewport = "desktop"): { label: string; t: number }[] {
  if (range === "day") {
    const y = date.getFullYear(), m = date.getMonth();
    const isCurrentMonth = y === TODAY_YEAR && m === new Date().getMonth();
    const maxDay = isCurrentMonth ? new Date().getDate() : daysInMonth(y, m);
    const step = viewport === "mobile" ? 5 : viewport === "tablet" ? 2 : 1;
    const days: number[] = [];
    for (let d = 1; d <= maxDay; d += step) days.push(d);
    if (days[days.length - 1] !== maxDay) days.push(maxDay);
    return days.map((d) => ({
      label: String(d),
      t: (d - 1) / Math.max(1, maxDay - 1),
    }));
  }
  if (range === "month") {
    const maxMonth = date.getFullYear() === TODAY_YEAR ? new Date().getMonth() : 11;
    // Desktop: all available months. Compact: fewer labels, evenly spread.
    let show: number[];
    if (viewport === "desktop") {
      show = Array.from({ length: maxMonth + 1 }, (_, i) => i);
    } else {
      const count = viewport === "mobile" ? 4 : 6;
      const actualCount = Math.min(count, maxMonth + 1);
      if (actualCount === 1) {
        show = [0];
      } else {
        show = Array.from({ length: actualCount }, (_, k) => Math.round((k * maxMonth) / (actualCount - 1)));
      }
    }
    return show.map((i) => ({ label: MONTHS[i], t: i / Math.max(1, maxMonth) }));
  }
  // year — 11 ticks, thin on mobile
  const ticks: { label: string; t: number }[] = [];
  for (let y = YEAR_MIN; y <= YEAR_MAX; y++) {
    if (viewport === "mobile" && (y - YEAR_MIN) % 2 !== 0) continue;
    ticks.push({ label: String(y), t: (y - YEAR_MIN) / (YEAR_MAX - YEAR_MIN) });
  }
  return ticks;
}

// Map a drag position (0-1) to a new Date given the current date and range
function dateFromT(tt: number, date: Date, range: Range): Date {
  const clamped = Math.max(0, Math.min(1, tt));
  if (range === "day") {
    const isCurrentMonth = date.getFullYear() === TODAY_YEAR && date.getMonth() === new Date().getMonth();
    const maxDay = isCurrentMonth ? new Date().getDate() : daysInMonth(date.getFullYear(), date.getMonth());
    const dayExact = clamped * (maxDay - 1) + 1;
    const d = Math.floor(dayExact);
    const ms = (dayExact - d) * 86400000;
    return new Date(new Date(date.getFullYear(), date.getMonth(), d).getTime() + ms);
  }
  if (range === "month") {
    const maxMonth = date.getFullYear() === TODAY_YEAR ? new Date().getMonth() : 11;
    const monthExact = clamped * Math.max(1, maxMonth);
    const m = Math.floor(monthExact);
    const dExact = (monthExact - m) * daysInMonth(date.getFullYear(), m);
    const d = Math.floor(dExact);
    const ms = (dExact - d) * 86400000;
    return new Date(new Date(date.getFullYear(), m, d + 1).getTime() + ms);
  }
  // year
  const yearExact = clamped * (YEAR_MAX - YEAR_MIN) + YEAR_MIN;
  const y = Math.floor(yearExact);
  const startY = new Date(y, 0, 1).getTime();
  const endY = new Date(y + 1, 0, 1).getTime();
  const ms = (yearExact - y) * (endY - startY);
  return new Date(startY + ms);
}

export function TimeBar({ date, onChangeDate, range, onChangeRange, playing, onTogglePlay, viewport = "desktop" }: Props) {
  const [drag, setDrag] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const t = getT(date, range);
  const ticks = getTicks(date, range, viewport);

  function setFromX(clientX: number) {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const tt = (clientX - rect.left) / rect.width;
    const next = dateFromT(tt, date, range);
    // Never scrub past today — there is no telemetry for tomorrow.
    onChangeDate(next.getTime() > Date.now() ? new Date() : next);
  }

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => setFromX(e.clientX);
    const up = () => setDrag(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [drag, date, range]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.deltaY > 0) {
        if (range === "day") onChangeRange("month");
        else if (range === "month") onChangeRange("year");
      } else if (e.deltaY < 0) {
        if (range === "year") onChangeRange("month");
        else if (range === "month") onChangeRange("day");
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [range, onChangeRange]);

  const showExtras = viewport === "desktop";

  return (
    <div className="flex items-stretch gap-2" style={{ height: 44 }}>
      {/* Day / Month / Year toggle */}
      <div className="strata-chrome flex items-center gap-1 p-1">
        {(["day", "month", "year"] as Range[]).map((r) => (
          <button key={r} onClick={() => onChangeRange(r)} className="strata-chip" data-active={range === r}>
            {r}
          </button>
        ))}
      </div>

      {/* Scrubber */}
      <div className="strata-chrome flex-1 relative overflow-hidden">
        <div
          ref={trackRef}
          className="relative h-full cursor-pointer select-none px-2 py-1.5"
          onPointerDown={(e) => {
            (e.target as Element).setPointerCapture?.(e.pointerId);
            setDrag(true);
            setFromX(e.clientX);
          }}
        >
          {/* Tick marks absolutely positioned; endpoints align to the edges so they never clip */}
          <div className="absolute inset-x-2 bottom-1.5" style={{ height: 24, pointerEvents: "none" }}>
            {ticks.map((tick) => {
              const atStart = tick.t <= 0.001;
              const atEnd = tick.t >= 0.999;
              const transform = atStart ? "translateX(0)" : atEnd ? "translateX(-100%)" : "translateX(-50%)";
              const align = atStart ? "flex-start" : atEnd ? "flex-end" : "center";
              return (
                <div
                  key={tick.label}
                  className="absolute flex flex-col"
                  style={{ left: `${tick.t * 100}%`, transform, bottom: 0, alignItems: align }}
                >
                  <div className="rounded-sm" style={{ width: 1, height: 6, background: "var(--tick-color)", marginBottom: 2 }} />
                  <span className="strata-tick-text whitespace-nowrap" style={{ fontSize: 10 }}>{tick.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Vertical playhead */}
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 pointer-events-none"
          style={{
            left: `${t * 100}%`,
            height: 34,
            width: 1,
            background: "var(--playhead-color)",
            borderRadius: 1,
            boxShadow: "0 0 1px rgba(0,0,0,0.5)",
            transition: drag || playing ? "none" : "left 150ms ease-out",
          }}
        />
      </div>

      {/* Play + Today — desktop only; on compact screens the scrubber needs the space */}
      {showExtras && (
        <>
          <button
            aria-label={playing ? "Pause" : "Play"}
            onClick={onTogglePlay}
            className="strata-chrome flex items-center justify-center px-3"
            style={{ color: "var(--chip-color-strong)" }}
          >
            {playing ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
          </button>
          <button
            onClick={() => onChangeDate(new Date())}
            className="strata-chrome flex items-center justify-center px-3"
            style={{
              fontFamily: "Geist, sans-serif",
              fontWeight: 500,
              fontSize: 12,
              letterSpacing: "0.4px",
              color: "var(--chip-color-strong)",
            }}
          >
            Today
          </button>
        </>
      )}
    </div>
  );
}
