// ─────────────────────────────────────────────────────────────────────────────
// Data ingestion: connected sources, flow-log uploads, and as-built map
// digitization.
//
// The CSV parsing and column mapping here are real — drop a genuine flow log in
// and it will be parsed, validated and profiled. The as-built digitization
// pipeline is SIMULATED: it runs the real stage machine and timings but does
// not do computer vision on the uploaded image. It produces plausible candidate
// segments near the existing network so the review workflow can be exercised.
// Anything it emits is marked `needsReview` and never enters the live network.
// ─────────────────────────────────────────────────────────────────────────────

import { JUNCTIONS, PIPES, type PipeKind } from "./network";
import { noise, rng } from "./rand";
import { addDays, TODAY } from "./flow";

// ─── Connected sources ───────────────────────────────────────────────────────

export type SourceStatus = "connected" | "syncing" | "degraded" | "error" | "disabled";
export type SourceKind = "scada" | "ami" | "gis" | "weather" | "contractor" | "work-orders" | "billing";

export interface DataSource {
  id: string;
  name: string;
  kind: SourceKind;
  protocol: string;
  status: SourceStatus;
  /** Minutes since the last successful sync. */
  lastSyncMin: number;
  records: number;
  /** Records per day, for the throughput sparkline. */
  daily: number[];
  note?: string;
}

function spark(seed: string, base: number, days = 14): number[] {
  return Array.from({ length: days }, (_, i) =>
    Math.round(base * (0.82 + noise(`${seed}-${i}`) * 0.36)),
  );
}

export const DATA_SOURCES: DataSource[] = [
  {
    id: "src-scada", name: "SCADA Historian", kind: "scada", protocol: "OPC-UA · 5 min poll",
    status: "connected", lastSyncMin: 3, records: 41_882_450, daily: spark("scada", 264_000),
  },
  {
    id: "src-ami", name: "AMI Meter Network", kind: "ami", protocol: "REST · hourly batch",
    status: "connected", lastSyncMin: 24, records: 18_204_113, daily: spark("ami", 2_208_000),
  },
  {
    id: "src-gis", name: "Asset GIS (pipes, valves)", kind: "gis", protocol: "Esri Feature Service",
    status: "connected", lastSyncMin: 1_440, records: 214_760, daily: spark("gis", 120),
  },
  {
    id: "src-noaa", name: "NOAA Rainfall — Camp Mabry", kind: "weather", protocol: "NWS API · 15 min",
    status: "connected", lastSyncMin: 8, records: 962_400, daily: spark("noaa", 96),
  },
  {
    id: "src-contractor", name: "Contractor Submissions", kind: "contractor", protocol: "SFTP drop + web upload",
    status: "syncing", lastSyncMin: 41, records: 3_812, daily: spark("contract", 14),
    note: "2 as-built packages awaiting review",
  },
  {
    id: "src-wo", name: "Work Order System", kind: "work-orders", protocol: "Maximo · webhook",
    status: "degraded", lastSyncMin: 186, records: 88_140, daily: spark("wo", 210),
    note: "Webhook retries elevated since 04:15 — falling back to hourly pull",
  },
  {
    id: "src-billing", name: "Billing / Customer Accounts", kind: "billing", protocol: "Nightly extract",
    status: "connected", lastSyncMin: 612, records: 297_408, daily: spark("bill", 297_000, 14),
  },
];

export const SOURCE_KIND_LABEL: Record<SourceKind, string> = {
  scada: "Telemetry",
  ami: "Metering",
  gis: "Geospatial",
  weather: "Environmental",
  contractor: "Contractor",
  "work-orders": "Operations",
  billing: "Commercial",
};

// ─── Delimited file parsing ──────────────────────────────────────────────────

export interface ParsedTable {
  headers: string[];
  rows: string[][];
  /** Rows beyond the preview limit that were parsed but not retained. */
  totalRows: number;
  delimiter: string;
}

function detectDelimiter(sample: string): string {
  const candidates = [",", "\t", ";", "|"];
  let best = ",", bestCount = 0;
  for (const d of candidates) {
    const count = (sample.split("\n")[0] ?? "").split(d).length;
    if (count > bestCount) { bestCount = count; best = d; }
  }
  return best;
}

