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
`npm run typecheck` runs TypeScript with no emit, and `npm test` runs the Vitest suite
(254 tests over the detectors, peer cohorts, pressure, isolation, the water audit,
tenancy, RBAC, the audit chain, ingestion and routing).

Sign in with one of the demo accounts on the sign-in screen. **C. Boateng
(cboateng@apexleak.com)** is the interesting one — a contractor whose single account
reaches four utilities.

Every view has an address. Routing is hash-based — `#/alerts/AN-1041`,
`#/meters/DMA-CEN-01`, `#/compliance` — so a dispatcher can send a crew a link to a
ticket and it opens on that ticket, on any static host, with no rewrite rule. The date
being viewed and the queue filter ride along in the query string, so a shared link
reproduces what the sender was looking at.

## Tenancy, sign-in and roles

Waterline is multi-tenant. The structural idea, and the thing everything else follows
from:

> The organization somebody authenticates **against** is not the same thing as the sites
> they have access **to**.

Apex Leak Detection is an organization — it owns `apexleak.com`, and its technicians sign
in against Apex's own identity provider. Austin, McAllen, Houston and Dallas are *sites*.
An Apex technician holds a membership into each site they work, each carrying its own
role and zone scope.

The consequence: **role is a property of the membership, not of the person.** C. Boateng
is a Contractor at Austin (two zones) and a Systems Analyst at McAllen — same account,
different permissions, no second sign-in. Switching site is a scope change on the open
session, not a re-authentication. Anything that treats role as a session-level constant
is single-tenant by construction, which is what `rbac.ts` used to be.

It also forces one identity realm with tenancy modelled as data. A realm per customer
isolates better, but a user lives in exactly one realm, which makes the cross-site
contractor impossible to express at all.

**Sign-in is email-first** — home-realm discovery. You cannot know which identity
provider to send somebody to until you know who they work for, and the only thing they
can tell you before authenticating is their email domain. So: resolve the domain to an
organization, and let that organization's configuration decide what happens next.

| Organization | Domain | Sign-in |
|---|---|---|
| Austin Water | austinwater.gov | Entra ID, **required** — no password path offered |
| Houston Water | houstonwater.gov | Okta, optional |
| Apex Leak Detection | apexleak.com | Entra ID, optional |
| McAllen Public Utility | mcallenpu.gov | Password only |
| Dallas Water Utilities | dallaswater.gov | Password — SSO **blocked, domain unproven** |

That last row is the security one. A domain must be verified before SSO is enabled
against it, or claiming `austinwater.gov` during onboarding would be enough to intercept
every Austin Water sign-in. Dallas has claimed its domain and not proven it, so it falls
back to password however it is configured.

**Roles come from a mapping we own, not from the customer's directory.** Austin Water's
Entra tenant has no idea what a Waterline analyst is, and should not. It reports which of
*their* groups somebody belongs to; `resolveRole` maps that onto one of ours. Where no
mapping is configured, first sign-in provisions the least-privileged role and an
administrator at that utility promotes from there. In a live deployment the group keys
are Entra object GUIDs rather than display names — Entra emits group membership as object
ids, which catches everyone out exactly once.

Only Austin has a generated network. The other three sites are real in the tenancy
model — memberships, roles and permissions all live — and show an onboarding screen
rather than pretending to have telemetry. Sites are hard data boundaries: nothing from
one is reachable from another.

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

**Compliance** — the obligations register (what is due, to whom, when, who owns it), a
full IWA/AWWA M36 water audit, and frozen submission records. See below.

**Audit trail** — every change to tenant policy, access and detector tuning, hash-chained
so an edit, deletion or reorder is detectable. Admin and analyst roles only.

**Settings** — data residency (cloud / hybrid / on-premise / no retention), retention
period, encryption, detector tuning, the full role-permission matrix, and crews.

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
| **Pressure** | Measured night pressure — headroom above the service target is leakage |

