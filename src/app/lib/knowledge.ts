// ─────────────────────────────────────────────────────────────────────────────
// Operator knowledge base.
//
// Retrieval here is REAL: an Okapi BM25 index is built over the passage corpus
// at load and queries are scored against it. What is NOT here is a generation
// model — nothing writes prose. Answers are the retrieved passages, verbatim,
// with their citation. That is a deliberate choice: an operator following a
// shutdown sequence needs the words from the manual, not a paraphrase of them,
// and a demo that fabricates plausible-sounding procedure text is worse than
// useless in front of people who know the real procedure.
//
// Wiring a model in later means generating over `retrieve()` output. The
// retrieval half — the part that has to run inside the customer's perimeter —
// already works.
// ─────────────────────────────────────────────────────────────────────────────

export interface SourceDoc {
  id: string;
  title: string;
  /** How the document is identified in the records system. */
  ref: string;
  /** Scanned paper, or a born-digital file. */
  origin: "scanned" | "digital";
  pages: number;
}

export interface Passage {
  id: string;
  docId: string;
  section: string;
  page: number;
  text: string;
}

export const SOURCE_DOCS: SourceDoc[] = [
  { id: "d-ls", title: "Lift Station O&M Manual", ref: "AW-OM-114 Rev. D", origin: "scanned", pages: 212 },
  { id: "d-dist", title: "Distribution System Field Procedures", ref: "AW-SOP-021 Rev. G", origin: "digital", pages: 88 },
  { id: "d-sso", title: "Sanitary Sewer Overflow Response Plan", ref: "AW-ERP-004 Rev. B", origin: "digital", pages: 46 },
  { id: "d-safety", title: "Confined Space & Atmospheric Testing", ref: "AW-SAF-009 Rev. F", origin: "digital", pages: 34 },
  { id: "d-meter", title: "Flow Meter Installation & Calibration", ref: "AW-MTR-002 Rev. C", origin: "digital", pages: 61 },
  { id: "d-asbuilt", title: "Record Drawing & As-Built Standards", ref: "AW-GIS-007 Rev. A", origin: "scanned", pages: 29 },
  { id: "d-chem", title: "Disinfection & Chemical Handling", ref: "AW-CHM-003 Rev. E", origin: "digital", pages: 77 },
];

