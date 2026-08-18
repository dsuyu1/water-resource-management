// A water balance that does not balance is worse than no water balance. These
// assert the accounting identities the IWA form is built on, plus the checks a
// reviewer would run before signing it.

import { describe, expect, it } from "vitest";
import {
  AWWA_DEFAULTS, DEFAULT_OBLIGATIONS, MAINS_MILES, SERVICE_CONNECTIONS,
  auditForPeriod, auditWarnings, buildSubmission, buildWaterAudit, iliBand,
  measuredAveragePressurePsi, obligationUrgency, pressureOpportunities,
  validityScore, verifySubmission,
} from "./compliance";
import { TODAY, systemHistory } from "./flow";
import { METERS_BY_ID } from "./network";
import { runDetectors, totalLeakLossGpd } from "./anomaly";

const history = systemHistory(TODAY, 365);
const audit = buildWaterAudit(history, { detectedLeakGpd: totalLeakLossGpd(TODAY) });

describe("the balance balances", () => {
  it("splits system input into authorised consumption and losses", () => {
    const sum = audit.authorisedConsumption + audit.waterLosses;
    expect(sum).toBeCloseTo(audit.systemInputVolume, 0);
  });

  it("splits losses into apparent and real", () => {
    expect(audit.apparentLosses + audit.realLosses).toBeCloseTo(audit.waterLosses, 0);
  });

  it("splits authorised consumption into its four lines", () => {
    const sum = audit.billedMetered + audit.billedUnmetered + audit.unbilledMetered + audit.unbilledUnmetered;
    expect(sum).toBeCloseTo(audit.authorisedConsumption, 0);
  });

  it("makes non-revenue water everything that is not billed", () => {
    expect(audit.revenueWater + audit.nonRevenueWater).toBeCloseTo(audit.systemInputVolume, 0);
  });

  it("never produces a negative component", () => {
    for (const [key, value] of Object.entries(audit)) {
      if (typeof value === "number") expect(value, key).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps detected losses within total real losses", () => {
    expect(audit.detectedRealLosses).toBeLessThanOrEqual(audit.realLosses);
    expect(audit.detectedRealLosses + audit.unlocatedRealLosses).toBeCloseTo(audit.realLosses, 0);
  });
});

describe("performance indicators", () => {
  it("computes UARL from the physical inputs", () => {
    // The AWWA form: (5.41·mains + 0.15·connections + 7.5·service line miles) × psi
    expect(MAINS_MILES).toBeGreaterThan(100);
    expect(SERVICE_CONNECTIONS).toBeGreaterThan(100_000);
    expect(audit.uarlGpd).toBeGreaterThan(0);
  });

  it("makes ILI the ratio of current to unavoidable real losses", () => {
    expect(audit.ili).toBeCloseTo(audit.carlGpd / audit.uarlGpd, 6);
  });

  it("lands the demo system in a plausible band", () => {
    // Below 1.0 is physically impossible; a large well-run utility sits low.
    expect(audit.ili).toBeGreaterThan(1);
    expect(audit.ili).toBeLessThan(8);
  });

  it("flags an impossible ILI rather than grading it", () => {
    expect(iliBand(0.6).tone).toBe("invalid");
    expect(iliBand(2).tone).toBe("good");
    expect(iliBand(6).tone).toBe("poor");
    expect(iliBand(12).tone).toBe("bad");
  });

  it("expresses losses per connection per day", () => {
    expect(audit.realLossesPerConnectionGpd).toBeCloseTo(audit.carlGpd / SERVICE_CONNECTIONS, 6);
  });
});

describe("data validity", () => {
  it("scores between 0 and 100", () => {
    expect(audit.validityScore).toBeGreaterThan(0);
    expect(audit.validityScore).toBeLessThanOrEqual(100);
  });

  it("scores a fully measured audit higher than a fully estimated one", () => {
    const measured = audit.inputs.map((i) => ({ ...i, grade: 10 as const }));
    const estimated = audit.inputs.map((i) => ({ ...i, grade: 2 as const }));
    expect(validityScore(measured)).toBeGreaterThan(validityScore(estimated));
    expect(validityScore(measured)).toBe(100);
  });

  it("grades every defaulted input as an estimate at best", () => {
    const defaults = audit.inputs.filter((i) => i.isDefault);
    expect(defaults.length).toBeGreaterThan(0);
    // The grade is the honest part: a number nobody measured cannot be graded
    // as measured, however convenient that would be for the headline score.
    for (const d of defaults) expect(d.grade, d.label).toBeLessThanOrEqual(6);
  });

  it("explains where every input came from", () => {
    for (const i of audit.inputs) expect(i.basis.length, i.label).toBeGreaterThan(10);
  });

  it("grades the metered inputs above the assumed ones", () => {
    const measured = audit.inputs.filter((i) => !i.isDefault);
    const assumed = audit.inputs.filter((i) => i.isDefault);
    const mean = (xs: typeof audit.inputs) => xs.reduce((s, i) => s + i.grade, 0) / xs.length;
    expect(mean(measured)).toBeGreaterThan(mean(assumed));
  });

  it("warns that most real losses are unlocated", () => {
    const warnings = auditWarnings(audit);
    expect(warnings.some((w) => w.message.includes("unlocated"))).toBe(true);
  });
});

describe("assumptions", () => {
  it("moves real losses when the apparent-loss assumptions move", () => {
    const heavier = buildWaterAudit(history, {
      assumptions: { ...AWWA_DEFAULTS, meterInaccuracyPct: 0.06 },
    });
    // Water lost is water lost: attributing more of it to bad customer meters
    // has to leave less of it as physical leakage.
    expect(heavier.apparentLosses).toBeGreaterThan(audit.apparentLosses);
    expect(heavier.realLosses).toBeLessThan(audit.realLosses);
  });

  it("still balances under changed assumptions", () => {
    const changed = buildWaterAudit(history, {
      assumptions: { ...AWWA_DEFAULTS, unbilledUnmeteredPct: 0.03 },
    });
    expect(changed.apparentLosses + changed.realLosses).toBeCloseTo(changed.waterLosses, 0);
  });
});

describe("measured pressure in the audit", () => {
  it("uses telemetry rather than the design nominal", () => {
    const measured = measuredAveragePressurePsi();
    expect(measured).toBeGreaterThan(40);
    expect(measured).toBeLessThan(105);
    expect(audit.averagePressurePsi).toBe(measured);
  });

  it("grades pressure as measured rather than assumed", () => {
    const input = audit.inputs.find((i) => i.key === "pressure")!;
    expect(input.isDefault).toBe(false);
    expect(input.grade).toBeGreaterThanOrEqual(7);
  });

  it("makes UARL proportional to pressure, which is why it had to be measured", () => {
    const higher = buildWaterAudit(history, { averagePressurePsi: audit.averagePressurePsi * 2 });
    expect(higher.uarlGpd).toBeCloseTo(audit.uarlGpd * 2, -3);
    // And a higher unavoidable minimum makes the same real losses look better.
    expect(higher.ili).toBeLessThan(audit.ili);
  });
});

describe("pressure management", () => {
  const leakByZone: Record<string, number> = {};
  for (const f of runDetectors(TODAY)) {
    if (f.detector !== "LEAK-NET") continue;
    leakByZone[METERS_BY_ID[f.meterId].zoneId] =
      (leakByZone[METERS_BY_ID[f.meterId].zoneId] ?? 0) + f.impactGpd;
  }
  const opportunities = pressureOpportunities(leakByZone);

  it("finds zones with headroom above the minimum service target", () => {
    expect(opportunities.length).toBeGreaterThan(0);
    for (const o of opportunities) expect(o.nightPsi).toBeGreaterThan(o.targetPsi);
  });

  it("never claims a saving larger than the leakage that exists", () => {
    for (const o of opportunities) {
      expect(o.savingGpd, o.zoneName).toBeLessThan(o.currentLeakGpd);
      expect(o.residualLeakGpd, o.zoneName).toBeGreaterThan(0);
    }
  });

  it("balances: what is saved plus what remains is what there was", () => {
    for (const o of opportunities) {
      expect(o.residualLeakGpd + o.savingGpd).toBeCloseTo(o.currentLeakGpd, -1);
    }
  });

  it("saves more where the pressure headroom is greater", () => {
    // Same leakage, more headroom, more recovered — the FAVAD curve.
    const flat: Record<string, number> = {};
    for (const z of Object.keys(leakByZone)) flat[z] = 500_000;
    const even = pressureOpportunities(flat);
    const sorted = [...even].sort((a, b) => b.nightPsi - a.nightPsi);
    expect(sorted[0].savingGpd).toBeGreaterThan(sorted[sorted.length - 1].savingGpd);
  });

  it("ranks by water recovered, worst first", () => {
    for (let i = 1; i < opportunities.length; i++) {
      expect(opportunities[i - 1].savingGpd).toBeGreaterThanOrEqual(opportunities[i].savingGpd);
    }
  });

  it("offers nothing where there is no leakage to shrink", () => {
    expect(pressureOpportunities({})).toEqual([]);
  });

  it("offers nothing when the target is above what the zones run at", () => {
    expect(pressureOpportunities(leakByZone, TODAY, 200)).toEqual([]);
  });
});

describe("obligations register", () => {
  const obligations = DEFAULT_OBLIGATIONS(new Date(2026, 7, 16));

  it("gives every obligation an owner, an authority and a basis", () => {
    for (const o of obligations) {
      expect(o.owner.length, o.code).toBeGreaterThan(0);
      expect(o.authority.length, o.code).toBeGreaterThan(0);
      expect(o.basis.length, o.code).toBeGreaterThan(0);
    }
  });

  it("uses unique ids and codes", () => {
    expect(new Set(obligations.map((o) => o.id)).size).toBe(obligations.length);
    expect(new Set(obligations.map((o) => o.code)).size).toBe(obligations.length);
  });

  it("only claims a generator for the return the app can actually produce", () => {
    const generated = obligations.filter((o) => o.generator);
    expect(generated).toHaveLength(1);
    expect(generated[0].code).toBe("WLA");
  });

  it("classifies urgency against the due date", () => {
    const now = new Date(2026, 7, 16);
    const overdue = { ...obligations[0], dueAt: new Date(2026, 6, 1), status: "in-progress" as const };
    const soon = { ...obligations[0], dueAt: new Date(2026, 7, 20), status: "in-progress" as const };
    const later = { ...obligations[0], dueAt: new Date(2027, 5, 1), status: "in-progress" as const };
    const filed = { ...obligations[0], dueAt: new Date(2026, 6, 1), status: "submitted" as const };

    expect(obligationUrgency(overdue, now)).toBe("overdue");
    expect(obligationUrgency(soon, now)).toBe("due-soon");
    expect(obligationUrgency(later, now)).toBe("scheduled");
    expect(obligationUrgency(filed, now)).toBe("done");
  });
});

describe("submissions", () => {
  const obligation = DEFAULT_OBLIGATIONS(new Date(2026, 7, 16))[0];
  const submission = buildSubmission({
    obligation, audit, generatedBy: "P. Nakamura", detectorVersion: "3.0.0+abcdef12",
  }, new Date(2026, 7, 16));

  it("freezes the headline figures", () => {
    expect(submission.figures.length).toBeGreaterThan(5);
    expect(submission.figures.some((f) => f.label.includes("Leakage Index"))).toBe(true);
  });

  it("records the detector version in force", () => {
    expect(submission.detectorVersion).toBe("3.0.0+abcdef12");
  });

  it("verifies against its own fingerprint", () => {
    expect(verifySubmission(submission)).toBe(true);
  });

  it("fails verification if a filed figure is altered", () => {
    const tampered = {
      ...submission,
      figures: submission.figures.map((f) =>
        f.label === "Infrastructure Leakage Index" ? { ...f, value: "1.00" } : f),
    };
    expect(verifySubmission(tampered)).toBe(false);
  });

  it("fingerprints two different periods differently", () => {
    const other = buildSubmission({
      obligation,
      audit: auditForPeriod(TODAY, 180),
      generatedBy: "P. Nakamura",
      detectorVersion: "3.0.0+abcdef12",
    }, new Date(2026, 7, 16));
    expect(other.hash).not.toBe(submission.hash);
  });
});