> **Known gap.** The map actually rendered is `LeafletMapPanel`, and it currently
> implements only the **Risk** and **Pressure** encodings. The other three modes, the
> weather radar overlay and the leak search-area highlighting described below still live
> in `MapPanel.tsx`, which nothing renders any more. Either port them across or delete
> that file and trim this section — right now the paragraphs that follow describe a map
> the app does not draw.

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

Against the seeded scenario the detectors find **26 of 28 injected faults with no false
positives**. The two misses are a 6.9 GPM weep and a very low inflow coefficient — both
genuinely below what minimum-night-flow analysis can resolve, which is realistic. That
claim is not a README boast: `lib/anomaly.test.ts` asserts it against `FAULTS`, so a
regression in the demand model, the network or the weights fails the build.

### Peer baselines, and one result worth knowing

LEAK-NET scores a district's night flow against a peer baseline, and which peers you
pick decides what it can see. There are two baselines doing two different jobs, and the
split is deliberate.

**Level — city-wide.** How high is this district's night flow in absolute terms. This
uses the whole meter class and deliberately *not* the neighbours, because
**deterioration is spatially clustered**: mains laid in the same decade, from the same
material, in the same soil fail together. Measured on this network, a faulted district's
nearest ten peers are a median **50 % faulted against a 28 % base rate** — enough to drag
the local median above the meter being scored and hide it. A 69 GPM leak that reads 8.3σ
against the city-wide baseline reads **1.5σ** against its own neighbours and vanishes
below threshold. Switching the level baseline to spatial peers dropped detection from
26/28 to 20/28, losing leaks at 69, 57 and 50 GPM. Local baselines get contaminated by
exactly the thing they are meant to detect. `anomaly.test.ts` asserts this so the default
cannot be flipped back by accident.

**Trend — local.** How much has it moved lately, relative to its neighbourhood. Here
locality is the right instrument, because what contaminates the level does not
contaminate the *change*: chronic clustered leakage is already in everyone's baseline, so
it cancels out of the difference. What a regional demand shift does — irrigation, a
heatwave, a school term returning — is move a whole neighbourhood together, and
subtracting the neighbours' common movement removes it. A new leak moves one district and
not its neighbours, so it survives.

Against a simulated +6-point demand surge over half the service area, **18 of 18** clean
northern districts contributed spurious trend signal before the correction and **0** after
it, at no cost in detections. Peers are the nearest meters *along the pipe network*
(`lib/cohorts.ts`), not in a straight line — two meters either side of the Colorado River
are half a mile apart and hydraulically unrelated. Coverage is 100 % of both potable meter
classes, median cohort span ~7 miles against a 25-mile service area.

### Pressure

Leakage is pressure-driven — flow through a defect goes with pressure to the power N1,
near 1.15 for a mixed network — which makes pressure the strongest physical covariate
the system has, and the reason pressure management is a loss-reduction programme in its
own right.

The model builds it from the hydraulic grade line: zone nominal against ground
elevation, then demand pulls it down, since head loss rises with the square of flow.
That last part matters more than it sounds. **Pressure is highest in the small hours,
exactly when minimum night flow is measured** — so night leakage runs above the daily
rate for reasons that have nothing to do with a defect. Within a single leaking meter
the model reproduces FAVAD to 0.6 % (observed 1.258 against a predicted 1.266 across the
day); across meters, once fault size is divided out, loss per unit of defect correlates
0.93 with night pressure.

One thing worth knowing about the geometry: real pressure zones are *elevation bands* —
keeping delivered pressure inside a workable range is the entire reason a utility draws
them. These zones are assigned geographically, so taken literally, elevation would swing
pressure by 80 psi across a single zone and put meters at 3 psi. `ELEVATION_PASSTHROUGH`
damps the raw head to the residual a real system's PRVs and boosters would leave,
holding the network in a 45–96 psi envelope.

**Pressure normalisation made no measurable difference to detection** — 26/28 with zero
false positives either way, same misses. It is kept because it changes what the score
*means*: excess above the peer baseline is restated at a reference pressure, so two
districts are ranked on defect size rather than on operating point. It is applied to the
excess rather than the whole night ratio, since the consumption underneath is not
pressure-dependent.

