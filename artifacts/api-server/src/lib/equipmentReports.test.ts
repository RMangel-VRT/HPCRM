import { describe, expect, it } from "vitest";
import {
  costRange, lastTwelveMonths, missingDetails, replacementSuggestion, unitFigures, type CostJob, type UnitFigures,
} from "../../../../lib/db/src/equipmentReports";
import { registrationCandidate, registrationFlagPlan } from "./equipmentRegistrationFlags";

const today = "2026-12-26";
const job = (over: Partial<CostJob> = {}): CostJob => ({
  kind: "repair", status: "done", system: "engine", downFrom: null, finishedOn: "2026-06-01",
  hours: null, laborRateCents: 4500, vendorCostCents: null, otherCostCents: null, parts: [], ...over,
});
const truck = { equipmentType: "truck", meterType: null, year: 2020, currentValueCents: 1_000_000 };
const figures = (over: Partial<UnitFigures> = {}): UnitFigures => ({
  totalCents: 0, ourShopCents: 0, outsideCents: 0, repairCents: 0, serviceCents: 0, daysDown: 0, systems: {},
  costPerUseCents: null, finishedEver: 2, ...over,
});
const suggest = (f: Partial<UnitFigures> = {}, unit: Partial<typeof truck> = {}, use: number | null = null) =>
  replacementSuggestion({ ...truck, ...unit }, figures(f), use, today);