/** Split one line, honouring double-quoted fields. */
function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseDelimited(text: string, maxRows = 500): ParsedTable {
  const clean = text.replace(/^﻿/, "");
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) return { headers: [], rows: [], totalRows: 0, delimiter: "," };
  const delimiter = detectDelimiter(clean);
  const headers = splitLine(lines[0], delimiter);
  const body = lines.slice(1);
  return {
    headers,
    rows: body.slice(0, maxRows).map((l) => splitLine(l, delimiter)),
    totalRows: body.length,
    delimiter,
  };
}

// ─── Schema mapping ──────────────────────────────────────────────────────────

export type FieldKey = "timestamp" | "meterTag" | "flow" | "pressure" | "totalizer" | "quality";

export interface FieldSpec {
  key: FieldKey;
  label: string;
  required: boolean;
  /** Lower-cased fragments that identify this column. */
  hints: string[];
  unit?: string;
}

export const FLOW_LOG_SCHEMA: FieldSpec[] = [
  { key: "timestamp", label: "Timestamp", required: true, hints: ["time", "date", "ts", "datetime", "reading_time"] },
  { key: "meterTag", label: "Meter tag", required: true, hints: ["meter", "tag", "device", "site", "point", "asset"] },
  { key: "flow", label: "Flow rate", required: true, hints: ["flow", "gpm", "rate", "q_", "discharge"], unit: "GPM" },
  { key: "pressure", label: "Pressure", required: false, hints: ["press", "psi", "head"], unit: "PSI" },
  { key: "totalizer", label: "Totaliser", required: false, hints: ["total", "volume", "index", "register"], unit: "gal" },
  { key: "quality", label: "Quality flag", required: false, hints: ["quality", "status", "flag", "valid"] },
];

export type ColumnMap = Partial<Record<FieldKey, string>>;

/** Best-guess mapping from file headers onto the flow-log schema. */
export function autoMap(headers: string[]): ColumnMap {
  const map: ColumnMap = {};
  const taken = new Set<string>();
  for (const spec of FLOW_LOG_SCHEMA) {
    const hit = headers.find((h) => {
      if (taken.has(h)) return false;
      const lower = h.toLowerCase();
      return spec.hints.some((frag) => lower.includes(frag));
    });
    if (hit) { map[spec.key] = hit; taken.add(hit); }
  }
  return map;
}

export interface ValidationIssue {
  level: "error" | "warning" | "info";
  message: string;
  /** How many rows are affected, when applicable. */
  count?: number;
}

export interface ValidationResult {
  issues: ValidationIssue[];
  validRows: number;
  /** Distinct meter tags seen in the file. */
  tags: string[];
  /** Earliest and latest parsed timestamps. */
  span: { from: Date; to: Date } | null;
  ok: boolean;
}

