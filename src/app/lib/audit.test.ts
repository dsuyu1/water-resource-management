// The audit log's only value is that it is hard to edit quietly. These tests
// are the proof: the chain has to detect an altered entry, a removed one and a
// reordered one, or the log is decoration.

import { describe, expect, it } from "vitest";
import { GENESIS_HASH, appendAudit, isGovernance, seedAudit, verifyChain, type AuditEvent } from "./audit";

const base = { actor: "P. Nakamura", actorRole: "Systems Analyst" } as const;

function log(n: number): AuditEvent[] {
  let out: AuditEvent[] = [];
  for (let i = 0; i < n; i++) {
    out = appendAudit(out, {
      ...base,
      action: "data:export",
      target: `Export ${i}`,
      detail: `Exported batch ${i}.`,
      at: new Date(2026, 0, 1, 12, i),
    });
  }
  return out;
}

describe("appending", () => {
  it("never mutates the log it was given", () => {
    const first = log(2);
    const before = [...first];
    appendAudit(first, { ...base, action: "data:export", target: "x", detail: "y" });
    expect(first).toEqual(before);
  });

  it("starts the chain at the genesis hash", () => {
    expect(log(1)[0].prevHash).toBe(GENESIS_HASH);
  });

  it("links each entry to the one before it", () => {
    const entries = log(4);
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i].prevHash).toBe(entries[i - 1].hash);
    }
  });

  it("gives every entry a distinct id", () => {
    const entries = log(6);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it("defaults the outcome to ok and records a denial when asked", () => {
    const entries = appendAudit([], { ...base, action: "data:export", target: "t", detail: "d" });
    expect(entries[0].outcome).toBe("ok");
    const denied = appendAudit([], {
      ...base, action: "data:export", target: "t", detail: "d", outcome: "denied",
    });
    expect(denied[0].outcome).toBe("denied");
  });
});

describe("verifyChain", () => {
  it("accepts an untouched log", () => {
    expect(verifyChain(log(5))).toEqual({ intact: true, brokenAt: -1, checked: 5 });
  });

  it("accepts an empty log", () => {
    expect(verifyChain([]).intact).toBe(true);
  });

  it("catches an edited detail", () => {
    const entries = log(5);
    entries[2] = { ...entries[2], detail: "Exported something else entirely." };
    const result = verifyChain(entries);
    expect(result.intact).toBe(false);
    expect(result.brokenAt).toBe(2);
  });

  it("catches an edited actor", () => {
    const entries = log(4);
    entries[1] = { ...entries[1], actor: "Somebody Else" };
    expect(verifyChain(entries).intact).toBe(false);
  });

  it("catches a removed entry", () => {
    const entries = log(5);
    entries.splice(2, 1);
    const result = verifyChain(entries);
    expect(result.intact).toBe(false);
    expect(result.brokenAt).toBe(2);
  });

  it("catches a reordered pair", () => {
    const entries = log(5);
    [entries[1], entries[2]] = [entries[2], entries[1]];
    expect(verifyChain(entries).intact).toBe(false);
  });

  it("catches an entry appended without a valid link", () => {
    const entries = log(3);
    entries.push({ ...entries[0], id: "au-forged", prevHash: "deadbeef" });
    expect(verifyChain(entries).intact).toBe(false);
  });
});

describe("classification", () => {
  it("treats tenant and access changes as governance events", () => {
    expect(isGovernance("residency:change")).toBe(true);
    expect(isGovernance("auth:sign-in")).toBe(true);
    expect(isGovernance("auth:site-switch")).toBe(true);
    expect(isGovernance("data:export")).toBe(true);
    expect(isGovernance("alert:status-change")).toBe(false);
  });
});

describe("seed", () => {
  it("produces a verifiable starting log", () => {
    const seeded = seedAudit(new Date(2026, 7, 16));
    expect(seeded.length).toBeGreaterThan(0);
    expect(verifyChain(seeded).intact).toBe(true);
  });

  it("orders seeded entries oldest first", () => {
    const seeded = seedAudit(new Date(2026, 7, 16));
    for (let i = 1; i < seeded.length; i++) {
      expect(seeded[i].at.getTime()).toBeGreaterThanOrEqual(seeded[i - 1].at.getTime());
    }
  });
});
