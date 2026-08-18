// The detectors are pure functions over a fixed seed, so their accuracy against
// the injected ground truth is a fact that can be asserted rather than a claim
// in a README. flow.ts holds FAULTS; anomaly.ts is never allowed to read it.
//
// If a change to the demand model, the network, or the detector weights moves
// these numbers, that is exactly what this file exists to catch.

import { describe, expect, it } from "vitest";
import { FAULTS, TODAY, baseGpm } from "./flow";
import { METERS, METERS_BY_ID } from "./network";
import {
  buildCohortsFrom, clearFindingsCache, cohortRatios, meterTrends, runDetectors,
} from "./anomaly";
import { selectCohort } from "./cohorts";
import { DEFAULT_DETECTOR_CONFIG, configVersion } from "./detectorConfig";

/** Faults the detectors are expected to catch, and the ones they miss. */
function evaluate() {
  const findings = runDetectors(TODAY);
  const flagged = new Set(findings.map((f) => f.meterId));
  const faulted = new Set(FAULTS.map((f) => f.meterId));

  const caught = FAULTS.filter((f) => flagged.has(f.meterId));
  const missed = FAULTS.filter((f) => !flagged.has(f.meterId));
  const falsePositives = findings.filter((f) => !faulted.has(f.meterId));

  return { findings, caught, missed, falsePositives };
}

describe("detector accuracy against injected faults", () => {
  it("has 28 injected faults to find", () => {
    expect(FAULTS).toHaveLength(28);
  });

  it("catches at least 25 of them", () => {
    const { caught } = evaluate();
    expect(caught.length).toBeGreaterThanOrEqual(25);
  });

  it("raises no false positives", () => {
    const { falsePositives } = evaluate();
    // Named so a regression reports *which* meter went wrong, not just a count.
    expect(falsePositives.map((f) => `${f.meterId}/${f.detector}`)).toEqual([]);
  });

  it("only ever misses small losses", () => {
    const { missed } = evaluate();
    const missedLeaks = missed.filter((f) => f.kind === "leak" || f.kind === "burst");
    // A miss is acceptable when the loss is genuinely below what minimum-night-
    // flow analysis can resolve. A large one being missed is a real regression.
    for (const f of missedLeaks) {
      expect(f.magnitude, `${f.meterId} missed at ${f.magnitude} GPM`).toBeLessThan(25);
    }
  });

  it("routes each fault class to the right detector", () => {
    const { findings } = evaluate();
    const byMeter = new Map(findings.map((f) => [f.meterId, f]));

    for (const fault of FAULTS) {
      const finding = byMeter.get(fault.meterId);
      if (!finding) continue;
      // Sensor faults take priority everywhere: a lying meter is reported as a
      // lying meter rather than being run through the hydraulic detectors.
      if (fault.kind === "sensor-stuck" || fault.kind === "sensor-drift") {
        expect(finding.detector, `${fault.meterId} (${fault.kind})`).toBe("SENSOR-QA");
      } else if (fault.kind === "excess-inflow") {
        expect(["INFLOW-RDII", "SENSOR-QA"]).toContain(finding.detector);
      } else {
        expect(["LEAK-NET", "SENSOR-QA"]).toContain(finding.detector);
      }
    }
  });

  it("scores bigger losses higher than smaller ones", () => {
    const { findings } = evaluate();
    const leaks = findings.filter((f) => f.detector === "LEAK-NET" && f.impactGpd > 0);
    expect(leaks.length).toBeGreaterThan(3);

    const sorted = [...leaks].sort((a, b) => b.impactGpd - a.impactGpd);
    const biggest = sorted[0];
    const smallest = sorted[sorted.length - 1];
    expect(biggest.score).toBeGreaterThan(smallest.score);
  });
});

