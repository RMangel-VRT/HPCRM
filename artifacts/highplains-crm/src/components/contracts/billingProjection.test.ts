import { describe, expect, it } from "vitest";
import { chargeAmounts, projectBilling } from "./billingProjection";
import type { DetailTerm } from "./contractTypes";

describe("CI2 dated billing projection edge cases", () => {
  const season = (changes: Partial<DetailTerm> = {}) => ({
    startDate: "2026-10-01", endDate: "2027-01-31", paymentSchedule: "explicit",
    billingMonths: [], ...changes,
  }) as DetailTerm;
  it("keeps the full annual pattern on short seasons instead of annualizing truncated obligations", () => {
    const t = season({ paymentSchedule: "pattern", paymentPattern: [
      { component: "Grounds", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 10000 })) },
      { component: "Fee", fee: true, months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 1500 })) },
    ], billingMonths: [{ component: "Grounds", month: "2026-10-01", amountCents: 10000 }] });
    expect(projectBilling(t, "2026-11-01").lines).toEqual([
      { name: "Grounds", fee: false, yearCents: 120000 }, { name: "Fee", fee: true, yearCents: 18000 },
    ]);
  });
  it("shows both maintenance and snow invoices while deduplicating a shared invoice", () => {
    const ma = { id: "ma", number: "MA-1001", status: "draft" }, sn = { id: "sn", number: "SN-1001", status: "issued" };
    const t = season({ billingMonths: [
      { component: "Grounds", month: "2026-10-01", amountCents: 10000, invoice: ma },
      { component: "Fee", month: "2026-10-01", amountCents: 100, isFee: true, invoice: ma },
      { component: "Snow", month: "2026-10-01", amountCents: 5000, invoice: sn },
    ] });
    const p = projectBilling(t, "2026-10-01");
    expect(p.months[0].invoices).toEqual([ma, sn]);
    expect(p.months[0].totalCents).toBe(15100);
    expect(p.invoiced.has("2026-10")).toBe(true);
  });
  it("retains authorized pre-start bills but excludes legacy rows from annuals and next bill", () => {
    const p = projectBilling(season({ billingMonths: [
      { component: "Grounds", month: "2026-09-01", amountCents: 500, outsideSeason: true, excludedFromBilling: false },
      { component: "Grounds", month: "2026-10-01", amountCents: 1000 },
      { component: "Grounds", month: "2027-02-01", amountCents: 9900, outsideSeason: true, excludedFromBilling: true },
    ] }), "2026-09-01");
    expect(p.months[0].outside).toBe(false);
    expect(p.months.at(-1)!.outside).toBe(true);
    expect(p.lines[0].yearCents).toBe(1000);
    expect(p.nextBill!.key).toBe("2026-09");
  });
  it("does not render NaN or throw while amount inputs are blank, fractional or too large", () => {
    const blank = { mode: "weekly" as const, units: 1, rateCents: NaN, amountCents: NaN, spread: "even" as const };
    expect(chargeAmounts(blank, ["2027-01"])).toEqual([0]);
    expect(chargeAmounts({ ...blank, mode: "flat" }, ["2027-01"])).toEqual([0]);
    expect(chargeAmounts({ ...blank, units: 1.5, rateCents: 100 }, ["2027-01"])).toEqual([0]);
    expect(chargeAmounts({ ...blank, units: 1, rateCents: 1500 }, ["2027-01"])).toEqual([6500]);
  });
  it("uses dated bill days, not an already-past first of the current month, for the next bill", () => {
    const t = season({ billingMonths: [
      { component: "Grounds", month: "2026-10-01", amountCents: 1000 },
      { component: "Grounds", month: "2026-11-01", amountCents: 2000 },
    ] });
    expect(projectBilling(t, "2026-10-01").nextBill!.key).toBe("2026-10");
    expect(projectBilling(t, "2026-10-02").nextBill!.key).toBe("2026-11");
    expect(projectBilling(t, "2026-11-02").nextBill).toBeNull();
  });
});