describe("unit figures", () => {
  const range = lastTwelveMonths(today);

  it("covers the last 365 days ending today", () => expect(range).toEqual({ from: "2025-12-27", to: today }));

  it("turns each range choice into Colorado calendar days", () => {
    expect(costRange("12m", today)).toEqual(range);
    expect(costRange("year", today)).toEqual({ from: "2026-01-01", to: today });
    expect(costRange("last_year", today)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(costRange("all", today)).toEqual({ from: "0001-01-01", to: today });
  });

  it("splits cost by shop and kind, counting only finished jobs in range", () => {
    const result = unitFigures(truck, [
      job({ hours: 2, parts: [{ quantity: 2, unitCostCents: 1500 }], downFrom: "2026-05-28" }),
      job({ kind: "service", system: null, vendorCostCents: 20_000, finishedOn: range.from }),
      // A copied old ticket: its total sits in other cost, with no labor rate.
      job({ system: "other", hours: 3, laborRateCents: 0, otherCostCents: 41_250 }),
      job({ finishedOn: "2025-12-26", otherCostCents: 99_999 }),
      job({ status: "next", finishedOn: null, otherCostCents: 99_999 }),
    ], [], range, 4500);
    expect(result).toMatchObject({
      totalCents: 73_250, outsideCents: 20_000, ourShopCents: 53_250, repairCents: 53_250, serviceCents: 20_000,
      daysDown: 4, systems: { engine: 1 }, finishedEver: 4,
    });
  });

  it("prices a mile only from readings 90 days and 1,000 miles apart", () => {
    const reading = (readOn: string, value: number) => ({ meterType: "miles", value, readOn, source: "check", createdAt: readOn });
    const perUse = (a: ReturnType<typeof reading>, b: ReturnType<typeof reading>) =>
      unitFigures(truck, [job({ otherCostCents: 50_000 })], [a, b], range, 4500).costPerUseCents;
    expect(perUse(reading("2026-01-01", 10_000), reading("2026-04-01", 11_000))).toBe(50);
    expect(perUse(reading("2026-01-01", 10_000), reading("2026-03-31", 11_000))).toBeNull();
    expect(perUse(reading("2026-01-01", 10_000), reading("2026-04-01", 10_999))).toBeNull();
  });
});

describe("replacement points", () => {
  it("scores age at exactly the expected age", () => {
    expect(suggest({}, { year: 2014 }).points).toBe(1);
    expect(suggest({}, { year: 2015 }).points).toBe(0);
  });
  it("scores use at exactly the expected miles or hours", () => {
    expect(suggest({}, {}, 200_000).points).toBe(1);
    expect(suggest({}, {}, 199_999).points).toBe(0);
    expect(suggest({}, { equipmentType: "mower", year: 2026 }, 3000).points).toBe(1);
    expect(suggest({}, { equipmentType: "trailer" }, 999_999).points).toBe(0);
  });
  it("scores repair cost at exactly 15% and 30%, never both", () => {
    expect(suggest({ repairCents: 149_999 }).points).toBe(0);
    expect(suggest({ repairCents: 150_000 }).points).toBe(1);
    expect(suggest({ repairCents: 299_999 }).points).toBe(1);
    expect(suggest({ repairCents: 300_000 }).points).toBe(2);
  });
  it("scores 10 days down and a system repaired twice", () => {
    expect(suggest({ daysDown: 9 }).points).toBe(0);
    expect(suggest({ daysDown: 10 }).points).toBe(1);
    expect(suggest({ systems: { engine: 1, brakes: 1 } }).points).toBe(0);
    expect(suggest({ systems: { engine: 2 } }).points).toBe(1);
  });
  it("names the verdict and what is missing", () => {
    expect(suggest({ daysDown: 10 }).verdict).toBe("keep");
    expect(suggest({ daysDown: 10, systems: { engine: 2 } }).verdict).toBe("watch");
    expect(suggest({ daysDown: 10, systems: { engine: 2 }, repairCents: 300_000 }).verdict).toBe("replace");
    expect(suggest({ finishedEver: 1, daysDown: 40, repairCents: 900_000 }, { year: 2000 }).verdict).toBe("new");
    // Routine service never counts against a unit.
    expect(suggest({ serviceCents: 900_000, totalCents: 900_000 }).points).toBe(0);
    expect(suggest({ repairCents: 900_000 }, { year: null as never, currentValueCents: null as never }))
      .toMatchObject({ points: 0, missing: ["year", "value"] });
  });
});

describe("missing details", () => {
  it("asks every unit for a serial and trucks for fuel card and GVWR", () => {
    expect(missingDetails({ equipmentType: "truck" })).toEqual(["serial", "fuelCard", "gvwr"]);
    expect(missingDetails({ equipmentType: "mower" })).toEqual(["serial"]);
  });
});

describe("registration reminders", () => {
  const unit = (date: string | null, over = {}) => ({
    id: "u1", name: "Truck 3", status: "active", licensePlate: "SMP-103",
    registrationExpiration: date ? new Date(`${date}T00:00:00Z`) : null, ...over,
  });
  const key = (date: string) => registrationCandidate(unit(date), today)?.sourceKey;

  it("uses the 60 day, 14 day and expired stages, keeping the calendar day", () => {
    expect(key("2027-02-25")).toBeUndefined();
    expect(key("2027-02-24")).toBe("equipment-reg:u1:2027-02-24:60");
    expect(key("2027-01-09")).toBe("equipment-reg:u1:2027-01-09:14");
    expect(key("2026-12-26")).toBe("equipment-reg:u1:2026-12-26:14");
    expect(registrationCandidate(unit("2026-12-19"), today)).toMatchObject({
      sourceKey: "equipment-reg:u1:2026-12-19:expired", note: expect.stringContaining("expired Dec 19, 2026"),
    });
    expect(registrationCandidate(unit("2026-12-19", { licensePlate: " " }), today)).toBeNull();
    expect(registrationCandidate(unit("2026-12-19", { status: "retired" }), today)).toBeNull();
  });

  const flag = (status: string, resolution: string | null = null) =>
    [{ id: "f1", sourceKey: "equipment-reg:u1:2026-12-19:expired", status, resolution }];

  it("never repeats a flag someone closed", () => {
    for (const history of [flag("resolved"), flag("dismissed"), flag("resolved", "Handled by phone")]) {
      expect(registrationFlagPlan([unit("2026-12-19")], history, today)).toEqual({ create: [], resolve: [] });
    }
  });

  it.each([
    ["Unit retired", unit("2026-12-19", { status: "retired" })],
    ["Plate removed", unit("2026-12-19", { licensePlate: null })],
    ["Registration renewed", unit("2027-12-19")],
  ])("resolves the open flag: %s", (resolution, changed) => {
    expect(registrationFlagPlan([changed], flag("new"), today)).toEqual({ create: [], resolve: [{ id: "f1", resolution }] });
  });

  it("raises it again when the app resolved it and the fact returned", () => {
    expect(registrationFlagPlan([unit("2026-12-19")], flag("resolved", "Unit retired"), today).create).toHaveLength(1);
  });
});
