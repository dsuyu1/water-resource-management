// The config version is what makes an old score explainable. If a threshold can
// change without the version changing, that promise is broken — so that is the
// property these tests defend.

import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG_VERSION, DEFAULT_DETECTOR_CONFIG, TUNABLE_FIELDS,
  configVersion, fingerprint, isDefaultConfig, readTunable, writeTunable,
} from "./detectorConfig";

describe("fingerprint", () => {
  it("is stable across calls", () => {
    expect(fingerprint(DEFAULT_DETECTOR_CONFIG)).toBe(fingerprint(DEFAULT_DETECTOR_CONFIG));
  });

  it("ignores key order", () => {
    expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
  });

  it("does not ignore array order", () => {
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  });

  it("distinguishes values that stringify alike", () => {
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: "1" }));
    expect(fingerprint(null)).not.toBe(fingerprint("null"));
  });
});

describe("versioning", () => {
  it("changes when any threshold changes", () => {
    const tweaked = {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: { ...DEFAULT_DETECTOR_CONFIG.leak, minZ: 2.5 },
    };
    expect(configVersion(tweaked)).not.toBe(DEFAULT_CONFIG_VERSION);
  });

  it("changes when a nested weight changes", () => {
    const tweaked = {
      ...DEFAULT_DETECTOR_CONFIG,
      leak: {
        ...DEFAULT_DETECTOR_CONFIG.leak,
        weights: { ...DEFAULT_DETECTOR_CONFIG.leak.weights, z: 0.35 },
      },
    };
    expect(configVersion(tweaked)).not.toBe(DEFAULT_CONFIG_VERSION);
  });

  it("does not change when nothing changes", () => {
    expect(configVersion({ ...DEFAULT_DETECTOR_CONFIG })).toBe(DEFAULT_CONFIG_VERSION);
  });

  it("carries the base version and a fingerprint suffix", () => {
    expect(DEFAULT_CONFIG_VERSION).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{8}$/);
  });

  it("recognises the shipped defaults", () => {
    expect(isDefaultConfig(DEFAULT_DETECTOR_CONFIG)).toBe(true);
    expect(isDefaultConfig({
      ...DEFAULT_DETECTOR_CONFIG,
      sensor: { ...DEFAULT_DETECTOR_CONFIG.sensor, driftThreshold: 0.09 },
    })).toBe(false);
  });
});

describe("leak weights", () => {
  it("sums to one, so the raw score stays on a 0–1 scale", () => {
    const w = DEFAULT_DETECTOR_CONFIG.leak.weights;
    const sum = w.z + w.impact + w.persistence + w.trend + w.age;
    expect(sum).toBeCloseTo(1, 6);
  });

  it("sums to one for the inflow detector too", () => {
    const w = DEFAULT_DETECTOR_CONFIG.rdii.weights;
    expect(w.response + w.peak + w.consistency).toBeCloseTo(1, 6);
  });

  it("never lets asset age outweigh the telemetry", () => {
    const w = DEFAULT_DETECTOR_CONFIG.leak.weights;
    // Old pipe raises the prior; it must not be able to create a finding alone.
    expect(w.age).toBeLessThan(w.z);
    expect(w.age).toBeLessThan(w.impact);
  });
});

describe("tunable fields", () => {
  it("points every field at a real number in the config", () => {
    for (const field of TUNABLE_FIELDS) {
      const value = readTunable(DEFAULT_DETECTOR_CONFIG, field);
      expect(typeof value, field.label).toBe("number");
      expect(Number.isFinite(value), field.label).toBe(true);
    }
  });

  it("ships defaults inside their own declared range", () => {
    for (const field of TUNABLE_FIELDS) {
      const value = readTunable(DEFAULT_DETECTOR_CONFIG, field);
      expect(value, field.label).toBeGreaterThanOrEqual(field.min);
      expect(value, field.label).toBeLessThanOrEqual(field.max);
    }
  });

  it("writes without mutating the config it was given", () => {
    const field = TUNABLE_FIELDS[0];
    const before = readTunable(DEFAULT_DETECTOR_CONFIG, field);
    const next = writeTunable(DEFAULT_DETECTOR_CONFIG, field, before + 0.5);
    expect(readTunable(DEFAULT_DETECTOR_CONFIG, field)).toBe(before);
    expect(readTunable(next, field)).toBe(before + 0.5);
  });

  it("leaves the other groups untouched when writing one", () => {
    const field = TUNABLE_FIELDS.find((f) => f.path[0] === "leak")!;
    const next = writeTunable(DEFAULT_DETECTOR_CONFIG, field, 3);
    expect(next.rdii).toEqual(DEFAULT_DETECTOR_CONFIG.rdii);
    expect(next.sensor).toEqual(DEFAULT_DETECTOR_CONFIG.sensor);
  });

  it("gives every field help text that explains the trade-off", () => {
    for (const field of TUNABLE_FIELDS) {
      expect(field.help.length, field.label).toBeGreaterThan(30);
    }
  });
});
