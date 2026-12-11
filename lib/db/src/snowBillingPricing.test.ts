import { describe, expect, it } from "vitest";
import {
  buildAccumulationCheckLineSpec,
  computeLineAmountCents,
  formatStormDateLabel,
  parseMinimumRule,
  priceIceMeltLine,
  priceServiceWorkLine,
  snowHolidayName,
  type PricingTermRate,
} from "./snowBillingPricing";

const ASPEN_2027_RATES: PricingTermRate[] = [
  { rateKey: "rate_hand_shovel", label: "Hand shovel", unit: "HR", minimum: "1 hour minimum, billed in 30-minute increments", priceCents: 7500 },
  { rateKey: "rate_snowblower", label: "Snowblower", unit: "HR", minimum: "3 hour minimum", priceCents: 10500 },
  { rateKey: "rate_atv", label: "ATV / Walker", unit: "HR", minimum: "3 hour minimum", priceCents: 13500 },
  { rateKey: "rate_plow_truck", label: "Plow truck", unit: "HR", minimum: "3 hour minimum", priceCents: 14500 },
  { rateKey: "rate_skid_loader", label: "Skid loader", unit: "HR", minimum: "6 hour minimum", priceCents: 18500 },
  { rateKey: "rate_ice_melt_application", label: "Ice melt application", unit: "HR", minimum: "1 hour minimum", priceCents: 9500 },
  { rateKey: "rate_ice_melt", label: "Ice melt", unit: "LB", minimum: "50 lb minimum", priceCents: 155 },
  { rateKey: "rate_holiday", label: "Holiday rate", unit: null, minimum: null, priceCents: null, priceText: "1.5x Normal Rates" },
];

