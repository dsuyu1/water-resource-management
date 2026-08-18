// Operator assistant.
//
// Two kinds of answer, both real:
//
//   MANUAL      BM25 retrieval over the indexed procedure corpus. Passages come
//               back verbatim with their citation — no paraphrasing. An
//               operator mid-shutdown needs the manual's words, and invented
//               procedure text in front of people who know the real procedure
//               is worse than no answer at all.
//   LIVE        Questions about current system state are computed from the same
//               data the dashboard draws.
//
// No language model is connected. The panel says so.

import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, X } from "lucide-react";
import {
  SUGGESTED_QUERIES, corpusStats, leadSentence, retrieve, type Hit,
} from "../../lib/knowledge";
import { METERS, METERS_BY_ID } from "../../lib/network";
import { PRESSURE_ZONES } from "../../lib/austin";
import { riskByMeter, runDetectors } from "../../lib/anomaly";
import { meterDay, rainfallFor, systemDay } from "../../lib/flow";
import { isOpen, summarise } from "../../lib/alerts";
import { filterAlerts, filterMeters, roleDef } from "../../lib/rbac";
import { gpd, gpm, pct } from "../../lib/format";
import { useApp } from "../../state/AppState";
import { bandColor } from "../../lib/severity";
import { FONT_DISPLAY, FONT_LABEL, FONT_MONO, HAIRLINE, Label, Notice, Tag } from "./Primitives";

interface LiveAnswer {
  kind: "live";
  headline: string;
  rows: { label: string; value: string; tone?: string }[];
  note?: string;
}

interface DocAnswer {
  kind: "doc";
  hits: Hit[];
  query: string;
}

interface EmptyAnswer {
  kind: "none";
  query: string;
}

type Answer = LiveAnswer | DocAnswer | EmptyAnswer;

interface Turn {
  question: string;
  answer: Answer | null; // null while retrieving
}

export function Assistant() {
  const [open, setOpen] = useState(false);
  const app = useApp();
  const stats = useMemo(corpusStats, []);

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          aria-label="Open operator assistant"
          className="strata-chrome flex items-center justify-center"
          style={{
            position: "fixed", right: 20, bottom: 20, zIndex: 70,
            width: 48, height: 48, borderRadius: "50%",
            color: "var(--chip-color-strong)", cursor: "pointer", border: HAIRLINE,
            boxShadow: "0 8px 28px rgba(0,0,0,0.24)"
          }}
        >
          <MessageSquare size={20} />
        </button>
      )}
      {open && <Panel onClose={() => setOpen(false)} stats={stats} app={app} />}
    </>
  );
}