describe("findings are explainable", () => {
  it("gives every finding at least one weighted feature", () => {
    const { findings } = evaluate();
    for (const f of findings) {
      expect(f.features.length, f.meterId).toBeGreaterThan(0);
      for (const feature of f.features) {
        expect(feature.weight).toBeGreaterThanOrEqual(0);
        expect(feature.weight).toBeLessThanOrEqual(1);
      }
    }
  });

  it("stamps the config version that produced the score", () => {
    const { findings } = evaluate();
    const expected = configVersion(DEFAULT_DETECTOR_CONFIG);
    for (const f of findings) expect(f.configVersion).toBe(expected);
  });

  it("keeps scores and confidence inside their declared ranges", () => {
    const { findings } = evaluate();
    for (const f of findings) {
      expect(f.score).toBeGreaterThanOrEqual(0);
      expect(f.score).toBeLessThanOrEqual(10);
      expect(f.confidence).toBeGreaterThan(0);
      expect(f.confidence).toBeLessThanOrEqual(1);
    }
  });
});

describe("determinism and tuning", () => {
  it("returns identical results across runs", () => {
    clearFindingsCache();
    const first = runDetectors(TODAY);
    clearFindingsCache();
    const second = runDetectors(TODAY);
    expect(second.map((f) => [f.meterId, f.score])).toEqual(first.map((f) => [f.meterId, f.score]));
  });

  it("finds strictly more when the leak threshold is loosened", () => {
    const strict = runDetectors(TODAY, {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: { ...DEFAULT_DETECTOR_CONFIG.leak, minZ: 4 },
    });
    const loose = runDetectors(TODAY, {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: { ...DEFAULT_DETECTOR_CONFIG.leak, minZ: 1 },
    });
    const strictLeaks = strict.filter((f) => f.detector === "LEAK-NET").length;
    const looseLeaks = loose.filter((f) => f.detector === "LEAK-NET").length;
    expect(looseLeaks).toBeGreaterThan(strictLeaks);
  });

  it("does not serve a cached result from a different config", () => {
    const a = runDetectors(TODAY, DEFAULT_DETECTOR_CONFIG);
    const b = runDetectors(TODAY, {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: { ...DEFAULT_DETECTOR_CONFIG.leak, minZ: 5.5 },
    });
    expect(b.length).not.toBe(a.length);
  });
});

describe("regional demand shifts", () => {
  const cfg = DEFAULT_DETECTOR_CONFIG.leak;
  const ratios = cohortRatios(TODAY, cfg);
  const trends = meterTrends(TODAY, cfg);
  const faulted = new Set(FAULTS.map((f) => f.meterId));

  const districts = METERS.filter((m) => m.kind === "district" || m.kind === "distribution");
  const midLat = [...districts.map((m) => m.lat)].sort((a, b) => a - b)[districts.length >> 1];
  const northern = districts.filter((m) => m.lat >= midLat);

  /** A surge over half the city — irrigation, a heatwave, a school term. */
  const BUMP = 0.06;
  const shifted: Record<string, number> = { ...trends };
  for (const m of northern) shifted[m.id] = (trends[m.id] ?? 0) + BUMP;

  const cohorts = buildCohortsFrom(ratios, shifted, cfg);
  const cleanNorthern = northern.filter((m) => !faulted.has(m.id));
  const corrected = (id: string) => shifted[id] - cohorts[id].peerTrend;

  it("has clean northern districts to reason about", () => {
    expect(cleanNorthern.length).toBeGreaterThan(10);
  });

  it("cancels a shift that moved a whole region", () => {
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const before = mean(cleanNorthern.map((m) => shifted[m.id]));
    const after = mean(cleanNorthern.map((m) => corrected(m.id)));
    expect(before).toBeGreaterThan(BUMP * 0.8);
    // Whatever the neighbourhood did in common is removed.
    expect(Math.abs(after)).toBeLessThan(BUMP * 0.15);
  });

  it("stops the shift contributing to any clean district's score", () => {
    const threshold = cfg.trendSpan / 2;
    const before = cleanNorthern.filter((m) => shifted[m.id] > threshold).length;
    const after = cleanNorthern.filter((m) => corrected(m.id) > threshold).length;
    expect(before).toBe(cleanNorthern.length);
    expect(after).toBe(0);
  });

  it("leaves a leak visible when only one district moves", () => {
    // The same machinery must not swallow a genuine single-district rise.
    const victim = districts.find((m) => !faulted.has(m.id) && cohorts[m.id].peerTrendCount > 0)!;
    const oneMoved: Record<string, number> = { ...trends, [victim.id]: (trends[victim.id] ?? 0) + BUMP };
    const c = buildCohortsFrom(ratios, oneMoved, cfg);
    expect(oneMoved[victim.id] - c[victim.id].peerTrend).toBeGreaterThan(BUMP * 0.7);
  });

  it("does nothing when the correction is switched off", () => {
    const off = buildCohortsFrom(ratios, shifted, { ...cfg, peerTrendCorrection: false });
    for (const m of cleanNorthern) expect(off[m.id].peerTrend).toBe(0);
  });

  it("costs no detections", () => {
    const on = runDetectors(TODAY, DEFAULT_DETECTOR_CONFIG);
    const off = runDetectors(TODAY, {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: { ...cfg, peerTrendCorrection: false },
    });
    const found = (fs: typeof on) => new Set(fs.map((f) => f.meterId));
    const caught = (fs: typeof on) => FAULTS.filter((f) => found(fs).has(f.meterId)).length;
    expect(caught(on)).toBeGreaterThanOrEqual(caught(off));
  });
});

