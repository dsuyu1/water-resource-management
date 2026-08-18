// The CSV path is the one genuinely real ingestion route in the app, so it is
// the one most likely to meet a file nobody anticipated. These are the shapes a
// real flow log arrives in: Windows line endings, quoted fields with commas
// inside, ragged rows, semicolon delimiters from a European export.

import { describe, expect, it } from "vitest";
import { autoMap, parseDelimited, validate, sampleFlowLogCsv } from "./ingest";

describe("parseDelimited", () => {
  it("reads a plain comma file", () => {
    const table = parseDelimited("a,b,c\n1,2,3\n4,5,6");
    expect(table.headers).toEqual(["a", "b", "c"]);
    expect(table.rows).toEqual([["1", "2", "3"], ["4", "5", "6"]]);
    expect(table.delimiter).toBe(",");
  });

  it("survives CRLF line endings", () => {
    const table = parseDelimited("a,b\r\n1,2\r\n3,4");
    expect(table.headers).toEqual(["a", "b"]);
    expect(table.rows).toEqual([["1", "2"], ["3", "4"]]);
  });

  it("honours quoted fields containing the delimiter", () => {
    const table = parseDelimited('tag,site\nDMA-01,"Burnet Rd & Koenig Ln, Austin"');
    expect(table.rows[0]).toEqual(["DMA-01", "Burnet Rd & Koenig Ln, Austin"]);
  });

  it("detects tab and semicolon delimiters", () => {
    expect(parseDelimited("a\tb\tc\n1\t2\t3").delimiter).toBe("\t");
    expect(parseDelimited("a;b;c\n1;2;3").delimiter).toBe(";");
  });

  it("does not crash on a ragged row", () => {
    const table = parseDelimited("a,b,c\n1,2\n3,4,5,6");
    expect(table.headers).toHaveLength(3);
    expect(table.rows).toHaveLength(2);
  });

  it("handles an empty file and a header-only file", () => {
    expect(parseDelimited("").rows).toEqual([]);
    const headerOnly = parseDelimited("tag,flow");
    expect(headerOnly.headers).toEqual(["tag", "flow"]);
    expect(headerOnly.rows).toEqual([]);
  });

  it("reports the true row count when the preview is capped", () => {
    const rows = Array.from({ length: 120 }, (_, i) => `r${i},1`).join("\n");
    const table = parseDelimited(`tag,flow\n${rows}`, 25);
    expect(table.rows.length).toBeLessThanOrEqual(25);
    expect(table.totalRows).toBe(120);
  });
});

describe("autoMap", () => {
  it("recognises the obvious column names", () => {
    const map = autoMap(["timestamp", "meter_tag", "flow_gpm", "pressure_psi"]);
    expect(map.timestamp).toBe("timestamp");
    expect(map.meterTag).toBe("meter_tag");
    expect(map.flow).toBe("flow_gpm");
  });

  it("leaves unknown columns unmapped rather than guessing", () => {
    const map = autoMap(["col_a", "col_b"]);
    expect(map.timestamp).toBeUndefined();
    expect(map.flow).toBeUndefined();
  });
});

describe("validate", () => {
  it("accepts the sample the app ships", () => {
    const table = parseDelimited(sampleFlowLogCsv());
    const result = validate(table, autoMap(table.headers));
    expect(result.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.tags.length).toBeGreaterThan(0);
    expect(result.span).not.toBeNull();
  });

  it("names every required field that is unmapped", () => {
    const table = parseDelimited("a,b\n1,2");
    const result = validate(table, {});
    const errors = result.issues.filter((i) => i.level === "error");
    // Timestamp, meter tag and flow are all required.
    expect(errors).toHaveLength(3);
    expect(result.ok).toBe(false);
  });

  it("counts unparseable timestamps rather than failing the whole file", () => {
    const table = parseDelimited("timestamp,meter_tag,flow_gpm\nnot-a-date,DMA-01,12\n2026-01-01T00:00:00Z,DMA-01,14");
    const result = validate(table, autoMap(table.headers));
    const badTime = result.issues.find((i) => i.message.includes("Unparseable"));
    expect(badTime?.count).toBe(1);
    expect(result.validRows).toBe(1);
  });

  it("warns rather than errors on negative flow", () => {
    const table = parseDelimited("timestamp,meter_tag,flow_gpm\n2026-01-01T00:00:00Z,DMA-01,-5");
    const result = validate(table, autoMap(table.headers));
    expect(result.issues.some((i) => i.level === "warning" && i.message.includes("Negative"))).toBe(true);
    expect(result.ok).toBe(true);
  });
});
