// Shared design-system pieces, lifted out of the original single-panel layout
// so every view in the app renders with the same type, spacing and keylines.

import { useEffect, useRef, useState } from "react";
import { bandColor, continuousColor, severityByKey, type SeverityKey } from "../../lib/severity";

export const HAIRLINE = "0.5px solid var(--hairline)";
export const SECTION_PB = 48;

export const FONT_DISPLAY = "Geist, sans-serif";
export const FONT_LABEL = "Geist, sans-serif";
export const FONT_MONO = "'Geist Mono', monospace";

// ─── Hooks ───────────────────────────────────────────────────────────────────

/** Tween a number toward its target so values glide rather than snap. */
export function useAnimatedNumber(target: number, duration = 650) {
  const [display, setDisplay] = useState(target);
  const displayRef = useRef(target);
  useEffect(() => {
    const from = displayRef.current;
    const to = target;
    if (Math.abs(from - to) < 0.005) { displayRef.current = to; setDisplay(to); return; }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const v = from + (to - from) * eased;
      displayRef.current = v;
      setDisplay(v);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return display;
}

/** Live width of an element, for responsive label thinning. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setW(entries[0].contentRect.width));
    ro.observe(el);
    setW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

// ─── Geometry ────────────────────────────────────────────────────────────────

/** Catmull-Rom → cubic bezier, so line charts read as curves not kinked polylines. */
export function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${cp1x.toFixed(2)},${cp1y.toFixed(2)} ${cp2x.toFixed(2)},${cp2y.toFixed(2)} ${p2.x.toFixed(2)},${p2.y.toFixed(2)}`;
  }
  return d;
}

// ─── Overlays ────────────────────────────────────────────────────────────────

export function HoverTip({ tip, children, width = 200 }: { tip: React.ReactNode; children: React.ReactNode; width?: number }) {
  const [show, setShow] = useState(false);
  return (
    <span className="relative inline-flex" onMouseEnter={() => setShow(true)} onMouseLeave={() => setShow(false)}>
      {children}
      {show && (
        <span
          role="tooltip"
          style={{
            position: "absolute", bottom: "calc(100% + 8px)", left: "50%", transform: "translateX(-50%)",
            zIndex: 60, width, padding: "8px 10px", borderRadius: 6,
            background: "var(--strata-panel)", border: HAIRLINE,
            boxShadow: "0 6px 20px rgba(0,0,0,0.14)",
            fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 11, lineHeight: "16px",
            letterSpacing: "0.2px", color: "var(--strata-ink)", textAlign: "left",
            pointerEvents: "none", whiteSpace: "normal",
          }}
        >
          {tip}
        </span>
      )}
    </span>
  );
}

/** Focusable descendants, in tab order. */
const FOCUSABLE = [
  "a[href]", "button:not([disabled])", "input:not([disabled])", "select:not([disabled])",
  "textarea:not([disabled])", '[tabindex]:not([tabindex="-1"])',
].join(",");

let modalSeq = 0;

export function Modal({
  title, subtitle, onClose, children, width = "min(860px, 94vw)",
}: {
  title: string; subtitle?: string; onClose: () => void; children: React.ReactNode; width?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useRef(`modal-title-${++modalSeq}`).current;

  // Escape closes; Tab is trapped inside the dialog. Without the trap, tabbing
  // walks out into the page behind the overlay, which for a keyboard user means
  // operating controls they cannot see.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // Send focus back where it came from, so closing a dialog does not dump
      // the caret at the top of the document.
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed", inset: 0, zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center",
        padding: 24, background: "rgba(0,0,0,0.35)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--strata-bg)", color: "var(--strata-ink)", borderRadius: 10,
          border: HAIRLINE, boxShadow: "0 20px 60px rgba(0,0,0,0.3)",
          width, maxHeight: "88vh", overflowY: "auto", padding: 28, outline: "none",
        }}
        className="strata-scroll"
      >
        <div className="flex items-start justify-between" style={{ marginBottom: 20, gap: 16 }}>
          <div>
            <div id={titleId} style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 22, lineHeight: "28px" }}>
              {title}
            </div>
            {subtitle && (
              <div style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 12, letterSpacing: "0.3px", color: "var(--chip-color)", marginTop: 4 }}>
                {subtitle}
              </div>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            style={{
              width: 30, height: 30, borderRadius: 6, border: HAIRLINE, background: "transparent",
              color: "var(--strata-ink)", display: "inline-flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer", fontSize: 16, lineHeight: 1, flexShrink: 0,
            }}
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ─── Section chrome ──────────────────────────────────────────────────────────

export function SectionTitle({ children, small }: { children: React.ReactNode; small?: boolean }) {
  return (
    <h3
      style={{
        fontFamily: FONT_DISPLAY,
        fontWeight: 200,
        fontSize: small ? 16 : 18,
        lineHeight: small ? "24px" : "27px",
        letterSpacing: small ? "0.32px" : 0,
        color: "var(--strata-ink)",
        margin: 0,
      }}
    >
      {children}
    </h3>
  );
}

export function Section({
  title, tip, right, children, last, padded = true,
}: {
  title: string; tip?: string; right?: React.ReactNode; children: React.ReactNode; last?: boolean; padded?: boolean;
}) {
  return (
    <section style={{ borderBottom: last ? undefined : HAIRLINE, paddingBottom: last ? 24 : SECTION_PB }}>
      <div className="px-6 pt-5 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-[9px]">
          <SectionTitle small>{title}</SectionTitle>
          {tip && <InfoButton tip={tip} />}
        </div>
        {right}
      </div>
      <div className={padded ? "px-6 pb-5" : ""} style={{ marginTop: 30 }}>{children}</div>
    </section>
  );
}

/** Title block at the top of a full-width view. */
export function PageHeader({
  title, subtitle, right,
}: {
  title: string; subtitle?: string; right?: React.ReactNode;
}) {
  return (
    <div
      className="flex items-start justify-between flex-wrap"
      style={{ gap: 16, padding: "26px 28px 22px", borderBottom: HAIRLINE, marginBottom: 26 }}
    >
      <div className="flex flex-col" style={{ gap: 6, minWidth: 0 }}>
        <h2 style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 24, lineHeight: "30px", margin: 0, color: "var(--strata-ink)" }}>
          {title}
        </h2>
        {subtitle && (
          <span style={{ fontFamily: FONT_LABEL, fontSize: 12, lineHeight: "18px", letterSpacing: "0.3px", color: "var(--chip-color)", maxWidth: 640 }}>
            {subtitle}
          </span>
        )}
      </div>
      {right}
    </div>
  );
}

export function InfoButton({ tip }: { tip: string }) {
  return (
    <HoverTip tip={tip}>
      <div
        className="inline-flex items-center justify-center"
        style={{
          width: 16, height: 16, borderRadius: 16, border: "0.55px solid var(--chip-color)",
          fontFamily: FONT_DISPLAY, fontWeight: 300, fontSize: 12, lineHeight: "12px",
          color: "var(--chip-color)", cursor: "help", flexShrink: 0,
        }}
      >
        i
      </div>
    </HoverTip>
  );
}

export function TextButton({ children, onClick, disabled }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 12, lineHeight: "18px", letterSpacing: "0.4px",
        color: disabled ? "var(--chip-color)" : "var(--chip-color-strong)",
        background: "transparent",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.5 : 1,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </button>
  );
}

export function SolidButton({
  children, onClick, disabled, tone = "default",
}: {
  children: React.ReactNode; onClick?: () => void; disabled?: boolean; tone?: "default" | "quiet";
}) {
  const quiet = tone === "quiet";
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 12, lineHeight: "15px", letterSpacing: "0.4px",
        color: quiet ? "var(--chip-color-strong)" : "var(--chip-active-color)",
        background: quiet ? "var(--chrome-bg)" : "var(--chip-active-bg)",
        borderRadius: 3, padding: "8px 12px",
        boxShadow: quiet ? "none" : "0 1px 0.75px rgba(0,0,0,0.25)",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.4 : 1,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </button>
  );
}

export function SegmentedToggle({
  options, value, onChange,
}: {
  options: { key: string; label: string }[]; value: string; onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-[4px] p-[4px] shrink-0" style={{ background: "var(--chrome-bg)", borderRadius: 4 }}>
      {options.map((o) => (
        <button
          key={o.key}
          onClick={() => onChange(o.key)}
          style={{
            fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 12, lineHeight: "15px", letterSpacing: "0.4px",
            color: value === o.key ? "var(--chip-active-color)" : "var(--chip-color)",
            background: value === o.key ? "var(--chip-active-bg)" : "transparent",
            boxShadow: value === o.key ? "0px 1px 0.75px rgba(0,0,0,0.25)" : "none",
            borderRadius: 2, padding: "4px 8px", whiteSpace: "nowrap",
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ─── Badges & labels ─────────────────────────────────────────────────────────

const DOT_SIZES: Record<SeverityKey, number> = {
  info: 4.5, low: 5.5, moderate: 6.5, high: 8, critical: 10,
};

export function SeverityBadge({ severity, label }: { severity: SeverityKey; label?: string }) {
  const sev = severityByKey(severity);
  return (
    <div className="inline-flex items-center justify-center" style={{ background: "var(--badge-bg)", borderRadius: 3, padding: 6, gap: 5 }}>
      <div style={{ width: DOT_SIZES[severity], height: DOT_SIZES[severity], borderRadius: "50%", background: sev.color, flexShrink: 0 }} />
      <span style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 12, lineHeight: "12px", letterSpacing: "0.4px", color: "var(--strata-ink)", whiteSpace: "nowrap" }}>
        {label ?? sev.label}
      </span>
    </div>
  );
}

export function Label({ children, style, id }: { children: React.ReactNode; style?: React.CSSProperties; id?: string }) {
  return (
    <span id={id} style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 12, lineHeight: "18px", letterSpacing: "0.4px", color: "var(--chip-color)", ...style }}>
      {children}
    </span>
  );
}

export function Mono({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <span style={{ fontFamily: FONT_MONO, fontSize: 12, color: "var(--strata-ink)", ...style }}>{children}</span>;
}

export function Tag({ children, tone }: { children: React.ReactNode; tone?: string }) {
  return (
    <span
      style={{
        fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 10, lineHeight: "15px", letterSpacing: "0.3px",
        padding: "2px 6px", borderRadius: 2, whiteSpace: "nowrap",
        background: tone ? `${tone}22` : "var(--chrome-bg)",
        color: tone ?? "var(--chip-color-strong)",
        border: tone ? `0.5px solid ${tone}66` : "0.5px solid transparent",
      }}
    >
      {children}
    </span>
  );
}

// ─── Numbers ─────────────────────────────────────────────────────────────────

export function BigNumber({
  value, unit, colored, digits = 1, animate = true,
}: {
  value: number; unit?: string; colored?: boolean; digits?: number;
  /** Off when the caller is already tweening the value and sharing it. */
  animate?: boolean;
}) {
  const tweened = useAnimatedNumber(value);
  const shown = animate ? tweened : value;
  return (
    <div className="flex items-baseline gap-[10px] flex-wrap">
      <div
        style={{
          fontFamily: FONT_DISPLAY, fontWeight: 100,
          fontSize: "clamp(38px, 26cqw, 118px)", lineHeight: "clamp(38px, 26cqw, 118px)",
          color: colored ? bandColor(shown) : "var(--strata-ink)", transition: "color 300ms ease",
        }}
      >
        {shown.toFixed(digits)}
      </div>
      {unit && (
        <span style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 13, letterSpacing: "1.2px", textTransform: "uppercase", color: "var(--chip-color)" }}>
          {unit}
        </span>
      )}
    </div>
  );
}

export interface StatTileProps {
  label: string;
  value: string;
  sub?: string;
  /** Optional 0–10 risk score, which tints the value. */
  score?: number;
  tip?: string;
}

export function StatTile({ label, value, sub, score, tip }: StatTileProps) {
  return (
    <div className="flex flex-col" style={{ gap: 6, minWidth: 0 }}>
      <div className="flex items-center gap-[6px]">
        <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>{label}</Label>
        {tip && <InfoButton tip={tip} />}
      </div>
      <div
        style={{
          fontFamily: FONT_DISPLAY, fontWeight: 300, fontSize: 26, lineHeight: "30px",
          color: score !== undefined ? bandColor(score) : "var(--strata-ink)",
          whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
        }}
      >
        {value}
      </div>
      {sub && <Label style={{ fontSize: 11, lineHeight: "15px" }}>{sub}</Label>}
    </div>
  );
}

export function StatRow({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="grid"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 24, rowGap: 28 }}
    >
      {children}
    </div>
  );
}

// ─── Dial ────────────────────────────────────────────────────────────────────

/** Tick-ring gauge with a straight needle — the original dashboard's dial face. */
export function CompassGauge({ value, max = 10, size = 88 }: { value: number; max?: number; size?: number }) {
  const VB = 88;
  const c = VB / 2;
  const rTickOuter = 41, rTickInner = 36.5;
  const pct = Math.max(0, Math.min(1, value / max));
  const needleAngle = -225 + pct * 270;
  const rad = (needleAngle * Math.PI) / 180;
  const tipX = c + 34 * Math.cos(rad);
  const tipY = c + 34 * Math.sin(rad);

  // 45 ticks over the 270° sweep, the way the imported dial face was drawn.
  const ticks = Array.from({ length: 46 }, (_, i) => {
    const a = ((-225 + (i / 45) * 270) * Math.PI) / 180;
    const major = i % 5 === 0;
    const r0 = major ? rTickInner - 3 : rTickInner;
    return {
      x1: c + r0 * Math.cos(a), y1: c + r0 * Math.sin(a),
      x2: c + rTickOuter * Math.cos(a), y2: c + rTickOuter * Math.sin(a),
      major,
    };
  });

  return (
    <svg width={size} height={size} viewBox={`0 0 ${VB} ${VB}`} fill="none">
      {ticks.map((t, i) => (
        <line
          key={i}
          x1={t.x1.toFixed(2)} y1={t.y1.toFixed(2)} x2={t.x2.toFixed(2)} y2={t.y2.toFixed(2)}
          stroke="var(--strata-ink)" strokeOpacity={t.major ? 0.62 : 0.34}
          strokeWidth={0.62} strokeLinecap="round"
        />
      ))}
      <line
        x1={c} y1={c} x2={tipX.toFixed(2)} y2={tipY.toFixed(2)}
        stroke="var(--strata-ink)" strokeLinecap="square" strokeWidth={1.26}
        style={{ transition: "all 420ms cubic-bezier(.22,.7,.28,1)" }}
      />
      <circle cx={c} cy={c} r={1.6} fill="var(--strata-ink)" />
    </svg>
  );
}

// ─── Sparkline ───────────────────────────────────────────────────────────────

export function Sparkline({
  values, height = 28, color, fill = true,
}: {
  values: number[]; height?: number; color?: string; fill?: boolean;
}) {
  if (values.length < 2) return <div style={{ height }} />;
  const W = 100;
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => ({
    x: (i / (values.length - 1)) * W,
    y: height - 2 - ((v - lo) / span) * (height - 4),
  }));
  const line = smoothPath(pts);
  const stroke = color ?? "var(--strata-ink)";
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ display: "block" }}>
      {fill && <path d={`${line} L${W},${height} L0,${height} Z`} fill={stroke} fillOpacity={0.08} />}
      <path d={line} fill="none" stroke={stroke} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ─── Pie / donut ─────────────────────────────────────────────────────────────

export interface Slice {
  label: string;
  value: number;
  color?: string;
}

/**
 * Donut chart. Segment geometry matches the month-ring in the original
 * dashboard — same gap, same hover treatment, same centre readout.
 */
export function PieChart({
  slices, size = 220, innerRatio = 0.58, centreLabel, onSelect, fluid,
}: {
  slices: Slice[]; size?: number; innerRatio?: number; centreLabel?: string;
  onSelect?: (label: string) => void; fluid?: boolean;
}) {
  const [hoverI, setHoverI] = useState<number | null>(null);
  const total = slices.reduce((s, x) => s + x.value, 0);
  const cx = size / 2, cy = size / 2;
  const rOuter = size * 0.42;
  const rInner = rOuter * innerRatio;
  const gap = total > 0 ? 1.4 : 0;

  let cursor = -90;
  const arcs = slices.map((s, i) => {
    const sweep = total > 0 ? (s.value / total) * 360 : 0;
    const a0 = cursor + gap / 2;
    const a1 = cursor + sweep - gap / 2;
    cursor += sweep;
    return { slice: s, i, a0, a1, sweep };
  });

  function arcPath(a0: number, a1: number) {
    if (a1 <= a0) return "";
    const r0 = (a0 * Math.PI) / 180, r1 = (a1 * Math.PI) / 180;
    const large = a1 - a0 > 180 ? 1 : 0;
    const x0o = cx + rOuter * Math.cos(r0), y0o = cy + rOuter * Math.sin(r0);
    const x1o = cx + rOuter * Math.cos(r1), y1o = cy + rOuter * Math.sin(r1);
    const x1i = cx + rInner * Math.cos(r1), y1i = cy + rInner * Math.sin(r1);
    const x0i = cx + rInner * Math.cos(r0), y0i = cy + rInner * Math.sin(r0);
    return `M${x0o.toFixed(2)},${y0o.toFixed(2)} A${rOuter},${rOuter} 0 ${large} 1 ${x1o.toFixed(2)},${y1o.toFixed(2)} L${x1i.toFixed(2)},${y1i.toFixed(2)} A${rInner},${rInner} 0 ${large} 0 ${x0i.toFixed(2)},${y0i.toFixed(2)} Z`;
  }

  const active = hoverI !== null ? arcs[hoverI] : null;

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={fluid ? "100%" : size}
      height={fluid ? undefined : size}
      style={fluid ? { display: "block", width: "100%", maxWidth: 300, height: "auto", aspectRatio: "1 / 1" } : undefined}
    >
      {arcs.map(({ slice, i, a0, a1 }) => (
        <path
          key={slice.label}
          d={arcPath(a0, a1)}
          fill={slice.color ?? continuousColor((i / Math.max(1, slices.length - 1)) * 10)}
          opacity={hoverI === null || hoverI === i ? 1 : 0.4}
          stroke={hoverI === i ? "var(--strata-ink)" : "none"}
          strokeWidth={hoverI === i ? 1 : 0}
          style={{ cursor: onSelect ? "pointer" : "default", transition: "opacity 150ms ease" }}
          onMouseEnter={() => setHoverI(i)}
          onMouseLeave={() => setHoverI(null)}
          onClick={() => onSelect?.(slice.label)}
        />
      ))}
      <text
        x={cx} y={cy - 7} textAnchor="middle" dominantBaseline="middle"
        style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: size * 0.14, fill: "var(--strata-ink)" }}
      >
        {active ? active.slice.value : total}
      </text>
      <text
        x={cx} y={cy + size * 0.075} textAnchor="middle" dominantBaseline="middle"
        style={{ fontFamily: FONT_LABEL, fontWeight: 400, fontSize: size * 0.055, letterSpacing: "0.4px", fill: "var(--chip-color)" }}
      >
        {active ? active.slice.label : centreLabel ?? "total"}
      </text>
    </svg>
  );
}

export function PieLegend({ slices, onSelect }: { slices: Slice[]; onSelect?: (label: string) => void }) {
  const total = slices.reduce((s, x) => s + x.value, 0) || 1;
  return (
    <div className="flex flex-col" style={{ gap: 7, minWidth: 150 }}>
      {slices.map((s, i) => (
        <button
          key={s.label}
          onClick={() => onSelect?.(s.label)}
          className="flex items-center justify-between"
          style={{
            gap: 12, background: "transparent", cursor: onSelect ? "pointer" : "default",
            fontFamily: FONT_LABEL, fontSize: 12, color: "var(--chip-color)", textAlign: "left",
          }}
        >
          <span className="flex items-center" style={{ gap: 8, minWidth: 0 }}>
            <span
              style={{
                width: 8, height: 8, borderRadius: 2, flexShrink: 0,
                background: s.color ?? continuousColor((i / Math.max(1, slices.length - 1)) * 10),
              }}
            />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.label}</span>
          </span>
          <span style={{ fontFamily: FONT_MONO, color: "var(--strata-ink)", flexShrink: 0 }}>
            {s.value} · {Math.round((s.value / total) * 100)}%
          </span>
        </button>
      ))}
    </div>
  );
}

// ─── Bars ────────────────────────────────────────────────────────────────────

/** Horizontal weight bar — used for detector feature contributions. */
export function WeightBar({ weight, color }: { weight: number; color?: string }) {
  return (
    <div style={{ height: 3, background: "var(--chrome-bg)", borderRadius: 2, overflow: "hidden", width: "100%" }}>
      <div
        style={{
          height: "100%", width: `${Math.max(2, Math.min(100, weight * 100))}%`,
          background: color ?? "var(--strata-ink)", opacity: color ? 1 : 0.55,
          transition: "width 420ms cubic-bezier(.22,.7,.28,1)",
        }}
      />
    </div>
  );
}

// ─── Table ───────────────────────────────────────────────────────────────────

export interface Column<T> {
  key: string;
  header: string;
  /** Any CSS width; a bare number is treated as pixels, as elsewhere in React. */
  width?: string | number;
  align?: "left" | "right";
  render: (row: T) => React.ReactNode;
  sort?: (row: T) => number | string;
}

export function DataTable<T>({
  columns, rows, onRowClick, selectedKey, rowKey, empty = "Nothing to show", caption,
}: {
  columns: Column<T>[];
  rows: T[];
  onRowClick?: (row: T) => void;
  selectedKey?: string;
  rowKey: (row: T) => string;
  empty?: string;
  /** Announced to screen readers to say what the table lists. */
  caption?: string;
}) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [asc, setAsc] = useState(false);

  const sorted = (() => {
    const col = columns.find((c) => c.key === sortKey);
    if (!col?.sort) return rows;
    return [...rows].sort((a, b) => {
      const av = col.sort!(a), bv = col.sort!(b);
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return asc ? cmp : -cmp;
    });
  })();

  const toggleSort = (key: string) => {
    if (sortKey === key) setAsc((v) => !v);
    else { setSortKey(key); setAsc(false); }
  };

  return (
    <div style={{ width: "100%", overflowX: "auto" }} className="strata-scroll">
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 520 }}>
        {caption && <caption className="strata-visually-hidden">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sortKey === c.key;
              return (
                <th
                  key={c.key}
                  scope="col"
                  // aria-sort is how a screen reader announces the current sort;
                  // the arrow glyph alone tells it nothing.
                  aria-sort={c.sort ? (active ? (asc ? "ascending" : "descending") : "none") : undefined}
                  style={{
                    textAlign: c.align ?? "left", width: c.width, padding: "0 10px 8px 0",
                    borderBottom: HAIRLINE, whiteSpace: "nowrap",
                    fontFamily: FONT_LABEL, fontWeight: 400, fontSize: 11, letterSpacing: "0.6px",
                    textTransform: "uppercase", color: "var(--chip-color)", userSelect: "none",
                  }}
                >
                  {c.sort ? (
                    // A real button, so it is reachable by keyboard and announced
                    // as something that can be pressed.
                    <button
                      type="button"
                      onClick={() => toggleSort(c.key)}
                      style={{
                        font: "inherit", letterSpacing: "inherit", textTransform: "inherit",
                        color: "inherit", background: "none", border: "none", padding: 0,
                        cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4,
                        textAlign: "inherit",
                      }}
                    >
                      {c.header}
                      <span aria-hidden="true" style={{ opacity: active ? 1 : 0.35 }}>
                        {active ? (asc ? "↑" : "↓") : "↕"}
                      </span>
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && (
            <tr>
              <td colSpan={columns.length} style={{ padding: "22px 0", textAlign: "center" }}>
                <Label>{empty}</Label>
              </td>
            </tr>
          )}
          {sorted.map((row) => {
            const key = rowKey(row);
            const selected = selectedKey === key;
            const interactive = Boolean(onRowClick);
            return (
              <tr
                key={key}
                onClick={() => onRowClick?.(row)}
                // A clickable row that only responds to a mouse is unusable for
                // a keyboard operator — which, in this app, means they cannot
                // open a ticket at all.
                tabIndex={interactive ? 0 : undefined}
                aria-selected={interactive ? selected : undefined}
                onKeyDown={
                  interactive
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onRowClick!(row);
                        }
                      }
                    : undefined
                }
                className={interactive ? "strata-row" : undefined}
                style={{
                  cursor: interactive ? "pointer" : "default",
                  background: selected ? "var(--chrome-bg)" : "transparent",
                  transition: "background 140ms",
                }}
                onMouseEnter={(e) => { if (!selected) e.currentTarget.style.background = "var(--badge-bg)"; }}
                onMouseLeave={(e) => { if (!selected) e.currentTarget.style.background = "transparent"; }}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    style={{
                      textAlign: c.align ?? "left", padding: "11px 10px 11px 0",
                      borderBottom: HAIRLINE, fontFamily: FONT_DISPLAY, fontSize: 13,
                      color: "var(--strata-ink)", verticalAlign: "middle",
                    }}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─── Empty / notice ──────────────────────────────────────────────────────────

export function Notice({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "warn" | "error" }) {
  const color = tone === "error" ? "#D6342A" : tone === "warn" ? "#F0A02E" : "var(--chip-color-strong)";
  return (
    <div
      className="flex items-start"
      style={{
        gap: 8, padding: "10px 12px", borderRadius: 4,
        background: "var(--badge-bg)", border: `0.5px solid ${tone === "neutral" ? "var(--hairline)" : `${color}55`}`,
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: "50%", background: color, marginTop: 5, flexShrink: 0 }} />
      <span style={{ fontFamily: FONT_LABEL, fontSize: 12, lineHeight: "18px", letterSpacing: "0.2px", color: "var(--strata-ink)" }}>
        {children}
      </span>
    </div>
  );
}
