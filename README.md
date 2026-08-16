# Waterline — Water Resource Management

A dashboard for municipal water utilities: flow-meter anomaly detection, leak and
stormwater-inflow triage, and pipe-network digitization. Demoed against the City of
Austin service area.

Built on the visual language of the imported Climate Dashboard (Figma Make export) —
same typography, keylines, halftone map treatment and chrome. Only the subject matter
changed.

## Running it

```bash
npm install
```

```bash
npm run dev
```

Then open the URL Vite prints. `npm run build` produces a static bundle in `dist/`,
`npm run typecheck` runs TypeScript with no emit.

## What's in it

**Overview** — the map plus an analytics panel. The map draws the Austin service area
with its water mains, gravity sewers, flow meters and treatment plants, and encodes
data onto that network (see below). Layer toggles, pan, zoom, and a timeline you can
scrub back through. The panel carries system status, detector scores, an alert pie
chart, water balance, rainfall vs. inflow, the night-flow profile, a pressure-zone
matrix and asset inventory. Panels can be shown or hidden per user via **Customise**.

**Alerts** — triage queue. Detector findings and customer-reported issues in one list,
with severity, SLA countdown, crew assignment, work-order numbers and an activity
trail. Every finding shows the features that produced its score. Tickets move
New → Triaged → Assigned → In Progress → Resolved, or get dismissed as false positives.

**Meters** — the register of all 92 monitored points, with a detail pane showing night
ratio over time against the peer cohort and the detectors' reasoning.

**Ingest** — connected sources with health and throughput, real CSV/TSV flow-log upload
(parsed, column-mapped and validated in the browser), and the as-built digitization
queue.

**Settings** — data residency (cloud / hybrid / on-premise / no retention), retention
period, encryption, the full role-permission matrix, and crews.

**Operator assistant** — floating button, available from every view. Answers procedure
questions out of an indexed manual corpus, and questions about the live system out of
the same data the dashboard draws. See below for what is and isn't real about it.

## How the map encodes data

The imported dashboard interpolated a halftone field across the map, which is right
for pollen — an atmospheric quantity genuinely exists everywhere and diffuses, so
interpolating between sensors means something. A distribution system holds no water
outside its own mains, so the same encoding here would claim leak risk in a park with
no pipe under it, and would bury the asset the product is about. Every mode now paints
onto pipe segments or onto real district boundaries:

| Mode | Encodes |
|---|---|
| **Risk** | Per-segment failure risk on the severity ramp — colour and weight |
| **Flow** | Line weight follows carried flow; trunks read heavy, branches taper |
| **Age** | Installation year per segment |
| **Districts** | Pressure zones shaded by worst night-flow excess |

A **Weather radar** layer overlays storm cells on the same canvas, with an hour
scrubber. Rainfall is spatially modelled (`lib/weather.ts`): cells enter from the
west and track east, and the inflow response at each meter reads the rain falling on
*that basin* rather than a city average. Drag the hour and the collectors under the
cell swell about two hours behind it, then recede over the following days as
infiltration drains. That correlation is the point — it is the thing you would
otherwise be cross-referencing between a weather tool and a metering tool.

Selecting a meter highlights its **leak search area**: the subnetwork it feeds, bounded
by the next metered junction downstream, with everything else dimmed. That is the honest
answer to "where is the leak" — not a point, but the length of main the loss has to be
hiding in, which is the crew's actual survey scope. A DMA district runs about 4 miles at
the median; a sewer basin about 16.

Segment risk (`lib/assetRisk.ts`) is the standard likelihood × consequence framing:
material fragility, age against expected service life, diameter and operating pressure
on one side; carried flow, bore and customers served on the other. It reproduces the
ordering a utility would expect — cast iron 6.8 mean, asbestos cement 6.0, concrete 5.3,
ductile iron 3.6, PVC 2.6, HDPE 2.4 — and the top renewal candidates come out as
large-bore 1930s–50s cast iron trunk mains.

## Anomaly detection

Two detectors do the work described in the brief, plus a data-quality screen:

- **LEAK-NET** — minimum-night-flow analysis on the potable side. A leak runs at a
  constant rate around the clock, so it lifts the 03:00 trough far more than it lifts
  the daily average. Each district's night ratio is compared against its peer cohort
  using a median/MAD robust z-score, then blended with estimated volume, persistence,
  trend and an asset-age prior.
