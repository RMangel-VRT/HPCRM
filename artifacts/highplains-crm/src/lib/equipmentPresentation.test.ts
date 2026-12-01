import { describe, expect, it } from "vitest";
import { equipmentDateInput, equipmentDateLabel, equipmentDescription } from "./equipmentPresentation";

describe("equipment presentation", () => {
  it.each([
    [{ year: 2017, make: "Chevrolet", model: "2500", licensePlate: "ABC-123" }, "2017 Chevrolet 2500 · ABC-123"],
    [{ licensePlate: "ABC-123" }, "ABC-123"],
    [{ year: 2017 }, "2017"],
    [{ make: " Ford ", model: "", licensePlate: "  " }, "Ford"],
    [{}, ""],
  ])("formats only the unit's own populated facts: %j", (unit, expected) => {
    expect(equipmentDescription(unit)).toBe(expected);
  });
  it.each(["2027-10-31", "2027-10-31T00:00:00.000Z", new Date("2027-10-31T00:00:00.000Z")])(
    "preserves the calendar date without Denver projection: %s", value => {
      expect(equipmentDateInput(value)).toBe("2027-10-31");
      expect(equipmentDateLabel(value)).toBe("Oct 31, 2027");
    });
  it("keeps dates around daylight-saving and leap-day boundaries", () => {
    for (const day of ["2027-03-14", "2027-11-07", "2028-02-29"]) {
      expect(equipmentDateInput(`${day}T00:00:00.000Z`)).toBe(day);
    }
    expect(equipmentDateInput(null)).toBe("");
    expect(equipmentDateLabel(null)).toBe("-");
  });
});
