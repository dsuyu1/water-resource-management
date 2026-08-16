// Data ingestion: connected sources, flow-log uploads with real parsing and
// validation, and the as-built map digitization queue.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  DATA_SOURCES, DIGITIZE_STAGES, FLOW_LOG_SCHEMA, SOURCE_KIND_LABEL, autoMap, nextStage,
  parseDelimited, sampleFlowLogCsv, validate,
  type ColumnMap, type DataSource, type DigitizeJob, type DigitizedSegment, type ParsedTable,
  type SourceStatus, type ValidationResult,
} from "../lib/ingest";
import { can } from "../lib/rbac";
import { dateTime, relative, shortDate } from "../lib/format";
import { useApp } from "../state/AppState";
import { Select } from "./AlertsView";
import {
  DataTable, FONT_LABEL, FONT_MONO, HAIRLINE, Label, Modal, Mono, Notice, PageHeader,
  SectionTitle, SegmentedToggle, SolidButton, Sparkline, StatRow, StatTile, Tag, TextButton,
  type Column,
} from "../components/strata/Primitives";

type Tab = "sources" | "flow-logs" | "digitize";

export function IngestView() {
  const { role } = useApp();
  const [tab, setTab] = useState<Tab>("sources");

  return (
    <div style={{ padding: "0 0 48px" }}>
      <PageHeader
        title="Data Ingestion"
        subtitle="Connected systems, contractor uploads and record-drawing digitization. Everything landing here is scoped by your role and the storage policy set in Settings."
        right={
          <SegmentedToggle
            options={[
              { key: "sources", label: "Sources" },
              { key: "flow-logs", label: "Flow logs" },
              { key: "digitize", label: "Digitize maps" },
            ]}
            value={tab}
            onChange={(v) => setTab(v as Tab)}
          />
        }
      />

      <div style={{ padding: "0 28px" }}>
        {tab === "sources" && <SourcesTab />}
        {tab === "flow-logs" && <FlowLogsTab canUpload={can(role, "ingest:upload")} />}
        {tab === "digitize" && <DigitizeTab canUpload={can(role, "ingest:upload")} />}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sources
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_TONE: Record<SourceStatus, string | undefined> = {
  connected: "#5BA834",
  syncing: "#94C13D",
  degraded: "#F0A02E",
  error: "#D6342A",
  disabled: undefined,
};

function SourcesTab() {
  const { role, storage } = useApp();
  const manage = can(role, "ingest:manage-sources");
  const healthy = DATA_SOURCES.filter((s) => s.status === "connected").length;
  const totalRecords = DATA_SOURCES.reduce((s, x) => s + x.records, 0);

  return (
    <>
      <div style={{ paddingBottom: 32, borderBottom: HAIRLINE }}>
        <StatRow>
          <StatTile label="Sources" value={String(DATA_SOURCES.length)} sub={`${healthy} healthy`} />
          <StatTile
            label="Needs attention"
            value={String(DATA_SOURCES.length - healthy)}
            score={DATA_SOURCES.length - healthy > 0 ? 6 : 0}
            sub="degraded or syncing"
          />
          <StatTile label="Records held" value={`${(totalRecords / 1e6).toFixed(1)}M`} sub="across all sources" />
          <StatTile label="Storage" value={storage.mode === "none" ? "Transient" : storage.mode === "on-prem" ? "On-premise" : storage.mode === "hybrid" ? "Hybrid" : "Cloud"} sub={storage.region} />
        </StatRow>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 20, marginTop: 28 }}>
        {DATA_SOURCES.map((s) => (
          <SourceCard key={s.id} source={s} canManage={manage} />
        ))}
      </div>

      {!manage && (
        <div style={{ marginTop: 24 }}>
          <Notice>Your role can see source health but not add, pause or reconfigure connections.</Notice>
        </div>
      )}
    </>
  );
}