describe("why the level baseline is city-wide", () => {
  // Documents a measured result, and guards the default against being flipped.
  //
  // Pipe deterioration is spatially clustered — same decade, same material,
  // same soil — so a leaking district's neighbours are disproportionately
  // leaking too, and a local median rises above the meter it is meant to score.
  it("finds neighbourhoods far more faulted than the base rate", () => {
    const faulted = new Set(
      FAULTS.filter((f) => f.kind === "leak" || f.kind === "burst").map((f) => f.meterId),
    );
    const districts = METERS.filter((m) => m.kind === "district" || m.kind === "distribution");
    const ids = districts.map((m) => m.id);
    const baseRate = [...faulted].filter((id) => ids.includes(id)).length / districts.length;

    const shares = districts
      .filter((m) => faulted.has(m.id))
      .map((m) => {
        const peers = selectCohort(m.id, ids).peerIds;
        return peers.filter((id) => faulted.has(id)).length / peers.length;
      })
      .sort((a, b) => a - b);

    const medianShare = shares[shares.length >> 1];
    expect(medianShare).toBeGreaterThan(baseRate * 1.5);
  });

  it("detects fewer faults with a spatial level baseline than a city-wide one", () => {
    const classCfg = DEFAULT_DETECTOR_CONFIG;
    const spatialCfg = {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: { ...DEFAULT_DETECTOR_CONFIG.leak, cohortMode: "spatial" as const },
    };
    const caught = (cfg: typeof classCfg) => {
      const flagged = new Set(runDetectors(TODAY, cfg).map((f) => f.meterId));
      return FAULTS.filter((f) => flagged.has(f.meterId)).length;
    };
    expect(caught(spatialCfg)).toBeLessThan(caught(classCfg));
  });
});

describe("impact estimates", () => {
  it("keeps estimated loss below the district's own throughput", () => {
    const findings = runDetectors(TODAY).filter((f) => f.detector === "LEAK-NET");
    for (const f of findings) {
      const meter = METERS_BY_ID[f.meterId];
      const throughputGpd = baseGpm(meter) * 1440;
      // A district cannot be losing more than it carries.
      expect(f.impactGpd, f.meterId).toBeLessThanOrEqual(throughputGpd);
    }
  });
});
