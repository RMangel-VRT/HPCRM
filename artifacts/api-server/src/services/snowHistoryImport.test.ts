// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ db: {} }));
vi.mock("./qboClient", () => ({ qboRequest: vi.fn() }));

import { addCalendarDays } from "../lib/companyDay";
import { buildStorms, classifySnowLine, dateRange, isSnowItemName, matchInvoice, readSnowfall, winterMonths } from "./snowHistoryImport";
import { defaultWinterRange } from "../../../../lib/db/src/snowGuideContracts";

const OLD = "Snow Removal:Snow Removal (deleted)";

describe("SG1 line classification", () => {
  it.each([
    ["Snow Removal:Check if service needed", "", "check", null],
    ["Snow Removal:Accumulation Check", "", "check", null],
    [OLD, "Check if service needed", "check", null],
    ["Ice Slicer", "", "other", null],
    ["Ice Melt Bucket", "", "other", null],
    ["Snow Removal:Haul Off", "", "other", null],
    ["Snow Removal:Ice Melt Application", "", "work", "ice_melt"],
    ["Snow Removal:Ice Melt", "", "work", "ice_melt_lbs"],
    ["Snow - Shoveling", "", "work", "hand"],
    ["Snow Removal:ATV", "", "work", "atv"],
    ["Skid Loader", "", "work", "skid"],
    ["Snow - Dingo", "", "work", "skid"],
    ["Snow Removal:Snow Blower", "", "work", "snowblower"],
    ["Snow - Plow", "", "work", "plow"],
    ["Snow - Service Truck", "", "work", "plow"],
    ["Snow Removal:Mystery", "", "other", null],
    [OLD, "Hand Shoveler", "work", "hand"],
    [OLD, "PLOW TRUCK", "work", "plow"],
    [OLD, "ATV", "work", "atv"],
    [OLD, "Ice Melt", "work", "ice_melt_lbs"],
    [OLD, "", "other", null],
  ])("%s / %s", (item, description, kind, measure) => {
    expect(classifySnowLine(item, description)).toEqual({ kind, measure });
  });

  it("recognizes snow items by the start of the full name only", () => {
    for (const name of ["Snow Removal:Plow", "Snow - Shovel", "Ice Slicer", "Ice Melt Bucket", "Skid Loader", OLD])
      expect(isSnowItemName(name), name).toBe(true);
    expect(isSnowItemName("Landscape Materials:Trees:Spring Snow")).toBe(false);
  });
});

/** One observer: a value per day, "T" for trace, missing days left out. */
const observer = (values: Record<string, number | "T">) => ({
  values: Object.fromEntries(Object.entries(values).map(([date, v]) =>
    [date, { valueIn: v === "T" ? 0 : v, trace: v === "T", accumulated: false }])),
});
const same = (values: Record<string, number | "T">) => [observer(values), observer(values), observer(values)];

describe("SG1 storm building", () => {
  const dates = dateRange("2023-12-20", "2024-01-20");

  it("joins days across one dry day, splits on two, and spans New Year", () => {
    const storms = buildStorms(same({
      "2023-12-30": 1, "2023-12-31": 0, "2024-01-01": 2, // one dry day: joined, across New Year
      "2024-01-04": 3, // two dry days: a new storm
    }), dates);
    expect(storms.map(s => [s.startDate, s.endDate, s.snowfallIn])).toEqual([
      ["2023-12-30", "2024-01-01", 3], ["2024-01-04", "2024-01-04", 3],
    ]);
  });

  it("adds the 7 AM reporting day once and never to the next storm", () => {
    // The day after each storm is dry by median but one or two observers still report.
    const stations = [
      observer({ "2024-01-05": 2, "2024-01-06": 0, "2024-01-07": 0, "2024-01-08": 1 }),
      observer({ "2024-01-05": 2, "2024-01-06": 0, "2024-01-07": 0, "2024-01-08": 1 }),
      observer({ "2024-01-05": 2, "2024-01-06": 1.5, "2024-01-07": 0, "2024-01-08": 1, "2024-01-09": 0.5 }),
    ];
    const [first, second] = buildStorms(stations, dates);
    expect(first).toMatchObject({ endDate: "2024-01-05", snowfallIn: 2, snowfallLowIn: 2, snowfallHighIn: 3.5, observerCount: 3 });
    expect(second).toMatchObject({ startDate: "2024-01-08", snowfallIn: 1, snowfallHighIn: 1.5 });
  });

  it("ignores trace in the median and drops storms under 0.4 inches", () => {
    expect(buildStorms([observer({ "2024-01-10": "T" }), observer({ "2024-01-10": "T" }), observer({ "2024-01-10": 0 })], dates)).toEqual([]);
    expect(buildStorms(same({ "2024-01-10": 0.3 }), dates)).toEqual([]);
    expect(buildStorms(same({ "2024-01-10": 0.4 }), dates)).toHaveLength(1);
    expect(buildStorms([observer({ "2024-01-10": "T" }), observer({ "2024-01-10": 1 })], dates)[0].snowfallIn).toBe(0.5);
  });
});