function SourceCard({ source, canManage }: { source: DataSource; canManage: boolean }) {
  return (
    <div style={{ border: HAIRLINE, borderRadius: 8, padding: 18, background: "var(--strata-bg)" }}>
      <div className="flex items-start justify-between" style={{ gap: 10, marginBottom: 12 }}>
        <div className="flex flex-col" style={{ gap: 5, minWidth: 0 }}>
          <span style={{ fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 13, color: "var(--strata-ink)" }}>
            {source.name}
          </span>
          <Label style={{ fontSize: 11 }}>{SOURCE_KIND_LABEL[source.kind]} · {source.protocol}</Label>
        </div>
        <Tag tone={STATUS_TONE[source.status]}>{source.status}</Tag>
      </div>

      <Sparkline values={source.daily} height={34} />

      <div className="flex items-center justify-between" style={{ marginTop: 12, gap: 10 }}>
        <Label style={{ fontSize: 11 }}>
          {source.lastSyncMin < 60
            ? `synced ${source.lastSyncMin} min ago`
            : `synced ${Math.round(source.lastSyncMin / 60)} h ago`}
        </Label>
        <Mono style={{ fontSize: 11, color: "var(--chip-color)" }}>{source.records.toLocaleString()} rows</Mono>
      </div>

      {source.note && (
        <div style={{ marginTop: 12 }}>
          <Notice tone={source.status === "degraded" ? "warn" : "neutral"}>{source.note}</Notice>
        </div>
      )}

      {canManage && (
        <div className="flex items-center" style={{ gap: 12, marginTop: 14, paddingTop: 12, borderTop: HAIRLINE }}>
          <TextButton>Configure</TextButton>
          <TextButton>Sync now</TextButton>
          <TextButton>Pause</TextButton>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Flow logs
// ─────────────────────────────────────────────────────────────────────────────

function FlowLogsTab({ canUpload }: { canUpload: boolean }) {
  const { uploads, addUpload } = useApp();
  const [file, setFile] = useState<{ name: string; sizeKb: number } | null>(null);
  const [table, setTable] = useState<ParsedTable | null>(null);
  const [map, setMap] = useState<ColumnMap>({});
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [ingested, setIngested] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const result: ValidationResult | null = useMemo(
    () => (table ? validate(table, map) : null),
    [table, map],
  );

  const handleFile = useCallback((f: File) => {
    setError(null);
    setIngested(null);
    if (f.size > 12 * 1024 * 1024) {
      setError("File is larger than 12 MB. Use the SFTP drop for bulk historian exports.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      const parsed = parseDelimited(text);
      if (!parsed.headers.length) {
        setError("Could not read a header row. Expected a delimited text file.");
        return;
      }
      setFile({ name: f.name, sizeKb: Math.round(f.size / 1024) });
      setTable(parsed);
      setMap(autoMap(parsed.headers));
    };
    reader.onerror = () => setError("Could not read that file.");
    reader.readAsText(f);
  }, []);

  function loadSample() {
    const text = sampleFlowLogCsv();
    const parsed = parseDelimited(text);
    setError(null);
    setIngested(null);
    setFile({ name: "sample-flow-log.csv", sizeKb: Math.round(text.length / 1024) });
    setTable(parsed);
    setMap(autoMap(parsed.headers));
  }

  function reset() {
    setFile(null); setTable(null); setMap({}); setError(null); setIngested(null);
  }

  function commit() {
    if (!table || !result?.ok) return;
    addUpload({ fileName: file!.name, sizeKb: file!.sizeKb, rows: table.totalRows, tags: result.tags.length });
    setIngested(`${table.totalRows.toLocaleString()} rows accepted from ${file!.name}.`);
  }

  return (
    <>
      <div style={{ paddingBottom: 28, borderBottom: HAIRLINE }}>
        <SectionTitle>Upload a flow log</SectionTitle>
        <div style={{ marginTop: 8, maxWidth: 640 }}>
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>
            CSV or tab-delimited export from a historian, datalogger or contractor. Parsing, column
            mapping and validation all run in your browser — nothing is transmitted until you accept.
          </Label>
        </div>
      </div>

      {!canUpload ? (
        <div style={{ marginTop: 24 }}>
          <Notice>Your role does not have upload rights. Ask an administrator for the Contractor or Analyst role.</Notice>
        </div>
      ) : (
        <>
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleFile(f);
            }}
            onClick={() => inputRef.current?.click()}
            style={{
              marginTop: 28, padding: "40px 24px", borderRadius: 8, cursor: "pointer",
              border: `1px dashed ${dragging ? "var(--strata-ink)" : "var(--hairline)"}`,
              background: dragging ? "var(--chrome-bg)" : "transparent",
              textAlign: "center", transition: "background 160ms, border-color 160ms",
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/plain"
              style={{ display: "none" }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }}
            />
            <div style={{ fontFamily: FONT_LABEL, fontSize: 14, color: "var(--strata-ink)", marginBottom: 6 }}>
              Drop a flow log here, or click to browse
            </div>
            <Label style={{ fontSize: 11 }}>.csv, .tsv or .txt · up to 12 MB</Label>
          </div>

          <div className="flex items-center" style={{ gap: 14, marginTop: 12 }}>
            <TextButton onClick={loadSample}>Load a sample file</TextButton>
            {file && <TextButton onClick={reset}>Clear</TextButton>}
          </div>

          {error && <div style={{ marginTop: 18 }}><Notice tone="error">{error}</Notice></div>}

          {table && result && (
            <div style={{ marginTop: 32 }}>
              <div className="flex items-center justify-between flex-wrap" style={{ gap: 12, marginBottom: 18 }}>
                <div className="flex flex-col" style={{ gap: 4 }}>
                  <SectionTitle>{file!.name}</SectionTitle>
                  <Label style={{ fontSize: 11 }}>
                    {file!.sizeKb.toLocaleString()} KB · {table.totalRows.toLocaleString()} rows ·
                    {" "}delimiter “{table.delimiter === "\t" ? "tab" : table.delimiter}”
                  </Label>
                </div>
                <div className="flex items-center" style={{ gap: 10 }}>
                  {ingested
                    ? <Tag tone="#5BA834">Accepted</Tag>
                    : <SolidButton onClick={commit} disabled={!result.ok}>Accept {table.totalRows.toLocaleString()} rows</SolidButton>}
                </div>
              </div>

              {ingested && <div style={{ marginBottom: 20 }}><Notice tone="neutral">{ingested}</Notice></div>}

              {/* Column mapping */}
              <div style={{ padding: "20px 0", borderTop: HAIRLINE, borderBottom: HAIRLINE }}>
                <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Column mapping</Label>
                <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 16, marginTop: 14 }}>
                  {FLOW_LOG_SCHEMA.map((spec) => (
                    <div key={spec.key} className="flex flex-col" style={{ gap: 6 }}>
                      <div className="flex items-center" style={{ gap: 6 }}>
                        <Label style={{ fontSize: 11, color: "var(--strata-ink)" }}>{spec.label}</Label>
                        {spec.required && <Tag tone="#F0A02E">required</Tag>}
                        {spec.unit && <Label style={{ fontSize: 10 }}>{spec.unit}</Label>}
                      </div>
                      <Select
                        value={map[spec.key] ?? ""}
                        onChange={(v) => setMap((m) => ({ ...m, [spec.key]: v || undefined }))}
                        options={[{ value: "", label: "— not mapped —" }, ...table.headers.map((h) => ({ value: h, label: h }))]}
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Validation */}
              <div style={{ padding: "20px 0", borderBottom: HAIRLINE }}>
                <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>Validation</Label>
                <div className="flex flex-col" style={{ gap: 8, marginTop: 12 }}>
                  {result.issues.map((iss, i) => (
                    <Notice key={i} tone={iss.level === "error" ? "error" : iss.level === "warning" ? "warn" : "neutral"}>
                      {iss.message}{iss.count !== undefined ? ` — ${iss.count.toLocaleString()} rows` : ""}
                    </Notice>
                  ))}
                </div>
                {result.span && (
                  <div style={{ marginTop: 14 }}>
                    <Label style={{ fontSize: 11 }}>
                      Covers {dateTime(result.span.from)} → {dateTime(result.span.to)}
                    </Label>
                  </div>
                )}
                {result.tags.length > 0 && (
                  <div className="flex items-center flex-wrap" style={{ gap: 6, marginTop: 12 }}>
                    {result.tags.slice(0, 14).map((t) => <Tag key={t}>{t}</Tag>)}
                    {result.tags.length > 14 && <Label style={{ fontSize: 11 }}>+{result.tags.length - 14} more</Label>}
                  </div>
                )}
              </div>

              {/* Preview */}
              <div style={{ paddingTop: 20 }}>
                <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>
                  Preview — first {Math.min(8, table.rows.length)} rows
                </Label>
                <div style={{ marginTop: 12, overflowX: "auto" }} className="strata-scroll">
                  <table style={{ borderCollapse: "collapse", minWidth: "100%" }}>
                    <thead>
                      <tr>
                        {table.headers.map((h) => (
                          <th
                            key={h}
                            style={{
                              textAlign: "left", padding: "0 14px 8px 0", borderBottom: HAIRLINE, whiteSpace: "nowrap",
                              fontFamily: FONT_LABEL, fontSize: 11, letterSpacing: "0.5px", textTransform: "uppercase",
                              color: Object.values(map).includes(h) ? "var(--strata-ink)" : "var(--chip-color)",
                            }}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.slice(0, 8).map((r, i) => (
                        <tr key={i}>
                          {table.headers.map((h, ci) => (
                            <td
                              key={h}
                              style={{
                                padding: "8px 14px 8px 0", borderBottom: HAIRLINE, whiteSpace: "nowrap",
                                fontFamily: FONT_MONO, fontSize: 11, color: "var(--strata-ink)",
                              }}
                            >
                              {r[ci] ?? ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {uploads.length > 0 && (
        <div style={{ marginTop: 40 }}>
          <SectionTitle>Recent uploads</SectionTitle>
          <div style={{ marginTop: 16 }}>
            <DataTable
              rowKey={(u) => u.id}
              rows={uploads}
              columns={[
                { key: "f", header: "File", render: (u) => <span>{u.fileName}</span> },
                { key: "r", header: "Rows", align: "right", render: (u) => <Mono style={{ fontSize: 11 }}>{u.rows.toLocaleString()}</Mono> },
                { key: "t", header: "Tags", align: "right", render: (u) => <Mono style={{ fontSize: 11 }}>{u.tags}</Mono> },
                { key: "s", header: "Size", align: "right", render: (u) => <Mono style={{ fontSize: 11 }}>{u.sizeKb.toLocaleString()} KB</Mono> },
                { key: "b", header: "By", render: (u) => <Label style={{ fontSize: 11 }}>{u.by}</Label> },
                { key: "a", header: "When", align: "right", render: (u) => <Label style={{ fontSize: 11 }}>{relative(u.at)}</Label> },
              ]}
            />
          </div>
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Digitize
// ─────────────────────────────────────────────────────────────────────────────

function DigitizeTab({ canUpload }: { canUpload: boolean }) {
  const { jobs, startJob, advanceJob, approveSegments, mergeJob } = useApp();
  const [dragging, setDragging] = useState(false);
  const [openJobId, setOpenJobId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Drive the pipeline for any job that is still running. The dependency is a
  // string signature rather than the filtered array, so an unrelated re-render
  // cannot restart the timer and stall progress.
  const running = jobs.filter((j) => j.stage !== "review" && j.stage !== "done");
  const runningSig = running.map((j) => `${j.id}:${j.stage}`).join("|");
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  useEffect(() => {
    if (!runningSig) return;
    const id = window.setInterval(() => {
      for (const j of jobsRef.current) {
        if (j.stage === "review" || j.stage === "done") continue;
        const p = j.progress + 0.14 + Math.random() * 0.12;
        if (p >= 1) {
          const next = nextStage(j.stage);
          advanceJob(j.id, next ?? "review", next ? 0 : 1);
        } else {
          advanceJob(j.id, j.stage, p);
        }
      }
    }, 420);
    return () => window.clearInterval(id);
  }, [runningSig, advanceJob]);

  function handleFile(f: File) {
    startJob(f.name, Math.round(f.size / 1024));
  }

  const open = jobs.find((j) => j.id === openJobId) ?? null;

  return (
    <>
      <div style={{ paddingBottom: 20, borderBottom: HAIRLINE }}>
        <SectionTitle>As-built digitization</SectionTitle>
        <div style={{ marginTop: 8, maxWidth: 680 }}>
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>
            Upload scanned record drawings, plan sheets or PDF as-builts. The pipeline extracts pipe
            centrelines, reads diameter and material callouts, georeferences against the parcel base
            layer, and stages candidate segments for review before anything touches the asset layer.
          </Label>
        </div>
        <div style={{ marginTop: 14 }}>
          <Notice tone="warn">
            Demo build: the pipeline stages, timings and candidate geometry are simulated. No computer
            vision runs on the uploaded file, and nothing is merged into a real GIS.
          </Notice>
        </div>
      </div>

      {canUpload && (
        <>
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleFile(f);
            }}
            onClick={() => inputRef.current?.click()}
            style={{
              marginTop: 26, padding: "36px 24px", borderRadius: 8, cursor: "pointer",
              border: `1px dashed ${dragging ? "var(--strata-ink)" : "var(--hairline)"}`,
              background: dragging ? "var(--chrome-bg)" : "transparent",
              textAlign: "center", transition: "background 160ms, border-color 160ms",
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.tif,.tiff,.png,.jpg,.jpeg,image/*,application/pdf"
              style={{ display: "none" }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }}
            />
            <div style={{ fontFamily: FONT_LABEL, fontSize: 14, color: "var(--strata-ink)", marginBottom: 6 }}>
              Drop a record drawing here, or click to browse
            </div>
            <Label style={{ fontSize: 11 }}>PDF, TIFF, PNG or JPEG · plan sheets and scanned as-builts</Label>
          </div>
        </>
      )}

      {!canUpload && (
        <div style={{ marginTop: 24 }}>
          <Notice>Your role can view digitization jobs but not submit new drawings.</Notice>
        </div>
      )}

      <div className="flex flex-col" style={{ gap: 18, marginTop: 32 }}>
        {jobs.map((j) => (
          <JobCard key={j.id} job={j} onOpen={() => setOpenJobId(j.id)} />
        ))}
      </div>

      {open && (
        <ReviewModal
          job={open}
          onClose={() => setOpenJobId(null)}
          onApprove={(ids) => approveSegments(open.id, ids)}
          onMerge={() => { mergeJob(open.id); setOpenJobId(null); }}
        />
      )}
    </>
  );
}

function JobCard({ job, onOpen }: { job: DigitizeJob; onOpen: () => void }) {
  const stageIdx = DIGITIZE_STAGES.findIndex((s) => s.key === job.stage);
  const pending = job.segments.filter((s) => s.needsReview).length;
  const approved = job.segments.filter((s) => s.approved).length;

  return (
    <div style={{ border: HAIRLINE, borderRadius: 8, padding: 20, background: "var(--strata-bg)" }}>
      <div className="flex items-start justify-between flex-wrap" style={{ gap: 14, marginBottom: 16 }}>
        <div className="flex flex-col" style={{ gap: 5, minWidth: 0 }}>
          <span style={{ fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 13, color: "var(--strata-ink)" }}>
            {job.sheetLabel}
          </span>
          <Label style={{ fontSize: 11 }}>
            {job.fileName} · {(job.fileSizeKb / 1024).toFixed(1)} MB · {job.submittedBy} · {relative(job.submittedAt)}
          </Label>
        </div>
        <div className="flex items-center" style={{ gap: 10 }}>
          <Tag tone={job.stage === "done" ? "#5BA834" : job.stage === "review" ? "#F0A02E" : undefined}>
            {DIGITIZE_STAGES[stageIdx]?.label ?? job.stage}
          </Tag>
          {(job.stage === "review" || job.stage === "done") && (
            <SolidButton tone={job.stage === "review" ? "default" : "quiet"} onClick={onOpen}>
              {job.stage === "review" ? `Review ${job.segments.length} segments` : "View result"}
            </SolidButton>
          )}
        </div>
      </div>

      {/* Stage rail */}
      <div className="flex items-center" style={{ gap: 4 }}>
        {DIGITIZE_STAGES.slice(0, 6).map((s, i) => {
          const done = i < stageIdx;
          const current = i === stageIdx;
          return (
            <div key={s.key} className="flex flex-col" style={{ flex: 1, gap: 6, minWidth: 0 }}>
              <div style={{ height: 3, borderRadius: 2, background: "var(--chrome-bg)", overflow: "hidden" }}>
                <div
                  style={{
                    height: "100%",
                    width: done ? "100%" : current ? `${Math.max(6, job.progress * 100)}%` : "0%",
                    background: done ? "var(--strata-ink)" : "#F0A02E",
                    opacity: done ? 0.55 : 1,
                    transition: "width 380ms ease",
                  }}
                />
              </div>
              <span
                style={{
                  fontFamily: FONT_LABEL, fontSize: 10, letterSpacing: "0.3px",
                  color: current ? "var(--strata-ink)" : "var(--chip-color)",
                  whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                }}
              >
                {s.label}
              </span>
            </div>
          );
        })}
      </div>

      {job.segments.length > 0 && (
        <div className="flex items-center flex-wrap" style={{ gap: 22, marginTop: 18, paddingTop: 14, borderTop: HAIRLINE }}>
          <InlineStat label="Segments" value={String(job.segments.length)} />
          <InlineStat label="Auto-accepted" value={String(job.segments.length - pending - approved > 0 ? job.segments.length - pending - approved : 0)} />
          <InlineStat label="Needs review" value={String(pending)} tone={pending > 0 ? "#F0A02E" : undefined} />
          <InlineStat label="Approved" value={String(approved)} tone={approved > 0 ? "#5BA834" : undefined} />
          <InlineStat
            label="Mean confidence"
            value={`${Math.round((job.segments.reduce((s, x) => s + x.confidence, 0) / job.segments.length) * 100)}%`}
          />
        </div>
      )}

      {job.notes.length > 0 && (
        <div className="flex flex-col" style={{ gap: 6, marginTop: 14 }}>
          {job.notes.map((n, i) => (
            <Label key={i} style={{ fontSize: 11, lineHeight: "16px" }}>— {n}</Label>
          ))}
        </div>
      )}
    </div>
  );
}

function InlineStat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex flex-col" style={{ gap: 3 }}>
      <Label style={{ fontSize: 10, letterSpacing: "0.6px", textTransform: "uppercase" }}>{label}</Label>
      <span style={{ fontFamily: FONT_MONO, fontSize: 14, color: tone ?? "var(--strata-ink)" }}>{value}</span>
    </div>
  );
}

function ReviewModal({
  job, onClose, onApprove, onMerge,
}: {
  job: DigitizeJob; onClose: () => void; onApprove: (ids: string[]) => void; onMerge: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const pending = job.segments.filter((s) => s.needsReview);
  const done = job.stage === "done";

  const columns: Column<DigitizedSegment>[] = [
    {
      key: "sel", header: "", width: "34px",
      render: (s) => (
        <input
          type="checkbox"
          checked={selected.has(s.id) || s.approved}
          disabled={s.approved || done}
          onChange={() => setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
            return next;
          })}
          onClick={(e) => e.stopPropagation()}
          style={{ width: 13, height: 13 }}
        />
      ),
    },
    { key: "id", header: "Segment", width: "104px", render: (s) => <Mono style={{ fontSize: 11 }}>{s.id.toUpperCase()}</Mono> },
    { key: "kind", header: "System", width: "104px", sort: (s) => s.kind, render: (s) => <Tag>{s.kind === "potable" ? "Water main" : "Sewer"}</Tag> },
    { key: "dia", header: "Diameter", width: "88px", align: "right", sort: (s) => s.diameterIn, render: (s) => <Mono style={{ fontSize: 11 }}>{s.diameterIn}"</Mono> },
    {
      key: "mat", header: "Material", width: "132px", sort: (s) => s.material,
      render: (s) => <Label style={{ fontSize: 11, color: s.material === "Unknown" ? "#F0A02E" : "var(--strata-ink)" }}>{s.material}</Label>,
    },
    {
      key: "yr", header: "Installed", width: "86px", align: "right", sort: (s) => s.installYear ?? 0,
      render: (s) => s.installYear
        ? <Mono style={{ fontSize: 11 }}>{s.installYear}</Mono>
        : <Label style={{ fontSize: 11, color: "#F0A02E" }}>not read</Label>,
    },
    {
      key: "conf", header: "Confidence", width: "104px", align: "right", sort: (s) => s.confidence,
      render: (s) => (
        <Mono style={{ fontSize: 11, color: s.confidence >= 0.85 ? "#5BA834" : s.confidence >= 0.7 ? "#E0C53C" : "#F0A02E" }}>
          {Math.round(s.confidence * 100)}%
        </Mono>
      ),
    },
    {
      key: "state", header: "State", width: "104px",
      render: (s) => s.approved
        ? <Tag tone="#5BA834">Approved</Tag>
        : s.needsReview ? <Tag tone="#F0A02E">Review</Tag> : <Tag>Auto</Tag>,
    },
  ];

  return (
    <Modal
      title={job.sheetLabel}
      subtitle={`${job.segments.length} candidate segments · ${pending.length} below the auto-accept threshold`}
      onClose={onClose}
      width="min(1280px, 96vw)"
    >
      <div className="flex flex-col" style={{ gap: 20 }}>
        
        {/* Top Split View: The Visualizer */}
        <div className="flex" style={{ gap: 24, height: 480 }}>
          {/* Left: Original 2D Drawing Mock */}
          <div style={{ flex: "0 0 380px", position: "relative", background: "var(--chrome-bg)", border: HAIRLINE, borderRadius: 8, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ position: "absolute", top: 12, left: 16 }}>
              <Label style={{ fontSize: 12, fontWeight: 500 }}>Original PDF Scan</Label>
            </div>
            
            {/* Fake blueprint lines */}
            <svg width="100%" height="100%" style={{ opacity: 0.15, transform: "scale(0.85)" }}>
              <pattern id="blueprint-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                <rect width="20" height="20" fill="none" stroke="var(--strata-ink)" strokeWidth="0.5" />
              </pattern>
              <rect width="100%" height="100%" fill="url(#blueprint-grid)" />
              {job.segments.map(s => {
                // simple quick un-normalized mapping just to show messy lines
                return (
                  <line 
                    key={s.id} 
                    x1={`${((s.a[0] % 0.01) * 100000)}%`} y1={`${((s.a[1] % 0.01) * 100000)}%`}
                    x2={`${((s.b[0] % 0.01) * 100000)}%`} y2={`${((s.b[1] % 0.01) * 100000)}%`}
                    stroke="var(--strata-ink)" strokeWidth="1.5"
                  />
                );
              })}
            </svg>
          </div>

          {/* Right: Interactive 3D Model View */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <Mock3DDigitizer segments={job.segments} selectedIds={selected} />
          </div>
        </div>

        {/* Bottom: Review Table Controls */}
        <div className="flex items-center justify-between flex-wrap" style={{ gap: 12, marginTop: 12 }}>
          <Label style={{ fontSize: 12 }}>
            {done
              ? "This package has been merged into the asset layer."
              : "Approve the segments you want written to the asset layer. Anything left unapproved is discarded."}
          </Label>
          {!done && (
            <div className="flex items-center" style={{ gap: 10 }}>
              <TextButton onClick={() => setSelected(new Set(pending.map((s) => s.id)))}>Select all flagged</TextButton>
              <SolidButton
                tone="quiet"
                disabled={selected.size === 0}
                onClick={() => { onApprove([...selected]); setSelected(new Set()); }}
              >
                Approve {selected.size || ""}
              </SolidButton>
              <SolidButton onClick={onMerge}>Merge to asset layer</SolidButton>
            </div>
          )}
        </div>

        <div style={{ marginBottom: 4 }}>
          <Notice>
            Candidate geometry is drawn on the Overview map under the “Digitized” layer so you can check
            alignment against the existing network before merging.
          </Notice>
        </div>

        <DataTable columns={columns} rows={job.segments} rowKey={(s) => s.id} empty="No segments extracted." />
      </div>
    </Modal>
  );
}

// ─── 3D Digitizer Visualizer Mockup ──────────────────────────────────────────

function Mock3DDigitizer({ segments, selectedIds }: { segments: DigitizedSegment[]; selectedIds: Set<string> }) {
  const [is3D, setIs3D] = useState(false);

  // Normalize coordinates
  const lngs = segments.flatMap(s => [s.a[0], s.b[0]]);
  const lats = segments.flatMap(s => [s.a[1], s.b[1]]);
  
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  
  const dLng = maxLng - minLng || 1;
  const dLat = maxLat - minLat || 1;
  
  // Scale to fit a generic bounding box [0, 1]
  const mapCoord = (lng: number, lat: number) => {
    return {
      x: ((lng - minLng) / dLng),
      y: 1 - ((lat - minLat) / dLat) // flip Y
    };
  };

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", background: "var(--strata-panel)", borderRadius: 8, overflow: "hidden", perspective: "1000px" }}>
      
      {/* Controls */}
      <div style={{ position: "absolute", top: 12, left: 16, zIndex: 10, display: "flex", gap: 12, alignItems: "center" }}>
        <Label style={{ fontSize: 12, fontWeight: 500 }}>AI Extracted Geometry</Label>
        <SegmentedToggle
          options={[
            { key: "2d", label: "2D Flat" },
            { key: "3d", label: "3D Isometric" },
          ]}
          value={is3D ? "3d" : "2d"}
          onChange={(v) => setIs3D(v === "3d")}
        />
      </div>

      {/* Isometric Canvas container */}
      <motion.div
        animate={{
          rotateX: is3D ? 60 : 0,
          rotateZ: is3D ? -45 : 0,
          scale: is3D ? 0.7 : 0.85,
          y: is3D ? 40 : 20
        }}
        transition={{ type: "spring", stiffness: 70, damping: 15 }}
        style={{
          position: "absolute",
          top: "10%", left: "10%", right: "10%", bottom: "10%",
          transformStyle: "preserve-3d",
        }}
      >
        {/* The Base Grid plane */}
        <motion.div 
          style={{ width: "100%", height: "100%", position: "absolute", border: "1px dashed var(--hairline)", background: "rgba(0,0,0,0.02)" }}
          animate={{
            boxShadow: is3D ? "0px 40px 100px rgba(0,0,0,0.3)" : "none"
          }}
        />

        {/* The Pipes */}
        <div style={{ width: "100%", height: "100%", position: "absolute", transformStyle: "preserve-3d" }}>
          {segments.map((s, i) => {
            const pa = mapCoord(s.a[0], s.a[1]);
            const pb = mapCoord(s.b[0], s.b[1]);
            const selected = selectedIds.has(s.id);
            const needsRev = s.needsReview && !s.approved;
            
            // Base color logic
            let baseColor = s.approved ? "#5BA834" : (needsRev ? "#F0A02E" : "var(--strata-ink)");
            if (selected) baseColor = "#3E90F0"; // highlight color

            // We calculate line length and angle to render it as a div
            const dx = (pb.x - pa.x) * 100;
            const dy = (pb.y - pa.y) * 100;
            const length = Math.sqrt(dx * dx + dy * dy);
            const angle = Math.atan2(dy, dx) * (180 / Math.PI);

            return (
              <motion.div
                key={s.id}
                initial={false}
                animate={{
                  // the Z extrusion (lifting off the page)
                  translateZ: is3D ? (s.kind === "potable" ? 60 : 20) : 0,
                  opacity: 1
                }}
                transition={{ type: "spring", stiffness: 80, damping: 12, delay: i * 0.01 }}
                style={{
                  position: "absolute",
                  left: `${pa.x * 100}%`,
                  top: `${pa.y * 100}%`,
                  width: `${length}%`,
                  height: s.diameterIn > 8 ? 6 : 4,
                  background: baseColor,
                  borderRadius: 4,
                  transformOrigin: "0 50%",
                  transform: `rotate(${angle}deg)`,
                  boxShadow: is3D ? `0 10px 15px rgba(0,0,0,0.3)` : "none",
                  cursor: "pointer"
                }}
              >
                {/* Simulated vertical connection drops to the ground in 3D mode */}
                <AnimatePresence>
                  {is3D && (
                    <>
                      <motion.div 
                        initial={{ height: 0 }}
                        animate={{ height: s.kind === "potable" ? 60 : 20 }}
                        exit={{ height: 0 }}
                        style={{
                          position: "absolute",
                          left: 0,
                          top: "50%",
                          width: 2,
                          background: "var(--hairline)",
                          transformOrigin: "top",
                          transform: "rotateX(-90deg)",
                        }}
                      />
                      <motion.div 
                        initial={{ height: 0 }}
                        animate={{ height: s.kind === "potable" ? 60 : 20 }}
                        exit={{ height: 0 }}
                        style={{
                          position: "absolute",
                          right: 0,
                          top: "50%",
                          width: 2,
                          background: "var(--hairline)",
                          transformOrigin: "top",
                          transform: "rotateX(-90deg)",
                        }}
                      />
                    </>
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })}
        </div>
      </motion.div>
    </div>
  );
}
