import { describe, expect, it } from "vitest";
import { addChargeSchema, changeChargeSchema, endChargeSchema, chargeAmount, mondaysInMonth } from "./contractCharges";

const base = { component: "Gazebo trash can service", mode: "weekly" as const, units: 1, rateCents: 1500,
  spread: "even" as const, fromMonth: "2027-01", throughMonth: "2028-09", reason: "Board requested service" };
describe("CI2 charge input and integer-cent amounts", () => {
  it("normalizes months, trims text and defaults to a fee", () => {
    expect(addChargeSchema.parse({ ...base, component: " Gazebo trash can service " })).toMatchObject({
      component: base.component, fee: true, fromMonth: "2027-01-01", throughMonth: "2028-09-01" });
    expect(chargeAmount(base, "2027-01-01")).toBe(6500);
  });
  it("counts actual Mondays including leap February", () => {
    expect(mondaysInMonth("2027-03-01")).toBe(5);
    expect(mondaysInMonth("2027-02-01")).toBe(4);
    expect(mondaysInMonth("2044-02-01")).toBe(5);
    expect(chargeAmount({ ...base, spread: "weeks" }, "2027-03-01")).toBe(7500);
    expect(chargeAmount({ ...base, spread: "weeks" }, "2027-02-01")).toBe(6000);
  });
  it("rounds half cents upwards and rejects overflow", () => {
    expect(chargeAmount({ ...base, rateCents: 1 }, "2027-01-01")).toBe(4);
    expect(chargeAmount({ ...base, rateCents: 2 }, "2027-01-01")).toBe(9);
    expect(() => chargeAmount({ ...base, units: 2147483647, rateCents: 2147483647 }, "2027-01-01")).toThrow(/exceeds/);
  });
  it.each([
    { reason: "no" }, { reason: "a".repeat(501) }, { fromMonth: "2027-13" }, { fromMonth: "2027-01-02" },
    { units: 1.5 }, { rateCents: 0.5 }, { units: 0 }, { amountCents: 100 }, { spread: undefined },
    { companyId: "other" }, { fee: "true" },
  ])("rejects invalid or contradictory input %j", patch => {
    expect(addChargeSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });
  it("requires only the selected amount mode and strict end/change bodies", () => {
    expect(addChargeSchema.parse({ component: "Flat", fee: false, mode: "flat", amountCents: 0,
      fromMonth: "2027-01", throughMonth: "2027-01", reason: base.reason }).fee).toBe(false);
    expect(endChargeSchema.safeParse({ component: "Flat", lastMonth: "2027-01", reason: base.reason, fee: true }).success).toBe(false);
    expect(changeChargeSchema.safeParse({ ...base }).success).toBe(false);
  });
});
