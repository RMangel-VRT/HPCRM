import { describe, expect, it } from "vitest";
import { changeOrderLines, changeOrderDifference, increasedDiscount, type ChangeLine } from "./invoiceChangeOrderMath";
const line = (over: Partial<ChangeLine> = {}): ChangeLine => ({
  id: "one", sectionName: "Front", name: "Shrub", unit: "ea", quantity: "2", rateCents: 1000, amountCents: 2000, ...over,
});
describe("supplemental frozen math", () => {
  it("bills whole new lines preserving captured extended cents", () => {
    expect(changeOrderLines([line({ amountCents: 2001 })], [])[0]).toMatchObject({ amountCents: 2001, added: false });
  });
  it("bills only added quantity with half-up cents", () => {
    expect(changeOrderLines([line({ quantity: "3.25", rateCents: 101 })],
      [line({ quantity: "2", rateCents: 101 })])[0]).toMatchObject({ quantity: "1.25", amountCents: 126, added: true });
  });
  it.each(["1", "2"])("does not bill a reduced/unchanged quantity %s", quantity => {
    expect(changeOrderLines([line({ quantity })], [line()])).toEqual([]);
  });
  it("does not bill removed lines", () => expect(changeOrderLines([], [line()])).toEqual([]));
  it.each([{ sectionName: "Back" }, { name: "Tree" }, { unit: "lot" }, { rateCents: 1200 }])(
    "requires all four exact matching fields %j", change => expect(changeOrderLines([line(change)], [line()])).toHaveLength(1));
  it("aggregates already billed duplicates across invoices", () => {
    expect(changeOrderLines([line({ quantity: "5" })], [line(), line()])[0].quantity).toBe("1.00");
  });
  it("consumes duplicate new keys deterministically without overbilling", () => {
    const delta = changeOrderLines([line(), line({ id: "two", quantity: "3", amountCents: 3000 })], [line({ quantity: "4" })]);
    expect(delta).toHaveLength(1); expect(delta[0]).toMatchObject({ id: "two", quantity: "1.00", added: true });
  });
  it("sums invoices once and subtracts their net pre-tax totals", () => {
    expect(changeOrderDifference(12000, [{ preTaxTotalCents: 5000 }, { preTaxTotalCents: 3000 }])).toBe(4000);
    expect(changeOrderDifference(5000, [{ preTaxTotalCents: 6000 }])).toBe(-1000);
    expect(changeOrderDifference(5000, [{ preTaxTotalCents: 5000 }])).toBe(0);
  });
  it("rejects aggregate monetary overflow", () => expect(() =>
    changeOrderDifference(1, [{ preTaxTotalCents: 2147483647 }, { preTaxTotalCents: 2147483647 }])).toThrow(RangeError));
  it("uses only increased frozen discount deltas, including legacy nulls", () => {
    expect(increasedDiscount(500, [100, 150])).toBe(250);
    expect(increasedDiscount(100, [200])).toBe(0);
    expect(increasedDiscount(null, [200])).toBe(0);
  });
});
