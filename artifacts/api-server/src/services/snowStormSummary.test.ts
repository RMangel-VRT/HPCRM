// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildStormSummary, STORM_SUMMARY_MAX_CHARS } from "./snowStormSummary";

describe("buildStormSummary", () => {
  it("formats the Aspen serviced fixture in Mountain time with area range, work, and ice melt (no station name or distance)", () => {
    const text = buildStormSummary(
      {
        snowStartedAt: "2026-12-02T11:10:00Z", // 4:10 AM MST
        snowEndedAt: "2026-12-02T20:30:00Z", // 1:30 PM MST
        snowStationName: "THORNTON 2.1 NE",
        snowDistanceMi: 5,
        snowfallIn: 4.4,
        snowfallLowIn: 2.7,
        snowfallHighIn: 5.0,
        snowfallObserverCount: 4,
        snowfallFlags: [],
        snowfallStatus: "reported",
        lowTempF: 14,
        peakGustMph: 25,
        refreeze: true,
      },
      {
        isSubTeam: false,
        rows: [{ method: "hand", people: 8, hours: 6 }],
        iceMeltLbs: 400,
      },
      "serviced",
    );

    expect(text).toContain("Snow began around 4:10 AM on Dec 2 and ended near 1:30 PM.");
    expect(text).toContain('Official snowfall reports in the area ranged from about 2.7" to 5".');
    expect(text).not.toContain("Thornton");
    expect(text).not.toContain("mile");
    expect(text).toContain("Temperatures fell to about 14°F, and walks refroze after the snow stopped; winds gusted to about 25 mph.");
    expect(text).toContain("Our crew of 8 cleared walks and entries for 6 hours and applied 400 lb of ice melt.");
    expect(text.length).toBeLessThanOrEqual(STORM_SUMMARY_MAX_CHARS);
    expect(text.toLowerCase()).not.toContain("null");
  });

  it("formats an accumulation-check fixture with and without contract walk trigger", () => {
    const withTriggerRange = buildStormSummary(
      {
        snowStartedAt: "2026-12-02T11:10:00Z",
        snowEndedAt: "2026-12-02T16:00:00Z",
        snowStationName: "Aurora 1.2 W",
        snowDistanceMi: 5,
        snowfallIn: 1.8,
        snowfallLowIn: 1.5,
        snowfallHighIn: 2.1,
        snowfallObserverCount: 3,
        snowfallStatus: "reported",
        lowTempF: 22,
        peakGustMph: 15,
        refreeze: false,
        walkTriggerInches: 2,
      },
      null,
      "check",
    );

    expect(withTriggerRange).toContain('Official snowfall reports in the area ranged from about 1.5" to 2.1", close to the 2" trigger in your contract.');
    expect(withTriggerRange).not.toContain("Aurora");
    expect(withTriggerRange).not.toContain("mile");
    expect(withTriggerRange).toContain("Our crew checked and measured the property; no plowing or shoveling was needed.");
    expect(withTriggerRange).not.toContain("refroze");

    const withoutTriggerSingle = buildStormSummary(
      {
        snowStationName: "Aurora 1.2 W",
        snowDistanceMi: 5,
        snowfallIn: 1.8,
        snowfallLowIn: 1.8,
        snowfallHighIn: 1.8,
        snowfallObserverCount: 2,
        snowfallStatus: "reported",
        walkTriggerInches: null,
      },
      null,
      "check",
    );
    expect(withoutTriggerSingle).toContain('Official snowfall reports in the area measured about 1.8".');
    expect(withoutTriggerSingle).not.toContain("trigger in your contract");
  });

  it("uses single-value wording for one observer or equal low/high, and appends partial_reports note", () => {
    const singleObs = buildStormSummary(
      {
        snowStationName: "LITTLETON 4.7 W",
        snowDistanceMi: 10,
        snowfallIn: 3.2,
        snowfallLowIn: 3.2,
        snowfallHighIn: 3.2,
        snowfallObserverCount: 1,
        snowfallFlags: ["partial_reports"],
        snowfallStatus: "reported",
      },
      null,
      "serviced",
    );
    expect(singleObs).toContain('Official snowfall reports in the area measured about 3.2" (not every observer reported the full storm).');
    expect(singleObs).not.toContain("Littleton");
    expect(singleObs).not.toContain("mile");

    const partialRange = buildStormSummary(
      {
        snowfallIn: 3.0,
        snowfallLowIn: 2.1,
        snowfallHighIn: 4.3,
        snowfallObserverCount: 3,
        snowfallFlags: ["partial_reports"],
        snowfallStatus: "reported",
      },
      null,
      "serviced",
    );
    expect(partialRange).toContain('Official snowfall reports in the area ranged from about 2.1" to 4.3" (not every observer reported the full storm).');
  });

  it("uses 'Our snow team' for sub teams without naming subs or people", () => {
    const text = buildStormSummary(
      { snowfallStatus: "none_nearby" },
      {
        isSubTeam: true,
        rows: [
          { method: "hand", people: 4, hours: 3 },
          { method: "plow", people: 1, hours: 2 },
        ],
        iceMeltLbs: 150,
      },
      "serviced",
    );
    expect(text).toContain("Our snow team of 4 cleared walks and entries for 3 hours, plowed for 2 hours, and applied 150 lb of ice melt.");
  });

  it("handles trace, waiting, none_nearby, and missing hourly facts cleanly without 'null'", () => {
    const trace = buildStormSummary(
      {
        snowStationName: "DENVER 3.0 S",
        snowDistanceMi: 5,
        snowfallIn: 0,
        snowfallLowIn: 0,
        snowfallHighIn: 0,
        snowfallObserverCount: 2,
        snowfallStatus: "trace",
      },
      null,
      "check",
    );
    expect(trace).toContain("Official reports in the area showed only a trace of snow.");
    expect(trace).not.toContain("Denver");
    expect(trace.toLowerCase()).not.toContain("null");
    expect(trace.toLowerCase()).not.toContain("unknown");

    const waiting = buildStormSummary({ snowfallStatus: "waiting" }, null, "check");
    expect(waiting).toContain("Snowfall totals from official observers were not yet reported.");

    const none = buildStormSummary({ snowfallStatus: "none_nearby" }, null, "check");
    expect(none).toContain("No official snowfall report was available within 10 miles.");
  });

  it("never exceeds 700 characters even with verbose station names and many work methods", () => {
    const text = buildStormSummary(
      {
        snowStartedAt: "2026-12-02T11:10:00Z",
        snowEndedAt: "2026-12-03T20:30:00Z",
        snowStationName: "EXTREMELY LONG OFFICIAL COLORADO METEOROLOGICAL OBSERVER STATION NAME ".repeat(8),
        snowDistanceMi: 9.8,
        snowfallIn: 18.5,
        snowfallStatus: "reported",
        lowTempF: -5,
        peakGustMph: 45,
        refreeze: true,
      },
      {
        isSubTeam: false,
        rows: [
          { method: "hand", people: 12, hours: 10 },
          { method: "plow", people: 2, hours: 8 },
          { method: "skid", people: 1, hours: 4 },
          { method: "atv", people: 2, hours: 5 },
          { method: "snowblower", people: 3, hours: 6 },
        ],
        iceMeltLbs: 1200,
      },
      "serviced",
    );
    expect(text.length).toBeLessThanOrEqual(STORM_SUMMARY_MAX_CHARS);
    expect(text.toLowerCase()).not.toContain("null");
  });

  it("includes rain-changed-to-snow, rain-and-snow-mixed, and rain-only sentences while keeping snowfall inches", () => {
    const rainToSnow = buildStormSummary(
      {
        snowStartedAt: "2026-12-05T13:00:00Z",
        snowEndedAt: "2026-12-05T18:00:00Z",
        obsStationName: "Denver Intl",
        snowStationName: "THORNTON 2.1 NE",
        snowDistanceMi: 1.4,
        snowfallIn: 2.2,
        snowfallStatus: "reported",
        hasRain: true,
        hasSnow: true,
        rainBeforeSnow: true,
      },
      null,
      "check",
    );
    expect(rainToSnow).toContain("Rain changed to snow.");
    expect(rainToSnow).toContain('Official snowfall reports in the area measured about 2.2".');

    const mixed = buildStormSummary(
      {
        snowStartedAt: "2026-12-05T13:00:00Z",
        snowEndedAt: "2026-12-05T18:00:00Z",
        obsStationName: "Denver Intl",
        snowStationName: "THORNTON 2.1 NE",
        snowDistanceMi: 1.4,
        snowfallIn: 1.5,
        snowfallStatus: "reported",
        hasRain: true,
        hasSnow: true,
        rainBeforeSnow: false,
      },
      null,
      "check",
    );
    expect(mixed).toContain("Rain and snow mixed.");
    expect(mixed).toContain('Official snowfall reports in the area measured about 1.5".');

    const rainOnly = buildStormSummary(
      {
        obsStationName: "Denver Intl",
        snowStationName: "THORNTON 2.1 NE",
        snowDistanceMi: 1.4,
        snowfallIn: 0.5,
        snowfallStatus: "reported",
        hasRain: true,
        hasSnow: false,
      },
      null,
      "check",
    );
    expect(rainOnly).toContain("Precipitation fell mostly as rain at Denver Intl.");
    expect(rainOnly).toContain('Official snowfall reports in the area measured about 0.5".');
  });
});
