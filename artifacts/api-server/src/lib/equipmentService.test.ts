import { describe, expect, it } from "vitest";
import {
  addMonthsClamped, daysDown, DEFAULT_SERVICE_TASKS, defaultMeterType, estimateReading, JOB_SYSTEMS, jobTotalCents,
  LOOK_OVER_ITEMS, meterTypeOf, nextService, SERVICE_EQUIPMENT_TYPES, taskDue, unitStatusAfterJob,
  type MeterReading, type ServiceRecordInput,
} from "../../../../lib/db/src/equipmentService";

const at = "2026-01-01T00:00:00Z";
const reading = (value: number, readOn: string, extra: Partial<MeterReading> = {}): MeterReading =>
  ({ meterType: "miles", source: "check", createdAt: at, value, readOn, ...extra });
const record = (doneOn: string, meterValue: number | null, taskId = "t"): ServiceRecordInput =>
  ({ taskId, doneOn, meterValue, createdAt: at });
const task = (everyMeter: number | null, everyMonths: number | null, id = "t") => ({ id, name: id, everyMeter, everyMonths });
const truck = { equipmentType: "truck" }, mower = { equipmentType: "mower" }, trailer = { equipmentType: "trailer" };

describe("equipment service math", () => {
  it("matches the worked example", () => {
    const estimate = estimateReading(truck, [reading(61_200, "2026-01-12"), reading(75_100, "2026-12-12")], "2026-12-26")!;
    expect(estimate.rate!.toFixed(2)).toBe("41.62");
    expect(estimate).toMatchObject({ value: 75_683, estimated: true });
    expect(taskDue(truck, task(5000, 6), [record("2026-10-06", 72_400)], estimate))
      .toMatchObject({ dueAt: 77_400, dueDate: "2027-02-06", limit: "meter" });
  });

  it("counts only mowing season across a winter", () => {
    const hours = (value: number, readOn: string) => reading(value, readOn, { meterType: "hours" });
    // April 2 to October 31 is 213 in-season days after April 1.
    const readings = [hours(100, "2026-04-01"), hours(313, "2026-10-31")];
    const winter = estimateReading(mower, readings, "2027-02-01")!;
    expect(winter).toMatchObject({ rate: 1, value: 313, estimated: true });
    expect(estimateReading(mower, readings, "2027-04-10")!.value).toBe(323);
    // Ten more in-season days from October 31 lands on April 10.
    expect(taskDue(mower, task(10, null), [record("2026-10-31", 313)], winter).dueDate).toBe("2027-04-10");
    // A time limit inside winter waits for April 1, in either calendar year.
    for (const done of ["2026-08-15", "2026-10-15"]) {
      expect(taskDue(mower, task(null, 3), [record(done, null)], winter).dueDate).toBe("2027-04-01");
    }
  });

  it("uses the last value when there is only one reading", () => {
    const estimate = estimateReading(truck, [reading(1000, "2026-06-01")], "2026-12-26")!;
    expect(estimate).toMatchObject({ value: 1000, estimated: false, rate: null });
    expect(taskDue(truck, task(5000, 6), [record("2026-06-01", 1000)], estimate))
      .toMatchObject({ dueDate: "2026-12-01", limit: "time", dueAt: null });
    expect(taskDue(truck, task(5000, null), [record("2026-06-01", 1000)], estimate).dueDate).toBeNull();
    // Already past the meter limit: due on the day it was read.
    expect(taskDue(truck, task(5000, null), [record("2025-06-01", -4000)], estimate).dueDate).toBe("2026-06-01");
  });

  it("limits the base reading to 14 through 365 days before the last", () => {
    const last = reading(2000, "2026-12-01");
    for (const [readOn, rated] of [["2025-12-01", true], ["2025-11-30", false], ["2026-11-17", true], ["2026-11-18", false]] as const) {
      expect(estimateReading(truck, [reading(100, readOn), last], "2026-12-01")!.estimated).toBe(rated);
    }
  });

  it("ignores readings before a correction", () => {
    const readings = [reading(90_000, "2026-01-01"), reading(10_000, "2026-03-01", { source: "correction" }),
      reading(11_000, "2026-04-20")];
    expect(estimateReading(truck, readings, "2026-04-20")!.rate).toBe(20);
    expect(estimateReading(truck, readings.slice(0, 2), "2026-05-01")).toMatchObject({ value: 10_000, estimated: false });
  });

  it("has no meter math for a trailer", () => {
    expect(meterTypeOf(trailer)).toBe("none");
    expect(estimateReading(trailer, [reading(5, "2026-01-01")], "2026-12-26")).toBeNull();
    expect(taskDue(trailer, task(null, 12), [record("2026-02-01", null)], null))
      .toMatchObject({ dueDate: "2027-02-01", limit: "time" });
  });

  it("never marks a unit with no records overdue", () => {
    const due = taskDue(truck, task(5000, 6), [], null);
    expect(due).toMatchObject({ needsStart: true, dueDate: null });
    expect(nextService([due], "2099-01-01")).toBeNull();
  });

  it("clamps to the end of the month", () => {
    expect(addMonthsClamped("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonthsClamped("2027-12-31", 2)).toBe("2028-02-29");
    expect(addMonthsClamped("2026-01-31", 3)).toBe("2026-04-30");
    expect(addMonthsClamped("2026-11-15", 2)).toBe("2027-01-15");
  });

  it("switches history when the meter type changes", () => {
    const unit = { equipmentType: "truck", meterType: "hours" };
    const miles = [reading(1000, "2026-01-01"), reading(9000, "2026-06-01")];
    expect(estimateReading(unit, miles, "2026-12-26")).toBeNull();
    expect(estimateReading(unit, [...miles, reading(12, "2026-12-01", { meterType: "hours" })], "2026-12-26"))
      .toMatchObject({ value: 12, estimated: false });
    expect(estimateReading({ equipmentType: "truck", meterType: "none" }, miles, "2026-12-26")).toBeNull();
    expect(defaultMeterType("skid_steer")).toBe("hours");
    expect(defaultMeterType("atv_utv")).toBe("none");
  });

  it("groups tasks done together and states urgency", () => {
    const dues = [["a", "2026-12-01"], ["b", "2027-01-25"], ["c", "2027-01-26"]].map(([id, done]) =>
      taskDue(truck, task(null, 1, id), [record(addMonthsClamped(done, -1), null, id)], null));
    // Overdue: the 30 days run from today, not from the old due date.
    const overdue = nextService(dues, "2026-12-26")!;
    expect(overdue).toMatchObject({ dueDate: "2026-12-01", state: "overdue" });
    expect(overdue.tasks.map(t => t.taskId)).toEqual(["a", "b"]);
    expect(nextService(dues.slice(1), "2027-01-11")!.state).toBe("soon");
    expect(nextService(dues.slice(1), "2027-01-10")!.state).toBe("ok");
    expect(nextService(dues.slice(1), "2027-01-25")!.state).toBe("soon");
  });

  it("ships the default plans", () => {
    const count = (type: string) => DEFAULT_SERVICE_TASKS.filter(t => t.equipmentType === type).length;
    expect(["truck", "other_vehicle", "trailer", "mower", "skid_steer", "atv_utv", "specialty"].map(count))
      .toEqual([4, 4, 2, 3, 3, 2, 1]);
  });
});

describe("EQ2 shop job math", () => {
  it("keeps the look-over list complete for every type", () => {
    expect(Object.keys(LOOK_OVER_ITEMS).sort()).toEqual([...SERVICE_EQUIPMENT_TYPES].sort());
    for (const items of Object.values(LOOK_OVER_ITEMS)) {
      for (const [, system] of items) expect(JOB_SYSTEMS).toContain(system);
    }
  });
  it("decides the unit status after a job closes", () => {
    const job = (status: string, downFrom: string | null = null) => ({ status, downFrom });
    expect(unitStatusAfterJob("retired", [])).toBe("retired");
    expect(unitStatusAfterJob("out_of_service", [job("next", "2026-12-01")])).toBe("out_of_service");
    expect(unitStatusAfterJob("out_of_service", [job("in_shop")])).toBe("in_repair");
    expect(unitStatusAfterJob("in_repair", [job("waiting_parts")])).toBe("in_repair");
    expect(unitStatusAfterJob("out_of_service", [job("next")])).toBe("active");
  });
  it("counts days down for finished repairs only", () => {
    const repair = { kind: "repair", status: "done", downFrom: "2026-12-01", finishedOn: "2026-12-04" };
    expect(daysDown(repair)).toBe(3);
    expect(daysDown({ ...repair, finishedOn: "2026-12-01" })).toBe(1);
    expect(daysDown({ ...repair, kind: "service" })).toBeNull();
    expect(daysDown({ ...repair, status: "canceled" })).toBeNull();
    expect(daysDown({ ...repair, downFrom: null })).toBeNull();
  });
  it("totals parts, time and outside cost with the right rate", () => {
    const job = { status: "in_shop", hours: 1.5, laborRateCents: null, vendorCostCents: 100, otherCostCents: 7 };
    const parts = [{ quantity: 2.5, unitCostCents: 333 }, { quantity: 4, unitCostCents: null }];
    expect(jobTotalCents(job, parts, 4500)).toBe(833 + 6750 + 107);
    expect(jobTotalCents({ ...job, status: "done", laborRateCents: 2000 }, parts, 4500)).toBe(833 + 3000 + 107);
    expect(jobTotalCents({ ...job, status: "canceled" }, parts, 4500)).toBe(0);
  });
});