describe("SG1 matching", () => {
  const storms = [
    { id: "a", startDate: "2024-01-01", endDate: "2024-01-02" },
    { id: "b", startDate: "2024-01-08", endDate: "2024-01-08" },
  ];
  it("handles one, several and no candidates", () => {
    expect(matchInvoice("2024-01-01", storms)).toEqual({ stormId: "a", matchStatus: "auto" });
    expect(matchInvoice("2024-01-10", storms)).toEqual({ stormId: "b", matchStatus: "needs_review" }); // both: the latest
    expect(matchInvoice("2024-01-11", storms)).toEqual({ stormId: "b", matchStatus: "auto" }); // a ended 9 days earlier
    expect(matchInvoice("2023-12-31", storms)).toEqual({ stormId: null, matchStatus: "needs_review" });
    expect(matchInvoice("2024-02-01", storms)).toEqual({ stormId: null, matchStatus: "needs_review" });
  });
});

describe("SG1 winters", () => {
  it("defaults to five finished winters plus the current one", () => {
    expect(defaultWinterRange("2026-12-28")).toEqual({ fromWinter: 2021, toWinter: 2026 });
    expect(defaultWinterRange("2027-03-01")).toEqual({ fromWinter: 2021, toWinter: 2026 });
    expect(defaultWinterRange("2027-07-01")).toEqual({ fromWinter: 2022, toWinter: 2026 });
  });
  it("reads October to May, one month at a time, up to today", () => {
    expect(winterMonths(2025, 2025, "2027-01-01").map(m => m.label)).toEqual(
      ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]);
    expect(winterMonths(2026, 2026, "2026-12-28").map(m => [m.start, m.end])).toEqual(
      [["2026-10-01", "2026-11-01"], ["2026-11-01", "2026-12-01"], ["2026-12-01", "2027-01-01"]]);
  });
});

describe("SG1 snowfall pulls", () => {
  it("reads more than 60 days in pieces with no day lost, within 25 miles", async () => {
    const asked: { sdate: string; edate: string; bbox: number[] }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      asked.push(body);
      const days = dateRange(body.sdate, body.edate);
      return new Response(JSON.stringify({ data: [
        { meta: { name: "Near", sids: ["near 1"], ll: [-105, 40] }, data: days.map(() => ["0.1"]) },
        { meta: { name: "Twenty miles", sids: ["mid 1"], ll: [-105, 40.29] }, data: days.map(() => ["0.0"]) },
        { meta: { name: "Too far", sids: ["far 1"], ll: [-105, 40.45] }, data: days.map(() => ["9"]) },
      ] }), { status: 200 });
    }) as typeof fetch;
    const dates = dateRange("2023-09-23", "2024-06-01");
    const stations = await readSnowfall(40, -105, dates, { fetchImpl });
    expect(asked.length).toBe(Math.ceil(dates.length / 60));
    expect(asked.every(a => dateRange(a.sdate, a.edate).length <= 60)).toBe(true);
    expect(asked[0].bbox[3] - 40).toBeGreaterThan(25 / 69.2);
    expect(stations.map(s => s.name).sort()).toEqual(["Near", "Twenty miles"]);
    for (const station of stations) expect(Object.keys(station.values)).toHaveLength(dates.length);
    expect(asked[1].sdate).toBe(addCalendarDays(asked[0].edate, 1));
  });
});
