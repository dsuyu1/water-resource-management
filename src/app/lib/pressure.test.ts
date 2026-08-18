// Pressure is the strongest physical covariate for leakage, and the whole
// reason pressure management works as a loss-reduction programme. These defend
// the physics: leak flow follows pressure to the N1 power, pressure peaks when
// demand is lowest, and a burst pulls its own main down.

import { describe, expect, it } from "vitest";
import {
  FAULTS, LEAK_EXPONENT_N1, REFERENCE_PSI, TODAY, faultFor,
  leakageAfterPressureChange, meterDay, meterHours, normaliseToReferencePressure, staticPsi,
} from "./flow";
import { METERS, METERS_BY_ID } from "./network";

const POTABLE = METERS.filter((m) => m.kind === "district" || m.kind === "distribution");
const SEWER = METERS.filter((m) => m.kind === "wastewater" || m.kind === "lift-station");

describe("the pressure model", () => {
  it("holds every meter inside a workable operating envelope", () => {
    // A distribution system that reads 3 psi somewhere is not a distribution
    // system. Real utilities draw pressure zones as elevation bands precisely
    // to keep delivered pressure inside a band like this.
    for (const m of POTABLE) {
      const psi = staticPsi(m);
      expect(psi, m.tag).toBeGreaterThanOrEqual(38);
      expect(psi, m.tag).toBeLessThanOrEqual(105);
    }
  });

  it("reports no pressure on the wastewater side", () => {
    for (const m of SEWER.slice(0, 6)) {
      const day = meterDay(m.id, TODAY);
      expect(day.avgPsi, m.tag).toBe(0);
      expect(day.nightPsi, m.tag).toBe(0);
    }
  });

  it("peaks at night, when demand has stopped pulling the mains down", () => {
    // This is why minimum night flow is the sensitive window: the loss is
    // steady while consumption collapses, and rising night pressure makes the
    // loss larger still.
    for (const m of POTABLE) {
      const day = meterDay(m.id, TODAY);
      expect(day.nightPsi, m.tag).toBeGreaterThan(day.avgPsi);
    }
  });

  it("never reports a minimum above the daily average", () => {
    for (const m of POTABLE) {
      const day = meterDay(m.id, TODAY);
      expect(day.minPsi, m.tag).toBeLessThanOrEqual(day.avgPsi);
    }
  });

  it("pulls a district down when it is bursting", () => {
    const burst = FAULTS.find((f) => f.kind === "burst" && POTABLE.some((m) => m.id === f.meterId));
    if (!burst) return;
    const day = meterDay(burst.meterId, TODAY);
    const clean = POTABLE.filter((m) => !faultFor(m.id));
    const meanClean = clean.reduce((s, m) => s + meterDay(m.id, TODAY).avgPsi, 0) / clean.length;
    // The drop alongside a flow rise is what separates a main break from a
    // demand surge, which lifts flow and barely moves pressure.
    expect(day.avgPsi).toBeLessThan(meanClean);
  });

  it("is deterministic", () => {
    const a = meterHours(POTABLE[0].id, TODAY).map((h) => h.pressurePsi);
    const b = meterHours(POTABLE[0].id, TODAY).map((h) => h.pressurePsi);
    expect(a).toEqual(b);
  });
});

describe("leak flow follows pressure", () => {
  /** A large leak, so the signal is well clear of measurement noise. */
  const leak = FAULTS.filter((f) => f.kind === "leak").sort((a, b) => b.magnitude - a.magnitude)[0];

  it("reproduces the FAVAD relationship across the day", () => {
    const hours = meterHours(leak.meterId, TODAY);
    const points = hours
      .map((h) => ({ psi: h.pressurePsi, excess: h.observed - h.expected }))
      .filter((p) => p.psi > 0 && p.excess > 0);

    const lo = points.reduce((a, b) => (a.psi < b.psi ? a : b));
    const hi = points.reduce((a, b) => (a.psi > b.psi ? a : b));

    const observed = hi.excess / lo.excess;
    const predicted = Math.pow(hi.psi / lo.psi, LEAK_EXPONENT_N1);
    // Q ∝ P^N1. Tolerance covers the ±3 % measurement jitter on each reading.
    expect(observed).toBeGreaterThan(predicted * 0.9);
    expect(observed).toBeLessThan(predicted * 1.1);
  });

  it("loses more per unit of defect in a higher-pressure district", () => {
    // Dividing out the injected fault size isolates the pressure term; without
    // that, a 7× spread in fault size swamps a 2.4× spread in pressure.
    const rows = FAULTS
      .filter((f) => f.kind === "leak" || f.kind === "burst")
      .map((f) => {
        const day = meterDay(f.meterId, TODAY);
        return { psi: day.nightPsi, perUnit: day.residualGallons / Math.max(1, f.magnitude) };
      })
      .filter((r) => r.psi > 0 && Number.isFinite(r.perUnit));

    expect(rows.length).toBeGreaterThan(8);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const xs = rows.map((r) => r.psi), ys = rows.map((r) => r.perUnit);
    const mx = mean(xs), my = mean(ys);
    const cov = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0);
    const sx = Math.sqrt(xs.reduce((s, x) => s + (x - mx) ** 2, 0));
    const sy = Math.sqrt(ys.reduce((s, y) => s + (y - my) ** 2, 0));
    expect(cov / (sx * sy)).toBeGreaterThan(0.5);
  });
});

describe("pressure normalisation", () => {
  it("leaves a value at the reference pressure untouched", () => {
    expect(normaliseToReferencePressure(1, REFERENCE_PSI)).toBeCloseTo(1, 6);
  });

  it("scales a high-pressure district down and a low-pressure one up", () => {
    // Equal excess at different pressures means different defect sizes.
    expect(normaliseToReferencePressure(1, REFERENCE_PSI * 1.4)).toBeLessThan(1);
    expect(normaliseToReferencePressure(1, REFERENCE_PSI * 0.7)).toBeGreaterThan(1);
  });

  it("refuses to divide by a nonsense pressure", () => {
    expect(normaliseToReferencePressure(5, 0)).toBe(5);
    expect(normaliseToReferencePressure(5, -10)).toBe(5);
  });

  it("agrees with the reduction formula read the other way", () => {
    const from = 90, to = 60;
    const remaining = leakageAfterPressureChange(from, to);
    expect(remaining).toBeCloseTo(Math.pow(to / from, LEAK_EXPONENT_N1), 9);
    expect(remaining).toBeLessThan(1);
  });

  it("reports no change when pressure does not move", () => {
    expect(leakageAfterPressureChange(70, 70)).toBeCloseTo(1, 9);
  });

  it("never claims a reduction removes all leakage", () => {
    // Pressure management shrinks what a defect loses; it does not repair it.
    expect(leakageAfterPressureChange(100, 40)).toBeGreaterThan(0);
  });
});
