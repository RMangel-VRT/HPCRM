// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  analyzeGuideHistory, changedMeasures, priceGuide, snowfallBand, snowGuideSaveInput, type SnowQuantities,
} from "../../../../lib/db/src/snowGuideContracts";

const storm = (snowfallIn: number, quantities: SnowQuantities) => ({ snowfallIn, quantities });
const rate = (rateKey: string, priceCents: number | null, minimum: string | null = null) => ({ rateKey, label: rateKey, priceCents, minimum });
const day = "2026-12-02";

describe("SG2 storm guide math", () => {
  it.each([[1.9, "under_2"], [2.0, "2_4"], [3.9, "2_4"], [4.0, "4_6"], [5.9, "4_6"], [6.0, "6_plus"]])("puts %s inches in %s", (inches, band) => {
    expect(snowfallBand(inches)).toBe(band);
    expect(analyzeGuideHistory([storm(inches, { plow: 1 })], null).storms[0].band).toBe(band);
  });

  it("suggests nothing from two storms and the median from three, counting an unused measure as 0", () => {
    const two = [storm(3, { plow: 4, atv: 2 }), storm(3, { plow: 5, ice_melt_lbs: 610 })];
    expect(analyzeGuideHistory(two, null).cells["full|2_4"]).toEqual({ storms: 2, suggestion: null });
    const three = analyzeGuideHistory([...two, storm(3, { plow: 9.2, ice_melt_lbs: 640 })], null);
    // ATV was used once in three: median 0, so it is not listed. 610 lb rounds to the nearest 25.
    expect(three.cells["full|2_4"]).toEqual({ storms: 3, suggestion: { plow: 5, ice_melt_lbs: 600 } });
    expect(analyzeGuideHistory([1, 1.3, 9].map(h => storm(3, { skid: h })), null).cells["full|2_4"].suggestion).toEqual({ skid: 1.5 });
  });

  it("splits light and full at 40% of the 75th percentile, counting no shoveling as 0", () => {
    const rows = [0, 10, 20, 40, 50].map(hand => storm(3, hand ? { hand } : { plow: 1 }));
    const result = analyzeGuideHistory(rows, null);
    expect(result.defaultCutoff).toBe(16);
    expect(result.storms.map(s => s.level)).toEqual(["light", "light", "full", "full", "full"]);
    const custom = analyzeGuideHistory(rows, 45);
    expect(custom.cutoff).toBe(45);
    expect(custom.storms.map(s => s.level)).toEqual(["light", "light", "light", "light", "full"]);
  });

  it("has only full service for a property with no shoveling", () => {
    const result = analyzeGuideHistory([storm(1, { plow: 1 }), storm(3, { plow: 4 })], 20);
    expect(result).toMatchObject({ hasShoveling: false, cutoff: null, defaultCutoff: null });
    expect(result.storms.every(s => s.level === "full")).toBe(true);
  });

  it("prices with the bill's minimums and skips zero quantities", () => {
    const rates = [rate("rate_hand_shovel", 7500, "4 hour minimum"), rate("rate_ice_melt", 100, "500 lb minimum")];
    // 2 h becomes the 4 h minimum; 300 lb becomes 500 lb; plow is 0 so its missing rate does not matter.
    expect(priceGuide({ hand: 2, ice_melt_lbs: 300, plow: 0 }, rates, day)).toEqual({ cents: 4 * 7500 + 500 * 100, missingRate: false });
  });

  it("reports a missing rate, and gives no price without hourly rates", () => {
    expect(priceGuide({ hand: 2, plow: 1 }, [rate("rate_hand_shovel", 7500)], day)).toEqual({ cents: null, missingRate: true });
    expect(priceGuide({ plow: 1 }, [rate("rate_plow_truck", null)], day)).toEqual({ cents: null, missingRate: true });
    // Flat rate and no contract both arrive as "no rates".
    expect(priceGuide({ hand: 2 }, null, day)).toEqual({ cents: null, missingRate: false });
  });

  it("uses the date passed in for holiday pricing", () => {
    const rates = [rate("rate_plow_truck", 10000), { ...rate("rate_holiday", null), priceText: "1.5x" }];
    expect(priceGuide({ plow: 1 }, rates, day).cents).toBe(10000);
    expect(priceGuide({ plow: 1 }, rates, "2026-12-25").cents).toBe(15000);
  });

  it("flags only suggestions more than 10% from the approved value", () => {
    expect(changedMeasures({ hand: 40 }, { hand: 44 })).toEqual([]);
    expect(changedMeasures({ hand: 40 }, { hand: 44.5 })).toEqual(["hand"]);
    expect(changedMeasures({ hand: 40 }, {})).toEqual(["hand"]);
    expect(changedMeasures({}, { atv: 1 })).toEqual(["atv"]);
    expect(changedMeasures({ hand: 40 }, null)).toEqual([]);
  });

  it("validates a save without inventing values", () => {
    expect(snowGuideSaveInput.parse({ standards: [] })).toEqual({ standards: [] });
    expect(snowGuideSaveInput.parse({ standards: [], lightMaxHandHours: "" }).lightMaxHandHours).toBeNull();
    const value = { level: "full", band: "2_4", measure: "hand", quantity: 1 };
    for (const standards of [[value, value], [{ ...value, quantity: -1 }], [{ ...value, source: "history" }]]) {
      expect(snowGuideSaveInput.safeParse({ standards }).success).toBe(false);
    }
  });
});
