// Isolation answers "who loses water while we fix this". The invariants below
// are the ones that make the answer trustworthy: closing nothing cuts nobody
// off, closing something never *restores* supply, and the customers reported
// out can never exceed the customers attributed to the network.

import { describe, expect, it } from "vitest";
import {
  VALVES, SOURCE_JUNCTIONS, attributedConnections, criticalMains, isolationFor,
  isolationStats, outageFor, valveProgramme, valvesForPipe,
} from "./isolation";
import { PIPES } from "./network";

const POTABLE = PIPES.filter((p) => p.kind === "potable");

describe("valve inventory", () => {
  it("puts a valve at each end of every potable main", () => {
    expect(VALVES).toHaveLength(POTABLE.length * 2);
    for (const p of POTABLE.slice(0, 50)) {
      expect(valvesForPipe(p.id), p.id).toHaveLength(2);
    }
  });

  it("never valves a gravity sewer", () => {
    const sewerIds = new Set(PIPES.filter((p) => p.kind === "wastewater").map((p) => p.id));
    expect(VALVES.some((v) => sewerIds.has(v.pipeId))).toBe(false);
  });

  it("finds at least one treatment plant to feed from", () => {
    expect(SOURCE_JUNCTIONS.length).toBeGreaterThan(0);
  });
});

describe("outage computation", () => {
  it("cuts nobody off when nothing is closed", () => {
    const outage = outageFor([]);
    expect(outage.customers).toBe(0);
    expect(outage.junctions).toEqual([]);
    expect(outage.lengthFt).toBe(0);
  });

  it("never reports more customers than the network is credited with", () => {
    const total = attributedConnections();
    for (const p of POTABLE.slice(0, 120)) {
      expect(outageFor([p.id]).customers, p.id).toBeLessThanOrEqual(total);
    }
  });

  it("grows monotonically as more mains are closed", () => {
    const critical = criticalMains(3);
    if (critical.length < 2) return;
    const [a, b] = critical;
    const both = outageFor([a.pipe.id, b.pipe.id]);
    expect(both.customers).toBeGreaterThanOrEqual(outageFor([a.pipe.id]).customers);
    expect(both.customers).toBeGreaterThanOrEqual(outageFor([b.pipe.id]).customers);
  });

  it("reports the closed length as the sum of the mains closed", () => {
    const [a, b] = POTABLE;
    expect(outageFor([a.id, b.id]).lengthFt).toBe(a.lengthFt + b.lengthFt);
  });
});

describe("isolation plans", () => {
  it("returns two valves for any potable main", () => {
    const plan = isolationFor(POTABLE[0].id);
    expect(plan).not.toBeNull();
    expect(plan!.valves).toHaveLength(2);
  });

  it("refuses to plan an isolation for a gravity sewer", () => {
    const sewer = PIPES.find((p) => p.kind === "wastewater");
    expect(sewer && isolationFor(sewer.id)).toBeNull();
  });

  it("returns null for an unknown pipe rather than throwing", () => {
    expect(isolationFor("NOT-A-PIPE")).toBeNull();
  });

  it("marks a redundant feed exactly when nobody loses supply", () => {
    for (const p of POTABLE.slice(0, 80)) {
      const plan = isolationFor(p.id)!;
      expect(plan.hasRedundantFeed, p.id).toBe(plan.customersAffected === 0);
    }
  });

  it("reports affected meters only inside the outage", () => {
    for (const row of criticalMains(5)) {
      const plan = isolationFor(row.pipe.id)!;
      const out = new Set(plan.outOfServiceJunctions);
      for (const m of plan.metersAffected) expect(out.has(m.junction)).toBe(true);
    }
  });
});

describe("criticality", () => {
  it("only lists mains that actually cut somebody off", () => {
    for (const row of criticalMains(50)) {
      expect(row.customersAffected, row.pipe.id).toBeGreaterThan(0);
    }
  });

  it("ranks worst first", () => {
    const rows = criticalMains(20);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].customersAffected).toBeGreaterThanOrEqual(rows[i].customersAffected);
    }
  });

  it("agrees with the headline statistics", () => {
    const stats = isolationStats();
    expect(criticalMains(Number.MAX_SAFE_INTEGER)).toHaveLength(stats.criticalMainsCount);
    expect(stats.worstCaseCustomers).toBe(criticalMains(1)[0]?.customersAffected ?? 0);
  });

  it("finds a looped grid mostly redundant, but not entirely", () => {
    const { redundancy } = isolationStats();
    // A distribution grid with no single points of failure would be suspicious;
    // one where most mains cut customers off would mean the loops are missing.
    expect(redundancy).toBeGreaterThan(0.5);
    expect(redundancy).toBeLessThan(1);
  });
});

describe("valve programme", () => {
  it("only lists valves that guard something", () => {
    for (const row of valveProgramme(30)) {
      expect(row.exposure, row.valve.id).toBeGreaterThan(0);
    }
  });

  it("ranks by exposure weighted by how overdue the valve is", () => {
    const rows = valveProgramme(20);
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1].exposure * Math.max(1, rows[i - 1].yearsSinceExercised);
      const here = rows[i].exposure * Math.max(1, rows[i].yearsSinceExercised);
      expect(prev).toBeGreaterThanOrEqual(here);
    }
  });
});

describe("connection attribution", () => {
  it("accounts for the potable meters' own connection counts", () => {
    // District plus distribution meters, per the network's rescaling targets.
    expect(attributedConnections()).toBeGreaterThan(200_000);
    expect(attributedConnections()).toBeLessThan(400_000);
  });
});