export const PASSAGES: Passage[] = [
  {
    id: "p-ls-shutdown", docId: "d-ls", section: "4.2 Emergency Shutdown Sequence", page: 61,
    text: "Emergency shutdown shall proceed in the following order. (1) Notify the operations desk and record the time; a lift station out of service starts the wet-well retention clock. (2) Place both pump controllers in HAND-OFF at the local panel. Do not use the SCADA stop — a remote stop leaves the auto-start logic armed and the standby pump will call on high level. (3) Close the discharge isolation valve before the suction valve to avoid drawing the column down through the check valve. (4) Lock and tag the disconnect at the motor control centre. (5) Confirm wet-well level is below the lag-pump start elevation before leaving site.",
  },
  {
    id: "p-ls-wetwell", docId: "d-ls", section: "4.5 Wet Well Retention", page: 68,
    text: "Retention time in the wet well shall not exceed 30 minutes at average dry-weather flow. Where a station is taken out of service, calculate available storage as the volume between the current level and the overflow elevation, divided by incoming flow. Below 45 minutes of remaining storage, a bypass pump shall be mobilised before work begins, not after.",
  },
  {
    id: "p-ls-restart", docId: "d-ls", section: "4.6 Return to Service", page: 70,
    text: "On restart, bring pumps up one at a time and confirm discharge pressure stabilises before releasing the second unit to auto. Verify the check valve seats by watching for reverse rotation after stop. Record run hours for both units and reset the alternator so duty rotation resumes evenly.",
  },
  {
    id: "p-ls-alarm", docId: "d-ls", section: "6.1 High-Level Alarm Response", page: 96,
    text: "A high-level alarm at a lift station shall be treated as an imminent overflow until proven otherwise. Respond on site within 60 minutes. Check for a tripped breaker, a fouled float, or a blocked discharge before assuming pump failure — a rag ball on the impeller presents identically to a failed motor at the panel.",
  },
  {
    id: "p-dist-shutdown", docId: "d-dist", section: "7.1 Planned Main Shutdown", page: 30,
    text: "For a planned shutdown, identify the valves that isolate the smallest workable section and verify each on the valve card before any are operated. Notify affected customers not less than 48 hours ahead, and notify the fire department of any hydrant taken out of service. Close valves slowly — no faster than one turn per second on mains 12 inches and larger — to avoid a surge that will find the next weakest joint.",
  },
  {
    id: "p-dist-break", docId: "d-dist", section: "7.4 Main Break Response", page: 36,
    text: "On confirmation of a main break, isolate the smallest section that stops the loss and keep pressure on the surrounding grid. Do not depressurise a whole zone to chase a single break: dropping the zone risks intrusion at every other defect in it and turns one repair into a boil-water notice. Maintain a minimum of 20 PSI at the boundary throughout.",
  },
  {
    id: "p-dist-valve", docId: "d-dist", section: "5.2 Valve Exercising", page: 21,
    text: "Distribution valves shall be exercised annually, and boundary valves between pressure zones twice yearly. Record turns to close and compare against the valve card; a valve that closes in materially fewer turns than recorded is obstructed or has a broken stem, and shall be tagged rather than forced.",
  },
  {
    id: "p-dist-flush", docId: "d-dist", section: "6.3 Unidirectional Flushing", page: 26,
    text: "Flush unidirectionally, working outward from the source so that cleaned main is never re-fouled by water drawn back through unflushed pipe. Maintain a minimum scouring velocity of 5 feet per second. Dechlorinate all discharge before it reaches a storm inlet or creek.",
  },
  {
    id: "p-sso-response", docId: "d-sso", section: "2.1 First Response", page: 6,
    text: "On report of an overflow, the first responder shall stop the discharge, contain what has already escaped, and estimate the volume released before beginning clean-up. Containment takes priority over clean-up: sandbag or plug the downstream inlet first. The state notification clock starts at the time of discovery, not the time of arrival.",
  },
  {
    id: "p-sso-wetweather", docId: "d-sso", section: "3.4 Wet-Weather Overflows", page: 19,
    text: "Where overflows recur at the same manhole during storms, the cause is inflow and infiltration in the tributary basin rather than a blockage at the structure itself. Smoke testing and manhole inspection in the contributing area will locate the defect; repeated jetting of the overflowing structure will not, and consumes the crew time that the survey needs.",
  },
  {
    id: "p-sso-volume", docId: "d-sso", section: "2.4 Volume Estimation", page: 11,
    text: "Estimate released volume by the duration method where the overflow rate can be observed, or by the area-depth method for a contained spill. Photograph the extent before clean-up begins. Any release reaching water in the state requires notification within 24 hours of discovery.",
  },
  {
    id: "p-safety-entry", docId: "d-safety", section: "3.1 Permit-Required Entry", page: 9,
    text: "A wet well, manhole, or vault is a permit-required confined space. Test the atmosphere before entry and continuously during occupancy, in the order oxygen, flammability, then toxicity. Acceptable entry conditions are 19.5 to 23.5 percent oxygen, below 10 percent of the lower explosive limit, and hydrogen sulphide below 10 parts per million. An attendant shall remain at the opening for the duration of the entry.",
  },
  {
    id: "p-safety-h2s", docId: "d-safety", section: "3.6 Hydrogen Sulphide", page: 17,
    text: "Hydrogen sulphide deadens the sense of smell at concentrations well below those that are dangerous. The absence of odour is never evidence of a safe atmosphere. Ventilate continuously during any entry into a structure on the collection system, including where a prior test read clear.",
  },
  {
    id: "p-meter-cal", docId: "d-meter", section: "5.3 Calibration Interval", page: 24,
    text: "Magnetic flow meters on district inlets shall be verified annually against a reference and fully calibrated every three years, or immediately following any event that breaks the pipe seal. A meter reading consistently against the demand model with no corresponding change in minimum night flow indicates a registration problem rather than a leak, and shall be scheduled for verification before a crew is dispatched to survey.",
  },
  {
    id: "p-meter-install", docId: "d-meter", section: "4.1 Straight Run Requirements", page: 15,
    text: "Provide a minimum of ten pipe diameters of straight run upstream and five downstream of the meter body. Where a bend, valve, or pump is closer than that, the velocity profile at the sensor is distorted and readings will be low at high flow and erratic at low flow. Meters installed on short runs shall be flagged in the asset record so their data is weighted accordingly.",
  },
  {
    id: "p-meter-mnf", docId: "d-meter", section: "7.2 Minimum Night Flow", page: 38,
    text: "Minimum night flow is measured between 02:00 and 04:00, when legitimate consumption is at its lowest and any remaining flow is dominated by leakage. Express it as a proportion of average daily flow. A sound district sits near a third; sustained readings above that indicate losses in the district and warrant an acoustic survey of the mains within it.",
  },
  {
    id: "p-asbuilt-submit", docId: "d-asbuilt", section: "2.2 Contractor Submission", page: 7,
    text: "Record drawings shall be submitted within 30 days of substantial completion. Every buried appurtenance requires two horizontal ties to permanent surface features. Depth of cover shall be recorded at every change in grade. Submissions lacking ties will be returned; a pipe that cannot be found is a pipe that will be struck.",
  },
  {
    id: "p-asbuilt-legacy", docId: "d-asbuilt", section: "4.1 Legacy Sheet Conversion", page: 19,
    text: "Sheets predating the digital record shall be scanned at not less than 400 dpi and georeferenced against the parcel base using a minimum of four control points. Where a diameter or material callout cannot be read with confidence, the attribute shall be recorded as unknown rather than inferred. An unknown attribute can be resolved by a field verification; a wrong one will be trusted until it fails.",
  },
  {
    id: "p-chem-cl2", docId: "d-chem", section: "6.2 Chlorine Residual", page: 31,
    text: "Maintain a detectable free chlorine residual throughout the distribution system, with a minimum of 0.2 milligrams per litre at the far point of each pressure zone. Loss of residual at a dead end indicates either excessive water age or a demand being exerted somewhere in the branch, and shall be investigated before it is simply flushed away.",
  },
  {
    id: "p-chem-ppe", docId: "d-chem", section: "3.1 Handling Precautions", page: 12,
    text: "Chemical feed rooms shall be ventilated and the atmosphere confirmed before entry. Never mix hypochlorite with an acid or with ammonia-bearing product. Emergency eyewash and shower shall be within ten seconds unobstructed travel of any point where chemical is handled, and shall be flow-tested weekly.",
  },
];