function Panel({
  onClose, stats, app,
}: {
  onClose: () => void;
  stats: ReturnType<typeof corpusStats>;
  app: ReturnType<typeof useApp>;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [turns]);

  function ask(question: string) {
    const q = question.trim();
    if (!q) return;
    setInput("");
    setTurns((t) => [...t, { question: q, answer: null }]);
    // The index really is being searched; the pause is so the transition reads
    // rather than snapping, not to simulate a model thinking.
    window.setTimeout(() => {
      const answer = answerFor(q, app);
      setTurns((t) => t.map((turn, i) => (i === t.length - 1 ? { ...turn, answer } : turn)));
    }, 380);
  }

  const residency = app.storage.mode === "on-prem"
    ? "Running inside your perimeter — no query text leaves the network."
    : app.storage.mode === "none"
      ? "Queries are processed in memory and not retained."
      : `Index hosted in ${app.storage.region}.`;

  return (
    <div
      style={{
        position: "fixed", top: 0, right: 0, bottom: 0, zIndex: 90,
        width: "min(460px, 100vw)", display: "flex", flexDirection: "column",
        background: "var(--strata-panel)", borderLeft: HAIRLINE,
        boxShadow: "-12px 0 40px rgba(0,0,0,0.22)",
      }}
    >
      {/* Header */}
      <div style={{ padding: "16px 18px", borderBottom: HAIRLINE, flexShrink: 0 }}>
        <div className="flex items-start justify-between" style={{ gap: 12 }}>
          <div className="flex flex-col" style={{ gap: 4 }}>
            <span style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 17, color: "var(--strata-ink)" }}>
              Operator Assistant
            </span>
            <Label style={{ fontSize: 11 }}>
              {stats.passages} passages · {stats.documents} manuals · {stats.pages.toLocaleString()} pages
            </Label>
          </div>
          <button
            onClick={onClose}
            aria-label="Close assistant"
            style={{
              width: 28, height: 28, borderRadius: 6, border: HAIRLINE, background: "transparent",
              color: "var(--strata-ink)", display: "inline-flex", alignItems: "center",
              justifyContent: "center", flexShrink: 0,
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Conversation */}
      <div ref={scrollRef} className="strata-scroll" style={{ flex: 1, overflowY: "auto", padding: "18px" }}>
        {turns.length === 0 && <EmptyState onPick={ask} residency={residency} stats={stats} />}
        <div className="flex flex-col" style={{ gap: 24 }}>
          {turns.map((t, i) => (
            <div key={i} className="flex flex-col" style={{ gap: 12 }}>
              <div
                style={{
                  alignSelf: "flex-end", maxWidth: "88%", padding: "9px 12px", borderRadius: 8,
                  background: "var(--chrome-bg)", fontFamily: FONT_LABEL, fontSize: 13,
                  lineHeight: "19px", color: "var(--strata-ink)",
                }}
              >
                {t.question}
              </div>
              {t.answer === null
                ? <Label style={{ fontSize: 11 }}>Searching {stats.passages} indexed passages…</Label>
                : <AnswerBlock answer={t.answer} />}
            </div>
          ))}
        </div>
      </div>

      {/* Composer */}
      <div style={{ padding: "14px 18px", borderTop: HAIRLINE, flexShrink: 0 }}>
        <form onSubmit={(e) => { e.preventDefault(); ask(input); }} className="flex items-center" style={{ gap: 8 }}>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about a procedure, or the live system…"
            style={{
              flex: 1, minWidth: 0, padding: "10px 12px", borderRadius: 6,
              background: "var(--chrome-bg)", border: HAIRLINE, color: "var(--strata-ink)",
              fontFamily: FONT_LABEL, fontSize: 13, outline: "none",
            }}
          />
          <button
            type="submit"
            disabled={!input.trim()}
            style={{
              padding: "10px 14px", borderRadius: 6, border: "none",
              background: input.trim() ? "var(--chip-active-bg)" : "var(--chrome-bg)",
              color: input.trim() ? "var(--chip-active-color)" : "var(--chip-color)",
              fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 12, letterSpacing: "0.4px",
            }}
          >
            Ask
          </button>
        </form>
        <div style={{ marginTop: 10 }}>
          <Label style={{ fontSize: 10, lineHeight: "14px" }}>
            Retrieval is live. No language model is connected — passages are returned verbatim
            from the source with citations, never paraphrased.
          </Label>
        </div>
      </div>
    </div>
  );
}

function EmptyState({
  onPick, residency, stats,
}: {
  onPick: (q: string) => void;
  residency: string;
  stats: ReturnType<typeof corpusStats>;
}) {
  return (
    <div className="flex flex-col" style={{ gap: 18, marginBottom: 24 }}>
      <Notice>{residency}</Notice>
      <div>
        <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>
          Indexed sources
        </Label>
        <div style={{ marginTop: 8 }}>
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>
            {stats.documents} operations and safety manuals, {stats.scanned} of them scanned from
            paper. Ask a procedure question, or ask about the system as it stands right now.
          </Label>
        </div>
      </div>
      <div className="flex flex-col" style={{ gap: 6 }}>
        {SUGGESTED_QUERIES.map((q) => (
          <button
            key={q}
            onClick={() => onPick(q)}
            style={{
              textAlign: "left", padding: "9px 11px", borderRadius: 6, border: HAIRLINE,
              background: "transparent", fontFamily: FONT_LABEL, fontSize: 12,
              lineHeight: "17px", color: "var(--chip-color-strong)",
            }}
          >
            {q}
          </button>
        ))}
      </div>
    </div>
  );
}