Pressure is surfaced in three places: the meter register carries a **Night psi** column
and the detail pane a night/average/minimum tile, the map has a **Pressure** encoding
that shades meters across the band from the minimum service target to the top of the
envelope (sewer meters grey out rather than reading zero), and the CSV export gains both
figures.

What it does unlock is real. **Pressure management** (Compliance → Water audit) ranks
zones by the water a pressure reduction would recover: **0.91 MGD across six zones with
no repair work at all**, effective the day the valve is adjusted. The measured average
also replaces the design nominal in the audit's UARL term — 67 psi against a 72 psi
nominal, which moved ILI from 1.65 to 1.77 and lifted that input's data grade from 5 to
7. Auditing at an assumed pressure was flattering the result.

Every threshold and weight lives in `lib/detectorConfig.ts`, not in the arithmetic.
Administrators retune from Settings, and the config is fingerprinted — any edit bumps
the version automatically, and that version is stamped onto every finding. "Why did this
alert fire eighteen months ago" stays answerable after the tuning has moved on, which is
both a multi-tenancy requirement and a compliance one.

## Valve isolation

The leak search area says where to look. `lib/isolation.ts` answers what comes next:
**what do I have to shut, and who loses water while I do it.** Selecting a ticket shows
the valves to close, the length of main going out of service, and whether anybody
actually loses supply.

Most of the time nobody does — the grid feeds round the closure, and the repair can be
scheduled in normal hours. Where it can't, that main is a single point of failure. Across
the demo network 96.8% of mains have a redundant feed; the 25 that don't are ranked by
customers cut off, worst first at 2,109 connections. That list is what justifies a
looping project, and the valve exercising programme is ranked by the same exposure
weighted by how overdue each valve is — rather than the geographic sweep most utilities
actually run.

A note on resolution, because it changes what the model can honestly claim: the lattice
puts one pipe at about 4,500 ft, already longer than a real isolation segment. Modelling
valves *within* a pipe would be inventing detail the geometry cannot carry, so the model
is one segment per main with a valve at each end. The valuable half survives intact —
"who is cut off" is a pure connectivity question and is answered exactly. Swapping in a
real GIS valve layer means replacing `buildValves()`; `outageFor()` already takes an
arbitrary closure set. There is no hydraulic solve, so it says nothing about pressure at
the connections still standing.

## Compliance

The overview's water balance is a headline. A regulator wants the return, and
`lib/compliance.ts` produces it.

**The audit** is a real IWA/AWWA M36 balance with the components separated — billed and
unbilled, metered and unmetered, apparent losses split into unauthorised consumption,
customer meter under-registration and data handling error, with real losses as the
remainder. Non-revenue water as a percentage is a famously poor comparator because it
moves with consumption, so the headline indicator is the **Infrastructure Leakage
Index**: current annual real losses over the unavoidable minimum for a system of this
size, pressure and connection count. The demo system lands at ILI 1.65 on a 65/100 data
validity score.

That validity score is the honest part. AWWA grades every input by how well it is known,
and six of eleven inputs here are AWWA defaults rather than measured values — so the app
says so, prominently, rather than presenting a confident number built on assumptions. An
ILI below 1.0 is flagged as impossible rather than graded, because it means the
production metering or the billed volume is wrong.

The audit also reports what the detectors have actually **located**: 36% of estimated
real losses, with the rest unlocated. That gap is not measurement error, it is survey
backlog — and it is the argument for the next tranche of acoustic work.

**Submissions** freeze the figures as generated, fingerprinted alongside the detector
config version in force, so a filed number can be proved unchanged later.

The obligations register is the shape a US retail utility of this size carries — water
loss audit, CCR, DMR, SSO notification, lead service line inventory, monthly water use,
conservation plan. Which agency receives which filing varies by state, and Texas splits
these between TWDB and TCEQ. The UI says as much on the register itself: confirm the set
and the deadlines with the utility's own compliance officer before relying on them.

## Demo data — read this before showing it to anyone