const DOC_BY_ID: Record<string, SourceDoc> = Object.fromEntries(SOURCE_DOCS.map((d) => [d.id, d]));

export function docFor(p: Passage): SourceDoc {
  return DOC_BY_ID[p.docId];
}

// ─── BM25 index ──────────────────────────────────────────────────────────────

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "i", "in", "is", "it",
  "of", "on", "or", "that", "the", "to", "was", "what", "when", "where", "which", "who", "will",
  "with", "do", "does", "did", "can", "should", "shall", "my", "me", "we", "our", "you", "your",
  "if", "then", "there", "this", "these", "those", "have", "has", "had", "not", "but", "so",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    // Crude suffix stripping so "pumps"/"pumping" reach "pump".
    .map((t) => t.replace(/(ing|ed|es|s)$/, "").replace(/^(.{2,})$/, "$1"));
}

interface IndexedPassage {
  passage: Passage;
  terms: string[];
  length: number;
  tf: Map<string, number>;
}

const INDEX: IndexedPassage[] = PASSAGES.map((p) => {
  // Section headings carry a lot of signal, so they are indexed alongside the
  // body — "shutdown sequence" should hit 4.2 even if the body words differ.
  const terms = tokenize(`${p.section} ${p.section} ${p.text}`);
  const tf = new Map<string, number>();
  for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + 1);
  return { passage: p, terms, length: terms.length, tf };
});

const AVG_LEN = INDEX.reduce((s, p) => s + p.length, 0) / Math.max(1, INDEX.length);

const DF = (() => {
  const df = new Map<string, number>();
  for (const p of INDEX) for (const t of new Set(p.terms)) df.set(t, (df.get(t) ?? 0) + 1);
  return df;
})();

const K1 = 1.4;
const B = 0.72;

export interface Hit {
  passage: Passage;
  doc: SourceDoc;
  score: number;
  /** Query terms this passage actually matched. */
  matched: string[];
}

/** Rank passages against a natural-language query. Real BM25, no model. */
export function retrieve(query: string, limit = 3): Hit[] {
  const qTerms = tokenize(query);
  if (!qTerms.length) return [];
  const N = INDEX.length;

  const scored = INDEX.map((p) => {
    let score = 0;
    const matched: string[] = [];
    for (const t of new Set(qTerms)) {
      const f = p.tf.get(t);
      if (!f) continue;
      matched.push(t);
      const df = DF.get(t) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * p.length) / AVG_LEN)));
    }
    return { passage: p.passage, doc: DOC_BY_ID[p.passage.docId], score, matched };
  });

  return scored
    .filter((h) => h.score > 0.8 && h.matched.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** The single most on-topic sentence of a passage, quoted verbatim. */
export function leadSentence(passage: Passage, query: string): string {
  const qTerms = new Set(tokenize(query));
  const sentences = passage.text.match(/[^.!?]+[.!?]+/g) ?? [passage.text];
  let best = sentences[0], bestScore = -1;
  for (const s of sentences) {
    const overlap = tokenize(s).filter((t) => qTerms.has(t)).length;
    if (overlap > bestScore) { bestScore = overlap; best = s; }
  }
  return best.trim();
}

export function corpusStats() {
  return {
    documents: SOURCE_DOCS.length,
    passages: PASSAGES.length,
    pages: SOURCE_DOCS.reduce((s, d) => s + d.pages, 0),
    scanned: SOURCE_DOCS.filter((d) => d.origin === "scanned").length,
  };
}

/** Starter prompts for the empty state. */
export const SUGGESTED_QUERIES = [
  "What is the emergency shutdown sequence for a lift station?",
  "What atmosphere readings are acceptable before entering a wet well?",
  "How is minimum night flow measured?",
  "Which meters are flagged right now?",
  "A manhole overflows every time it rains — what should we do?",
  "How slowly should I close a 16 inch valve?",
];
