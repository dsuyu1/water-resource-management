// A link a dispatcher sends to a crew has to survive being pasted into a radio
// log, a text message and back out again. These are the round-trips that matter.

import { describe, expect, it } from "vitest";
import {
  EMPTY_ROUTE, VIEW_KEYS, buildHash, fromDateParam, href, parseHash, toDateParam,
} from "./router";

describe("parseHash", () => {
  it("defaults to the overview", () => {
    expect(parseHash("").view).toBe("overview");
    expect(parseHash("#").view).toBe("overview");
    expect(parseHash("#/").view).toBe("overview");
  });

  it("reads a bare view", () => {
    expect(parseHash("#/alerts")).toEqual({ view: "alerts", id: null, asOf: null, status: null });
  });

  it("reads a view and an entity", () => {
    const route = parseHash("#/alerts/AN-1041");
    expect(route.view).toBe("alerts");
    expect(route.id).toBe("AN-1041");
  });

  it("reads the query string", () => {
    const route = parseHash("#/alerts/AN-1041?as=2026-03-04&status=assigned");
    expect(route.asOf).toBe("2026-03-04");
    expect(route.status).toBe("assigned");
  });

  it("falls back to the overview for an unknown view rather than rendering nothing", () => {
    expect(parseHash("#/not-a-view/xyz").view).toBe("overview");
  });

  it("decodes an entity id containing a slash or a space", () => {
    expect(parseHash("#/meters/DMA%2FCEN%2001").id).toBe("DMA/CEN 01");
  });

  it("tolerates a missing leading slash", () => {
    expect(parseHash("#meters").view).toBe("meters");
  });
});

describe("buildHash", () => {
  it("omits empty parts", () => {
    expect(buildHash(EMPTY_ROUTE)).toBe("#/overview");
  });

  it("includes only the query params that are set", () => {
    expect(buildHash({ view: "alerts", id: null, asOf: "2026-03-04", status: null }))
      .toBe("#/alerts?as=2026-03-04");
  });

  it("encodes an entity id with reserved characters", () => {
    expect(buildHash({ view: "meters", id: "A/B", asOf: null, status: null }))
      .toBe("#/meters/A%2FB");
  });

  it("round-trips every view", () => {
    for (const view of VIEW_KEYS) {
      expect(parseHash(buildHash({ ...EMPTY_ROUTE, view })).view).toBe(view);
    }
  });

  it("round-trips a fully populated route", () => {
    const route = { view: "alerts" as const, id: "AN-1041", asOf: "2026-03-04", status: "assigned" };
    expect(parseHash(buildHash(route))).toEqual(route);
  });
});

describe("href", () => {
  it("fills the unspecified parts from the empty route", () => {
    expect(href({ view: "compliance" })).toBe("#/compliance");
    expect(href({ view: "meters", id: "DMA-CEN-01" })).toBe("#/meters/DMA-CEN-01");
  });
});

describe("date params", () => {
  it("round-trips a date in local time", () => {
    const d = new Date(2026, 2, 4);
    expect(toDateParam(d)).toBe("2026-03-04");
    expect(fromDateParam("2026-03-04")!.getTime()).toBe(d.getTime());
  });

  it("pads single-digit months and days", () => {
    expect(toDateParam(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("rejects anything that is not yyyy-mm-dd", () => {
    expect(fromDateParam(null)).toBeNull();
    expect(fromDateParam("")).toBeNull();
    expect(fromDateParam("today")).toBeNull();
    expect(fromDateParam("2026-3-4")).toBeNull();
    expect(fromDateParam("2026-03-04T00:00:00Z")).toBeNull();
  });

  it("does not shift the day across a timezone, unlike toISOString", () => {
    // The bug this guards: a date built at local midnight serialised through
    // toISOString lands on the previous day for any negative UTC offset.
    for (const day of [1, 15, 28]) {
      const d = new Date(2026, 6, day);
      expect(fromDateParam(toDateParam(d))!.getDate()).toBe(day);
    }
  });
});
