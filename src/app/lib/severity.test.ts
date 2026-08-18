// Severity drives the SLA clock, so its boundaries are the difference between a
// four-hour target and a seven-day one. Off-by-one here is expensive.

import { describe, expect, it } from "vitest";
import {
  SEVERITY_BANDS, SEVERITY_LEVELS, bandColor, continuousColor,
  severityByKey, severityFor, severityRank,
} from "./severity";

describe("severityFor", () => {
  it("places each band exactly", () => {
    expect(severityFor(0).key).toBe("info");
    expect(severityFor(1.99).key).toBe("info");
    expect(severityFor(2).key).toBe("low");
    expect(severityFor(3.99).key).toBe("low");
    expect(severityFor(4).key).toBe("moderate");
    expect(severityFor(5.99).key).toBe("moderate");
    expect(severityFor(6).key).toBe("high");
    expect(severityFor(7.99).key).toBe("high");
    expect(severityFor(8).key).toBe("critical");
    expect(severityFor(10).key).toBe("critical");
  });

  it("clamps rather than throwing outside 0–10", () => {
    expect(severityFor(-5).key).toBe("info");
    expect(severityFor(99).key).toBe("critical");
  });

  it("shortens the SLA as severity rises", () => {
    const hours = SEVERITY_LEVELS.map((s) => s.slaHours);
    for (let i = 1; i < hours.length; i++) {
      expect(hours[i]).toBeLessThan(hours[i - 1]);
    }
  });
});

describe("severityByKey", () => {
  it("round-trips every level", () => {
    for (const level of SEVERITY_LEVELS) {
      expect(severityByKey(level.key)).toEqual(level);
    }
  });

  it("ranks critical last so a descending sort puts it first", () => {
    expect(severityRank("critical")).toBeGreaterThan(severityRank("info"));
    expect(severityRank("high")).toBeGreaterThan(severityRank("moderate"));
  });
});

describe("colour ramps", () => {
  it("covers 0–10 with contiguous bands", () => {
    for (let i = 1; i < SEVERITY_BANDS.length; i++) {
      expect(SEVERITY_BANDS[i].min).toBe(SEVERITY_BANDS[i - 1].max);
    }
    expect(SEVERITY_BANDS[0].min).toBe(0);
    expect(SEVERITY_BANDS[SEVERITY_BANDS.length - 1].max).toBe(10);
  });

  it("returns a colour for every score including the ends", () => {
    for (let v = 0; v <= 10; v += 0.5) {
      expect(bandColor(v)).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(continuousColor(v)).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
    }
  });

  it("clamps out-of-range scores instead of returning undefined", () => {
    expect(bandColor(-1)).toBe(bandColor(0));
    expect(bandColor(1000)).toBe(bandColor(10));
  });
});
