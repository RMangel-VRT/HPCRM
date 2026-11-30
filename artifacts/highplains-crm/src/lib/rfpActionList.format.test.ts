import { describe, expect, it } from "vitest";
import { coloradoDayOf, formatDollars, formatRfpDate, rfpMessage } from "./rfpActionList";

describe("RFP list formatting", () => {
  it("shows whole-dollar contract prices in both languages", () => {
    expect(formatDollars(8640000, "en")).toBe("$86,400");
    expect(formatDollars(8640049, "en")).toBe("$86,400");
    expect(formatDollars(8640050, "en")).toBe("$86,401");
    expect(formatDollars(8640000, "es")).toMatch(/86,400/);
    expect(formatDollars(8640000, "es")).not.toMatch(/\.00/);
  });

  it("omits the year only inside the current Colorado year, from date components", () => {
    expect(formatRfpDate("2026-12-19", "en", "2026-11-30")).toBe("Dec 19");
    expect(formatRfpDate("2027-01-02", "en", "2026-11-30")).toBe("Jan 2, 2027");
    expect(formatRfpDate("2026-01-01", "en", "2026-12-31")).toBe("Jan 1");
    expect(formatRfpDate("2026-12-19", "es", "2026-11-30")).not.toMatch(/2026/);
    expect(formatRfpDate("not-a-date", "en", "2026-11-30")).toBe("");
  });

  it("dates history instants by the Colorado calendar day, not UTC", () => {
    expect(coloradoDayOf("2026-11-13T05:30:00Z")).toBe("2026-11-12");
    expect(coloradoDayOf("2026-11-13T07:30:00Z")).toBe("2026-11-13");
    expect(coloradoDayOf("garbage")).toBeNull();
  });

  it("past Response due reads as the due date; today and future keep their counts", () => {
    const past = rfpMessage({ key: "rfpActions.reason.responseDue", params: { count: -2, date: "2027-02-03" } }, "en");
    expect(past[0]).toBe("rfpActions.reason.responseDuePast");
    expect(past[1].date).toBe("Feb 3, 2027");
    expect(rfpMessage({ key: "rfpActions.reason.responseDue", params: { count: 0, date: "2027-02-03" } }, "en")[0]).toBe("rfpActions.reason.responseDueToday");
    const future = rfpMessage({ key: "rfpActions.reason.responseDue", params: { count: 3, date: "2027-02-03" } }, "en");
    expect(future).toEqual(["rfpActions.reason.responseDue", { count: 3, date: "Feb 3, 2027" }]);
  });
});