Everything is synthetic and generated deterministically from fixed seeds. Operational
state (triage, jobs, uploads, the audit log) now persists to localStorage, so a reload
keeps a shift's work rather than returning to the seeded scenario — Settings has a reset
that puts it back. Everything else regenerates identically every time:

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
- `lib/isolation.ts` — valves, outage computation, critical mains, valve programme.
- `lib/compliance.ts` — the water audit, obligations register and submissions.
- `lib/audit.ts` — the hash-chained tenant audit trail.
- `lib/detectorConfig.ts` — every detector threshold and weight, fingerprinted.
- `lib/tenancy.ts` — organizations, sites, memberships, domain resolution, role mapping.
- `lib/auth.ts` — home-realm discovery and the session.
- `lib/cohorts.ts` — network-distance peer selection for the trend correction.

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

**Sign-in is half real.** The discovery logic genuinely executes: domain resolution, the
verification gate, the SSO-required policy and the group-claim role mapping are the code
that would run in production, and they are covered by tests. What is simulated is the leg
that leaves the browser — no identity provider is contacted, no token is issued, and no
credential is verified. Every screen in the flow says so.

Wiring it up for real means an OIDC client against Keycloak (or Entra directly), with
Keycloak Organizations covering the domain-to-IdP routing this implements by hand. The
piece that does **not** come for free is enforcement: authentication would be real, but
every authorization check still runs in the browser until there is a server to move it
to. A real login screen in front of advisory checks is arguably worse than an honest
demo, because it looks like security.

**The audit trail is written client-side**, which means the application is currently the
custodian of its own audit record. The hash chain is real and `verifyChain` genuinely
detects edits, deletions and reordering, but a log the app can rewrite is a demonstration
of the shape, not evidence. In a real deployment these entries are written server-side in
the same transaction as the change they describe. The same is true of `lib/rbac.ts`: the
checks keep the UI honest and nothing more.

## Swapping in real data

Each layer is isolated behind a small interface:

| Replace | With | Keep the shape of |
|---|---|---|
| `lib/network.ts` | GIS / Esri feature service import | `Junction`, `Pipe`, `Meter` |
| `lib/flow.ts` | SCADA historian or AMI client | `MeterHour`, `MeterDay`, `SystemDay` |
| `lib/anomaly.ts` | real model inference | `Finding` |
| `lib/isolation.ts` `buildValves()` | GIS valve layer | `Valve`, and `outageFor(closedPipeIds)` |
| `lib/persist.ts` | API client | `loadState` / `saveState` |
| `lib/auth.ts` | Keycloak / OIDC client | `Session`, `discover()`, `signIn()` |
| `lib/tenancy.ts` seed data | your own org/site/membership store | `Organization`, `Site`, `Membership` |
| `lib/audit.ts` | server-side append-only log | `AuditEvent` and its chain |
| `state/AppState.tsx` | API-backed store | the `useApp()` surface |

Role checks in `lib/rbac.ts` keep the UI honest; in a real deployment the same checks
belong on the server. So does the audit log.

## Accessibility

Table rows are keyboard-reachable and activate on Enter or Space, sortable headers are
real buttons carrying `aria-sort`, dialogs trap focus and restore it on close, focus is
visible throughout, and there is a skip link to main content. This matters here because
the buyer is a municipal utility, where a conformance requirement usually arrives with
the RFP rather than after it. Severity still leans on colour in the map; that is the
remaining known gap.

## Project layout

```
src/app/
  lib/          data model, detectors, isolation, compliance, audit (no React)
  components/   design-system primitives, header, map, analytics panel
  views/        Overview, Alerts, Meters, Ingest, Compliance, Audit,
                Directory, Settings, Profile
  state/        store for role, alerts, jobs, audit, preferences
src/styles/     theme tokens and fonts, unchanged from the import
src/imports/    Figma-exported SVG geometry (brand mark)
```

Tests sit beside the module they cover, as `*.test.ts`.

The product name lives in one place — `BRAND` in `src/app/lib/format.ts`.