describe("snowBillingPricing", () => {
  it("prices Aspen Dec 2 fixture: hand 8x6 = 48 hr x $75 + 400 lb x $1.55 = $4,220", () => {
    const hand = priceServiceWorkLine({
      method: "hand",
      people: 8,
      hours: 6,
      rates: ASPEN_2027_RATES,
      stormDate: "2026-12-02",
    });
    expect(hand).toEqual({
      rateKey: "rate_hand_shovel",
      description: "Hand shovel \u2013 8 people \u00d7 6 hr",
      detail: "6 hr on site",
      quantity: "48.00",
      unit: "HR",
      rateCents: 7500,
      flags: [],
      holidayApplied: false,
    });
    expect(computeLineAmountCents(hand.quantity, hand.rateCents)).toBe(360000);

    const melt = priceIceMeltLine({ pounds: 400, rates: ASPEN_2027_RATES });
    expect(melt).toEqual({
      rateKey: "rate_ice_melt",
      description: "Ice melt \u2013 400 lb",
      detail: "400 lb applied",
      quantity: "400.00",
      unit: "LB",
      rateCents: 155,
      flags: [],
      holidayApplied: false,
    });
    expect(computeLineAmountCents(melt.quantity, melt.rateCents)).toBe(62000);
    expect(computeLineAmountCents(hand.quantity, hand.rateCents)! + computeLineAmountCents(melt.quantity, melt.rateCents)!).toBe(422000);
  });

  it("prices every equipment method per hour (not multiplied by people)", () => {
    const cases = [
      { method: "snowblower" as const, key: "rate_snowblower", hours: 4, expectedRate: 10500, expectedQty: "4.00" },
      { method: "atv" as const, key: "rate_atv", hours: 3.5, expectedRate: 13500, expectedQty: "3.50" },
      { method: "plow" as const, key: "rate_plow_truck", hours: 5, expectedRate: 14500, expectedQty: "5.00" },
      { method: "skid" as const, key: "rate_skid_loader", hours: 7, expectedRate: 18500, expectedQty: "7.00" },
      { method: "ice_melt" as const, key: "rate_ice_melt_application", hours: 2, expectedRate: 9500, expectedQty: "2.00" },
    ];
    for (const c of cases) {
      const line = priceServiceWorkLine({
        method: c.method,
        people: 3,
        hours: c.hours,
        rates: ASPEN_2027_RATES,
        stormDate: "2026-12-02",
      });
      expect(line.rateKey).toBe(c.key);
      expect(line.quantity).toBe(c.expectedQty);
      expect(line.rateCents).toBe(c.expectedRate);
      expect(line.unit).toBe("HR");
      expect(line.flags).toEqual([]);
    }
  });

  it("applies 3 hour minimum, 6 hour minimum, 50 lb minimum, and 1,000 lb minimum", () => {
    const plow = priceServiceWorkLine({
      method: "plow", people: 1, hours: 1.5, rates: ASPEN_2027_RATES, stormDate: "2026-12-02",
    });
    expect(plow.quantity).toBe("3.00");
    expect(plow.detail).toBe("1.5 hr on site; 3-hr minimum applied");

    const skid = priceServiceWorkLine({
      method: "skid", people: 1, hours: 4, rates: ASPEN_2027_RATES, stormDate: "2026-12-02",
    });
    expect(skid.quantity).toBe("6.00");
    expect(skid.detail).toBe("4 hr on site; 6-hr minimum applied");

    const melt50 = priceIceMeltLine({ pounds: 30, rates: ASPEN_2027_RATES });
    expect(melt50.quantity).toBe("50.00");
    expect(melt50.detail).toBe("30 lb applied; 50-lb minimum applied");

    const bigMeltRates: PricingTermRate[] = [
      { rateKey: "rate_ice_melt", label: "Ice melt", unit: "LB", minimum: "1,000 lb minimum", priceCents: 155 },
    ];
    const melt1000 = priceIceMeltLine({ pounds: 400, rates: bigMeltRates });
    expect(melt1000.quantity).toBe("1000.00");
    expect(melt1000.detail).toBe("400 lb applied; 1,000-lb minimum applied");
  });

  it("rounds hours up to 30-minute increments before applying minimum", () => {
    const line = priceServiceWorkLine({
      method: "hand", people: 1, hours: 1.25, rates: ASPEN_2027_RATES, stormDate: "2026-12-02",
    });
    expect(line.quantity).toBe("1.50");
    expect(line.detail).toBe("1.25 hr on site; billed in 30-minute increments");

    // 0.25 hr rounds up to 0.5 hr, then 1-hr minimum applies
    const small = priceServiceWorkLine({
      method: "hand", people: 1, hours: 0.25, rates: ASPEN_2027_RATES, stormDate: "2026-12-02",
    });
    expect(small.quantity).toBe("1.00");
    expect(small.detail).toBe("0.25 hr on site; billed in 30-minute increments; 1-hr minimum applied");
  });

  it("flags unparseable minimums and leaves quantity as entered", () => {
    const rates: PricingTermRate[] = [
      { rateKey: "rate_plow_truck", label: "Plow truck", unit: "HR", minimum: "Per-push custom minimum", priceCents: 14500 },
      { rateKey: "rate_ice_melt", label: "Ice melt", unit: "LB", minimum: "2 bags min", priceCents: 155 },
    ];
    const plow = priceServiceWorkLine({
      method: "plow", people: 1, hours: 1.25, rates, stormDate: "2026-12-02",
    });
    expect(plow.quantity).toBe("1.25");
    expect(plow.flags).toEqual(["minimum_unparsed"]);

    const melt = priceIceMeltLine({ pounds: 35, rates });
    expect(melt.quantity).toBe("35.00");
    expect(melt.flags).toEqual(["minimum_unparsed"]);

    // Unit mismatch is also unparsed
    expect(parseMinimumRule("50 lb minimum", "hour").unparsed).toBe(true);
  });

  it("applies holiday multiplier on Dec 25, Easter, Thanksgiving, Dec 24, Dec 31, Jan 1 — not Dec 2 and never on ice melt pounds", () => {
    expect(snowHolidayName("2026-12-02")).toBeNull();
    expect(snowHolidayName("2026-11-26")).toBe("Thanksgiving");
    expect(snowHolidayName("2026-12-24")).toBe("Christmas Eve");
    expect(snowHolidayName("2026-12-25")).toBe("Christmas Day");
    expect(snowHolidayName("2026-12-31")).toBe("New Year's Eve");
    expect(snowHolidayName("2027-01-01")).toBe("New Year's Day");
    expect(snowHolidayName("2026-04-05")).toBe("Easter Sunday");
    expect(snowHolidayName("2027-03-28")).toBe("Easter Sunday");

    const xmas = priceServiceWorkLine({
      method: "hand", people: 2, hours: 3, rates: ASPEN_2027_RATES, stormDate: "2026-12-25",
    });
    expect(xmas.rateCents).toBe(11250);
    expect(xmas.holidayApplied).toBe(true);
    expect(xmas.detail).toContain("Holiday rate 1.5\u00d7");

    const easter = priceServiceWorkLine({
      method: "plow", people: 1, hours: 3, rates: ASPEN_2027_RATES, stormDate: "2027-03-28",
    });
    expect(easter.rateCents).toBe(21750);
    expect(easter.holidayApplied).toBe(true);

    const dec2 = priceServiceWorkLine({
      method: "plow", people: 1, hours: 3, rates: ASPEN_2027_RATES, stormDate: "2026-12-02",
    });
    expect(dec2.rateCents).toBe(14500);
    expect(dec2.holidayApplied).toBe(false);

    // Ice melt pounds never get holiday multiplier
    const melt = priceIceMeltLine({ pounds: 100, rates: ASPEN_2027_RATES });
    expect(melt.rateCents).toBe(155);
    expect(melt.holidayApplied).toBe(false);
  });

  it("flags missing rate or null priceCents with no_rate and leaves rateCents null", () => {
    const missing = priceServiceWorkLine({
      method: "atv", people: 1, hours: 2, rates: [], stormDate: "2026-12-02",
    });
    expect(missing.rateCents).toBeNull();
    expect(missing.flags).toEqual(["no_rate"]);
    expect(computeLineAmountCents(missing.quantity, missing.rateCents)).toBeNull();

    const nullPrice = priceIceMeltLine({
      pounds: 100,
      rates: [{ rateKey: "rate_ice_melt", label: "Ice melt", priceCents: null }],
    });
    expect(nullPrice.rateCents).toBeNull();
    expect(nullPrice.flags).toEqual(["no_rate"]);
  });

  it("builds standard accumulation check line spec", () => {
    expect(formatStormDateLabel("2026-12-02")).toBe("Dec 2, 2026");
    expect(buildAccumulationCheckLineSpec({ stormDate: "2026-12-02", rateCents: 7500 })).toEqual({
      description: "Accumulation check \u2013 Dec 2, 2026",
      detail: "Storm near the trigger depth; property checked and measured, no service needed",
      quantity: "1.00",
      unit: "EA",
      rateCents: 7500,
    });
  });
});