- **INFLOW-RDII** — rainfall-derived inflow and infiltration on the wastewater side.
  Correlates wet-weather flow against rainfall depth to size how much stormwater is
  entering the sanitary system through cracked joints and illicit connections. Reports
  a response coefficient and a wet-weather peaking factor.
- **SENSOR-QA** — flatline and drift screening, so a lying meter is reported as a lying
  meter instead of manufacturing a phantom leak.

Against the seeded scenario the detectors currently find 25 of 28 injected faults with
no false positives; the three misses are all sub-20 GPM weeps, which is realistic.

## Demo data — read this before showing it to anyone

Everything is synthetic and generated deterministically from fixed seeds, so the
dashboard looks identical on every reload:

- `lib/austin.ts` — service-area boundary, waterways, terrain, pressure zones,
  treatment plants. The boundary is a hand-simplified approximation of Austin's city
  limits, not a survey source.
- `lib/network.ts` — 476 junctions, 1,254 pipes (~1,120 miles) and 92 meters, generated
  by clipping a jittered lattice to the boundary and growing shortest-path trees from
  the treatment plants. Diameters taper with downstream junction count. The trees also
  give the map its hydraulic direction, which is what makes leak search areas possible.
- `lib/assetRisk.ts` — per-segment failure risk, likelihood × consequence.
- `lib/flow.ts` — hourly telemetry as a pure function of (meter, timestamp): base
  demand → diurnal profile → weekday and seasonal factors → noise → injected fault.
  Also the rainfall model (~35 in/yr, Austin's seasonal shape). Wet-weather response
  has both halves of RDII: fast inflow riding the storm and slow infiltration draining
  for days behind it, which is what puts peaking factors in the real 3–6× range.
- `lib/weather.ts` — storm cells tracking across the service area, normalised so the
  field's area-average still matches the daily depth.
- `lib/knowledge.ts` — the manual corpus and its BM25 index.
- `lib/anomaly.ts` — the detectors. They read only the meter history, never the injected
  ground truth, which is why they miss the small stuff.

**The detectors are deterministic statistical models, not trained ML.** They compute
real statistics over the synthetic telemetry — the reasoning shown in the UI is the
reasoning that produced the score — but no model was fitted or trained.

**The operator assistant does real retrieval and no generation.** `lib/knowledge.ts`
builds an Okapi BM25 index over 20 passages from 7 procedure manuals, and queries are
genuinely scored against it — off-topic questions return nothing rather than inventing
an answer. What it never does is write prose: passages come back verbatim with their
citation (document, revision, section, page). That is deliberate. An operator mid-
shutdown needs the manual's words, and fabricated procedure text in front of people who
know the real procedure is worse than no answer. Wiring a model in later means
generating over `retrieve()` output — the retrieval half, which is the part that has to
run inside the customer's perimeter, already works. Questions about current system state
are routed separately and computed from live data.

**The as-built digitization pipeline is simulated.** It runs the real stage machine,
timings and review workflow, and produces candidate segments near existing network
geometry, but it does no computer vision on the uploaded file. This is called out in
the UI. The CSV flow-log upload, by contrast, is genuine: drop a real flow log in and it
will be parsed, mapped and validated.

## Swapping in real data

Each layer is isolated behind a small interface:

| Replace | With | Keep the shape of |
|---|---|---|
| `lib/network.ts` | GIS / Esri feature service import | `Junction`, `Pipe`, `Meter` |
| `lib/flow.ts` | SCADA historian or AMI client | `MeterHour`, `MeterDay`, `SystemDay` |
| `lib/anomaly.ts` | real model inference | `Finding` |
| `state/AppState.tsx` | API-backed store | the `useApp()` surface |

Role checks in `lib/rbac.ts` keep the UI honest; in a real deployment the same checks
belong on the server.

## Project layout

```
src/app/
  lib/          data model and detectors (no React)
  components/   design-system primitives, header, map, analytics panel
  views/        Overview, Alerts, Meters, Ingest, Settings
  state/        in-memory store for role, alerts, jobs, preferences
src/styles/     theme tokens and fonts, unchanged from the import
src/imports/    Figma-exported SVG geometry (brand mark)
```

The product name lives in one place — `BRAND` in `src/app/lib/format.ts`.