export function validate(table: ParsedTable, map: ColumnMap): ValidationResult {
  const issues: ValidationIssue[] = [];
  const idx = (key: FieldKey) => (map[key] ? table.headers.indexOf(map[key]!) : -1);

  for (const spec of FLOW_LOG_SCHEMA) {
    if (spec.required && idx(spec.key) < 0) {
      issues.push({ level: "error", message: `No column mapped to “${spec.label}”` });
    }
  }

  const tIdx = idx("timestamp"), mIdx = idx("meterTag"), fIdx = idx("flow");
  const tags = new Set<string>();
  let valid = 0, badTime = 0, badFlow = 0, negative = 0;
  let from: number | null = null, to: number | null = null;

  for (const row of table.rows) {
    let rowOk = true;
    if (tIdx >= 0) {
      const parsed = Date.parse(row[tIdx] ?? "");
      if (Number.isNaN(parsed)) { badTime++; rowOk = false; }
      else {
        from = from === null ? parsed : Math.min(from, parsed);
        to = to === null ? parsed : Math.max(to, parsed);
      }
    }
    if (fIdx >= 0) {
      const n = Number(row[fIdx]);
      if (!Number.isFinite(n)) { badFlow++; rowOk = false; }
      else if (n < 0) negative++;
    }
    if (mIdx >= 0 && row[mIdx]) tags.add(row[mIdx]);
    if (rowOk) valid++;
  }

  if (badTime) issues.push({ level: "error", message: "Unparseable timestamps", count: badTime });
  if (badFlow) issues.push({ level: "error", message: "Non-numeric flow values", count: badFlow });
  if (negative) issues.push({ level: "warning", message: "Negative flow readings — check meter orientation", count: negative });
  if (tags.size === 0 && mIdx >= 0) issues.push({ level: "warning", message: "No meter tags found in the mapped column" });
  if (table.totalRows > table.rows.length) {
    issues.push({ level: "info", message: `Validated the first ${table.rows.length} of ${table.totalRows.toLocaleString()} rows` });
  }
  if (!issues.some((i) => i.level === "error")) {
    issues.push({ level: "info", message: `${tags.size} distinct meter ${tags.size === 1 ? "tag" : "tags"} detected` });
  }

  return {
    issues,
    validRows: valid,
    tags: [...tags].slice(0, 40),
    span: from !== null && to !== null ? { from: new Date(from), to: new Date(to) } : null,
    ok: !issues.some((i) => i.level === "error"),
  };
}

/** A small, valid flow log so the upload path can be tried without a real file. */
export function sampleFlowLogCsv(): string {
  const lines = ["timestamp,meter_tag,flow_gpm,pressure_psi,quality"];
  const start = new Date(TODAY);
  start.setDate(start.getDate() - 1);
  for (const tag of ["DMA-CEN-01", "DMA-NC-07", "WWF-306"]) {
    for (let h = 0; h < 24; h++) {
      const t = new Date(start);
      t.setHours(h, 0, 0, 0);
      const shape = 1 + 0.5 * Math.exp(-((h - 7) ** 2) / 8) - 0.6 * Math.exp(-((h - 3.5) ** 2) / 18);
      const flow = (820 * shape * (0.95 + noise(`sample-${tag}-${h}`) * 0.1)).toFixed(1);
      const psi = (64 + noise(`psi-${tag}-${h}`) * 7).toFixed(1);
      lines.push(`${t.toISOString()},${tag},${flow},${psi},GOOD`);
    }
  }
  return lines.join("\n");
}

// ─── As-built digitization ───────────────────────────────────────────────────

export type DigitizeStage =
  | "queued" | "raster" | "vectorize" | "georeference" | "attributes" | "review" | "done";

export const DIGITIZE_STAGES: { key: DigitizeStage; label: string; detail: string }[] = [
  { key: "queued",       label: "Queued",           detail: "Package received, waiting for a worker" },
  { key: "raster",       label: "Raster prep",      detail: "Deskew, despeckle, resolve sheet scale" },
  { key: "vectorize",    label: "Line extraction",  detail: "Trace centrelines, classify line weights" },
  { key: "georeference", label: "Georeferencing",   detail: "Match control points against parcel base" },
  { key: "attributes",   label: "Attribute read",   detail: "OCR callouts for diameter, material, year" },
  { key: "review",       label: "Ready for review", detail: "Candidate segments staged for approval" },
  { key: "done",         label: "Merged",           detail: "Approved segments written to the asset layer" },
];

export interface DigitizedSegment {
  id: string;
  /** [lng, lat] endpoints. */
  a: [number, number];
  b: [number, number];
  kind: PipeKind;
  diameterIn: number;
  material: string;
  installYear: number | null;
  /** Z-value derived from attribute data (e.g. elevation or depth field). */
  elevation: number;
  /** Extraction confidence, 0–1. */
  confidence: number;
  /** Below the auto-accept threshold, or missing attributes. */
  needsReview: boolean;
  approved: boolean;
}

export interface DigitizeJob {
  id: string;
  fileName: string;
  fileSizeKb: number;
  sheetLabel: string;
  submittedBy: string;
  submittedAt: Date;
  stage: DigitizeStage;
  /** 0–1 within the current stage. */
  progress: number;
  segments: DigitizedSegment[];
  /** Sheet-level notes the pipeline produced. */
  notes: string[];
}