function AnswerBlock({ answer }: { answer: Answer }) {
  if (answer.kind === "none") {
    return (
      <div className="flex flex-col" style={{ gap: 10 }}>
        <Notice tone="warn">
          Nothing in the indexed manuals matches that closely enough to quote. Rephrasing with the
          equipment or procedure name usually finds it.
        </Notice>
      </div>
    );
  }

  if (answer.kind === "live") {
    return (
      <div className="flex flex-col" style={{ gap: 10 }}>
        <div className="flex items-center" style={{ gap: 8 }}>
          <Tag tone="#5BA834">Live system data</Tag>
        </div>
        <div style={{ fontFamily: FONT_LABEL, fontSize: 13, lineHeight: "19px", color: "var(--strata-ink)" }}>
          {answer.headline}
        </div>
        <div className="flex flex-col" style={{ gap: 7, padding: "12px 13px", borderRadius: 8, border: HAIRLINE }}>
          {answer.rows.map((r, i) => (
            // Labels repeat in some answers ("Did you mean" ×4), so index it.
            <div key={`${r.label}-${i}`} className="flex items-baseline justify-between" style={{ gap: 12 }}>
              <Label style={{ fontSize: 11 }}>{r.label}</Label>
              <span style={{ fontFamily: FONT_MONO, fontSize: 12, color: r.tone ?? "var(--strata-ink)", textAlign: "right" }}>
                {r.value}
              </span>
            </div>
          ))}
        </div>
        {answer.note && <Label style={{ fontSize: 11, lineHeight: "16px" }}>{answer.note}</Label>}
      </div>
    );
  }

  return (
    <div className="flex flex-col" style={{ gap: 14 }}>
      <div className="flex items-center" style={{ gap: 8, flexWrap: "wrap" }}>
        <Tag>Retrieved · {answer.hits.length} {answer.hits.length === 1 ? "passage" : "passages"}</Tag>
      </div>
      {answer.hits.map((h, i) => (
        <div key={h.passage.id} className="flex flex-col" style={{ gap: 8 }}>
          <div
            style={{
              padding: "12px 14px", borderRadius: 8,
              border: HAIRLINE,
              borderLeft: `2px solid ${i === 0 ? "var(--strata-ink)" : "var(--hairline)"}`,
              background: i === 0 ? "var(--badge-bg)" : "transparent",
            }}
          >
            {i === 0 && (
              <div
                style={{
                  fontFamily: FONT_LABEL, fontSize: 13, lineHeight: "20px",
                  color: "var(--strata-ink)", marginBottom: 10, fontWeight: 500,
                }}
              >
                {leadSentence(h.passage, answer.query)}
              </div>
            )}
            <div style={{ fontFamily: FONT_LABEL, fontSize: 12, lineHeight: "19px", color: "var(--chip-color-strong)" }}>
              {h.passage.text}
            </div>
          </div>
          <div className="flex items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
            <Label style={{ fontSize: 10 }}>
              {h.doc.title} · {h.doc.ref} · §{h.passage.section} · p.{h.passage.page}
            </Label>
            <span style={{ fontFamily: FONT_MONO, fontSize: 10, color: "var(--chip-color)" }}>
              {h.doc.origin === "scanned" ? "scanned" : "digital"} · score {h.score.toFixed(2)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Routing ─────────────────────────────────────────────────────────────────

function answerFor(query: string, app: ReturnType<typeof useApp>): Answer {
  const live = liveAnswer(query, app);
  if (live) return live;
  const hits = retrieve(query, 3);
  return hits.length ? { kind: "doc", hits, query } : { kind: "none", query };
}

/**
 * Questions about the system as it stands now, answered from the same data the
 * dashboard draws — scoped to whatever the current role is allowed to see.
 */
function liveAnswer(query: string, app: ReturnType<typeof useApp>): LiveAnswer | null {
  const q = query.toLowerCase();
  const { role, scope, asOf, alerts, site } = app;
  const meters = filterMeters(scope, METERS);
  const scopedAlerts = filterAlerts(scope, alerts);
  // Scope is a property of the membership at this site, so the note has to name
  // the site — "your role covers 3 zones" is meaningless to somebody who holds
  // a different role two cities over.
  const scopeNote = scope.allZones
    ? undefined
    : `Scoped to the ${scope.zoneIds.length} zones your membership covers at ${site?.name ?? "this site"}.`;

  // A specific meter by tag.
  const tagMatch = query.toUpperCase().match(/\b(DMA-[A-Z]+-\d+|FM-\d+|WWF-\d+|LS-\d+)\b/);
  if (tagMatch) {
    const tag = tagMatch[1];
    const meter = meters.find((m) => m.tag === tag);
    if (!meter) {
      // "You may not see it" and "it does not exist" are different answers, and
      // conflating them sends someone hunting for a permission they don't need.
      const existsElsewhere = METERS.some((m) => m.tag === tag);
      const near = METERS.filter((m) => m.tag.startsWith(tag.split("-").slice(0, -1).join("-")))
        .slice(0, 4).map((m) => m.tag);
      return {
        kind: "live",
        headline: existsElsewhere
          ? `${tag} exists but sits outside the zones your role covers.`
          : `No meter is tagged ${tag}.`,
        rows: existsElsewhere
          ? [{ label: "Your role here", value: roleDef(role).name }]
          : near.length
            ? near.map((t) => ({ label: "Did you mean", value: t }))
            : [{ label: "Meters in scope", value: String(meters.length) }],
        note: existsElsewhere ? scopeNote : undefined,
      };
    }
    const d = meterDay(meter.id, asOf);
    const score = riskByMeter(asOf)[meter.id] ?? 0;
    const alert = scopedAlerts.find((a) => a.meterId === meter.id && isOpen(a));
    return {
      kind: "live",
      headline: `${meter.tag} — ${meter.name}, ${PRESSURE_ZONES.find((z) => z.id === meter.zoneId)?.name}.`,
      rows: [
        { label: "Average flow", value: gpm(d.avgGpm) },
        { label: "Minimum night flow", value: gpm(d.minNightGpm) },
        { label: "Night ratio", value: `${d.nightRatio.toFixed(2)} (healthy ≈ 0.29)`, tone: d.nightRatio > 0.34 ? bandColor((d.nightRatio - 0.29) * 45) : undefined },
        { label: "Risk score", value: score > 0 ? score.toFixed(1) : "not flagged", tone: score > 0 ? bandColor(score) : undefined },
        { label: "Open ticket", value: alert ? `${alert.ref} · ${alert.status}` : "none" },
        { label: "Asset", value: `${meter.diameterIn}″ ${meter.model}, installed ${meter.installYear}` },
      ],
      note: scopeNote,
    };
  }

  const asksAlerts = /(alert|ticket|flag|anomal|outstanding|open|queue|overdue|critical)/.test(q);
  const asksMeters = /(meter|leak|leaking|worst|night flow|which)/.test(q);
  if (asksAlerts || asksMeters) {
    const counts = summarise(scopedAlerts);
    const risk = riskByMeter(asOf);
    const flagged = meters
      .map((m) => ({ m, score: risk[m.id] ?? 0 }))
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score);
    const worst = flagged[0];
    return {
      kind: "live",
      headline: flagged.length
        ? `${flagged.length} meters are currently flagged. The worst is ${worst.m.tag} at ${worst.score.toFixed(1)}.`
        : "No meters are currently flagged in the scope you can see.",
      rows: [
        { label: "Open tickets", value: String(counts.open) },
        { label: "Past SLA", value: String(counts.overdue), tone: counts.overdue ? "#D6342A" : undefined },
        { label: "Critical", value: String(counts.bySeverity.critical), tone: counts.bySeverity.critical ? "#D6342A" : undefined },
        { label: "Recoverable water", value: gpd(counts.openImpactGpd) },
        ...flagged.slice(0, 4).map((x) => ({
          label: x.m.tag,
          value: `${x.score.toFixed(1)} · ${PRESSURE_ZONES.find((z) => z.id === x.m.zoneId)?.name}`,
          tone: bandColor(x.score),
        })),
      ],
      note: scopeNote,
    };
  }

  if (/(rain|storm|weather|radar|wet)/.test(q)) {
    const rain = rainfallFor(asOf);
    const sys = systemDay(asOf);
    return {
      kind: "live",
      headline: rain.inches > 0
        ? `${rain.inches.toFixed(2)} inches fell over the service area, peaking around ${String(rain.peakHour).padStart(2, "0")}:00.`
        : "No rainfall recorded over the service area on the selected day.",
      rows: [
        { label: "Rainfall", value: `${rain.inches.toFixed(2)} in` },
        { label: "Wastewater flow", value: `${sys.wastewaterMgd} MGD` },
        { label: "Above dry-weather", value: `${sys.inflowExcessMgd} MGD` },
      ],
      note: rain.inches > 0
        ? "Turn on the Weather radar layer to see which basins the cells actually crossed."
        : undefined,
    };
  }

  if (/(non-revenue|nrw|water loss|losses|produced|billed|balance)/.test(q)) {
    const sys = systemDay(asOf);
    const leak = runDetectors(asOf).filter((f) => f.detector === "LEAK-NET");
    return {
      kind: "live",
      headline: `Non-revenue water is running at ${pct(sys.nonRevenuePct)} of production.`,
      rows: [
        { label: "Produced", value: `${sys.producedMgd} MGD` },
        { label: "Billed", value: `${sys.billedMgd} MGD` },
        { label: "Non-revenue", value: pct(sys.nonRevenuePct), tone: bandColor(sys.nonRevenuePct / 2.5) },
        { label: "Attributed to leaks", value: gpd(leak.reduce((s, f) => s + f.impactGpd, 0)) },
        { label: "Open leak findings", value: String(leak.length) },
      ],
      note: "A well-run US utility sits between 8 and 12 per cent.",
    };
  }

  return null;
}
