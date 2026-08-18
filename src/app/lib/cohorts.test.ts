// Peer selection decides what the leak detector can see. These defend the two
// properties that make network distance the right metric: it respects hydraulic
// connectivity rather than straight-line proximity, and it never peers a meter
// with something on the other system.

import { describe, expect, it } from "vitest";
import {
  DEFAULT_COHORT_OPTIONS, cohortCoverage, neighboursOf, selectCohort,
} from "./cohorts";
import { METERS, METERS_BY_ID } from "./network";

const DISTRICTS = METERS.filter((m) => m.kind === "district");
const DISTRICT_IDS = DISTRICTS.map((m) => m.id);
const POTABLE_KINDS = new Set(["district", "distribution"]);

describe("network neighbours", () => {
  it("never returns the meter itself", () => {
    for (const m of METERS) {
      expect(neighboursOf(m.id).some((n) => n.meterId === m.id), m.id).toBe(false);
    }
  });

  it("returns peers nearest first", () => {
    for (const m of DISTRICTS) {
      const d = neighboursOf(m.id).map((n) => n.distanceMiles);
      for (let i = 1; i < d.length; i++) expect(d[i]).toBeGreaterThanOrEqual(d[i - 1]);
    }
  });

  it("never crosses between the potable and wastewater systems", () => {
    for (const m of METERS) {
      const onPotable = POTABLE_KINDS.has(m.kind);
      for (const n of neighboursOf(m.id)) {
        expect(POTABLE_KINDS.has(METERS_BY_ID[n.meterId].kind), `${m.id}→${n.meterId}`).toBe(onPotable);
      }
    }
  });

  it("measures along the network, never shorter than straight-line distance", () => {
    // Water does not travel through the ground between two mains, so network
    // distance can equal but never beat the crow-flies distance.
    for (const m of DISTRICTS.slice(0, 10)) {
      for (const n of neighboursOf(m.id).slice(0, 5)) {
        const peer = METERS_BY_ID[n.meterId];
        const dLat = (m.lat - peer.lat) * 69;
        const dLng = (m.lng - peer.lng) * 60;
        const straight = Math.sqrt(dLat * dLat + dLng * dLng);
        expect(n.distanceMiles + 0.01, `${m.id}→${n.meterId}`).toBeGreaterThanOrEqual(straight);
      }
    }
  });

  it("is deterministic", () => {
    const a = neighboursOf(DISTRICTS[0].id).map((n) => `${n.meterId}:${n.distanceMiles}`);
    const b = neighboursOf(DISTRICTS[0].id).map((n) => `${n.meterId}:${n.distanceMiles}`);
    expect(a).toEqual(b);
  });
});

describe("selectCohort", () => {
  it("returns the requested number of peers where the network allows", () => {
    const sel = selectCohort(DISTRICTS[0].id, DISTRICT_IDS);
    expect(sel.basis).toBe("spatial");
    expect(sel.peerIds).toHaveLength(DEFAULT_COHORT_OPTIONS.size);
  });

  it("excludes the meter from its own cohort", () => {
    for (const m of DISTRICTS) {
      expect(selectCohort(m.id, DISTRICT_IDS).peerIds).not.toContain(m.id);
    }
  });

  it("keeps every peer inside the radius", () => {
    for (const m of DISTRICTS) {
      const sel = selectCohort(m.id, DISTRICT_IDS);
      if (sel.basis !== "spatial") continue;
      expect(sel.spanMiles).toBeLessThanOrEqual(DEFAULT_COHORT_OPTIONS.radiusMiles);
    }
  });

  it("only peers with the same meter class when asked to", () => {
    const allIds = METERS.map((m) => m.id);
    for (const m of DISTRICTS.slice(0, 8)) {
      const sel = selectCohort(m.id, allIds, { ...DEFAULT_COHORT_OPTIONS, sameKindOnly: true });
      for (const id of sel.peerIds) {
        if (sel.basis === "spatial") expect(METERS_BY_ID[id].kind).toBe("district");
      }
    }
  });

  it("falls back to the class-wide group when the radius is too tight", () => {
    const sel = selectCohort(DISTRICTS[0].id, DISTRICT_IDS, {
      ...DEFAULT_COHORT_OPTIONS,
      radiusMiles: 0.01,
    });
    expect(sel.basis).toBe("class");
    expect(sel.peerIds.length).toBe(DISTRICT_IDS.length - 1);
  });

  it("falls back rather than returning a cohort too small to have a spread", () => {
    const sel = selectCohort(DISTRICTS[0].id, DISTRICT_IDS, {
      ...DEFAULT_COHORT_OPTIONS,
      size: 3,
      minSize: 6,
    });
    // Three peers cannot support a meaningful median absolute deviation.
    expect(sel.basis).toBe("class");
  });

  it("reports the fallback rather than hiding it", () => {
    // A score against a city-wide baseline means something different from one
    // against six neighbours; the operator has to be able to tell which.
    const sel = selectCohort(DISTRICTS[0].id, DISTRICT_IDS, {
      ...DEFAULT_COHORT_OPTIONS,
      radiusMiles: 0.01,
    });
    expect(sel.spanMiles).toBe(0);
  });
});

describe("coverage", () => {
  const coverage = cohortCoverage();
  const byKind = Object.fromEntries(coverage.map((c) => [c.kind, c]));

  it("supplies real neighbours for every meter LEAK-NET scores", () => {
    // If the network could not supply neighbours for the potable classes, the
    // trend correction would silently degrade to doing nothing.
    expect(byKind.district.fallback).toBe(0);
    expect(byKind.distribution.fallback).toBe(0);
  });

  it("keeps cohorts local relative to the service area", () => {
    // Austin is roughly 25 miles across; a cohort spanning most of that is not
    // a neighbourhood.
    expect(byKind.district.medianSpanMiles).toBeLessThan(12);
    expect(byKind.distribution.medianSpanMiles).toBeLessThan(12);
  });

  it("accounts for every meter in exactly one bucket", () => {
    for (const c of coverage) expect(c.spatial + c.fallback, c.kind).toBe(c.total);
  });

  it("falls back for lift stations, which are sparse by construction", () => {
    // They sit at low points on the sewer tree and are nowhere near each other.
    expect(byKind["lift-station"].spatial).toBe(0);
  });
});