const MATERIALS = ["Cast Iron", "Ductile Iron", "PVC", "Asbestos Cement", "Unknown"];

/**
 * Build candidate segments for a job. They are seeded near real network
 * geometry so the overlay lands on believable street alignments, then
 * perturbed — the point of the review step is that they are NOT exact.
 */
export function buildCandidateSegments(jobId: string, count: number): DigitizedSegment[] {
  const r = rng(`digitize-${jobId}`);
  // Anchor the sheet on one neighbourhood rather than scattering city-wide.
  const anchor = JUNCTIONS[Math.floor(r() * JUNCTIONS.length)];
  const nearby = PIPES
    .map((p) => ({ p, d: Math.hypot(JUNCTIONS[p.a].lat - anchor.lat, JUNCTIONS[p.a].lng - anchor.lng) }))
    .filter((x) => x.d < 0.03)
    .sort((x, y) => x.d - y.d)
    .slice(0, count * 2);

  const out: DigitizedSegment[] = [];
  for (let i = 0; i < Math.min(count, nearby.length); i++) {
    const src = nearby[i].p;
    const A = JUNCTIONS[src.a], B = JUNCTIONS[src.b];
    // Registration error: a scanned sheet never lands perfectly on the base map.
    const jx = (r() - 0.5) * 0.0009, jy = (r() - 0.5) * 0.0009;
    const confidence = Math.round((0.58 + r() * 0.41) * 100) / 100;
    const gotYear = r() > 0.35;
    out.push({
      id: `${jobId}-s${i + 1}`,
      a: [A.lng + jx, A.lat + jy],
      b: [B.lng + jx * 1.4, B.lat + jy * 1.4],
      kind: src.kind,
      diameterIn: src.diameterIn,
      material: r() > 0.22 ? src.material : MATERIALS[MATERIALS.length - 1],
      installYear: gotYear ? src.installYear : null,
      elevation: 50 + (r() * 40), // Simulate an elevation value derived from attributes
      confidence,
      needsReview: confidence < 0.85 || !gotYear,
      approved: false,
    });
  }
  return out;
}

/** Two packages already in the queue, so the view has something to show. */
export function seedDigitizeJobs(): DigitizeJob[] {
  const a: DigitizeJob = {
    id: "dz-1",
    fileName: "AW-asbuilt-sheet-114-north-loop.pdf",
    fileSizeKb: 8_412,
    sheetLabel: "Sheet 114 — North Loop / Airport",
    submittedBy: "Sable Infrastructure Group",
    submittedAt: addDays(TODAY, -2),
    stage: "review",
    progress: 1,
    segments: buildCandidateSegments("dz-1", 34),
    notes: [
      "Sheet scale read as 1\" = 100'; 6 control points matched at 0.9 m RMSE.",
      "Two callouts unreadable — diameter inferred from line weight.",
    ],
  };
  const b: DigitizeJob = {
    id: "dz-2",
    fileName: "montopolis-1974-water-plans.tif",
    fileSizeKb: 22_190,
    sheetLabel: "Montopolis — 1974 record drawings",
    submittedBy: "Austin Water — Records",
    submittedAt: addDays(TODAY, -9),
    stage: "done",
    progress: 1,
    segments: buildCandidateSegments("dz-2", 21).map((s) => ({ ...s, approved: true, needsReview: false })),
    notes: [
      "Blueline original; heavy foxing removed in raster prep.",
      "All 21 segments approved by Records on " + addDays(TODAY, -7).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ".",
    ],
  };
  return [a, b];
}

/** Next stage in the pipeline, or null when finished. */
export function nextStage(stage: DigitizeStage): DigitizeStage | null {
  const i = DIGITIZE_STAGES.findIndex((s) => s.key === stage);
  if (i < 0 || i >= DIGITIZE_STAGES.length - 2) return null; // review is the last automatic stage
  return DIGITIZE_STAGES[i + 1].key;
}
