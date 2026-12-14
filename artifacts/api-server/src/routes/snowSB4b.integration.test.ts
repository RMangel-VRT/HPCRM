// @vitest-environment node
import crypto from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  companies,
  customers,
  seasons,
  settings,
  snowBillingLines,
  snowEvents,
  users,
} from "@workspace/db";
import { db } from "../db";
import {
  ACIS_BBOX_PAD_DEG,
  ACIS_TIMEOUT_MS,
  dailySnowfall,
  type DailySnowfallStation,
} from "../services/noaaWeather";
import {
  computeSnowfallObserverDates,
  refreshStormWeather,
  selectStormSnowfall,
} from "../services/snowStormWeather";

const createdCompanyIds: string[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeStation(
  name: string,
  sid: string,
  distanceMi: number,
  values: Record<string, number | "T" | "M">,
): DailySnowfallStation {
  const parsed: DailySnowfallStation["values"] = {};
  for (const [d, v] of Object.entries(values)) {
    if (v === "M") continue;
    if (v === "T") {
      parsed[d] = { valueIn: 0, trace: true, accumulated: false };
    } else {
      parsed[d] = { valueIn: v, trace: false, accumulated: false };
    }
  }
  return { name, sid, lat: 39.7, lng: -104.9, distanceMi, values: parsed };
}

afterAll(async () => {
  if (createdCompanyIds.length > 0) {
    await db.delete(companies).where(inArray(companies.id, createdCompanyIds));
  }
});

describe("SB4b: Observer report date overlap (07:00 America/Denver)", () => {
  it("maps Dec 5 5:00 PM – Dec 6 12:00 PM MST to Dec 6 and Dec 7 only", () => {
    // MST is UTC-7: Dec 5 17:00 MST = 2026-12-06T00:00:00Z; Dec 6 12:00 MST = 2026-12-06T19:00:00Z
    const dates = computeSnowfallObserverDates({
      eventStartDateTime: new Date("2026-12-06T00:00:00Z"),
      eventEndDateTime: new Date("2026-12-06T19:00:00Z"),
    });
    expect(dates).toEqual(["2026-12-06", "2026-12-07"]);
  });

  it("maps a 2:00 AM – 6:00 AM MST storm on one day to that day only", () => {
    // Dec 6 02:00 MST = 2026-12-06T09:00:00Z; Dec 6 06:00 MST = 2026-12-06T13:00:00Z
    const dates = computeSnowfallObserverDates({
      eventStartDateTime: new Date("2026-12-06T09:00:00Z"),
      eventEndDateTime: new Date("2026-12-06T13:00:00Z"),
    });
    expect(dates).toEqual(["2026-12-06"]);
  });

  it("excludes the start day when the storm begins at or after 7:00 AM MT", () => {
    // Dec 5 07:00 MST = 2026-12-05T14:00:00Z; Dec 5 11:00 MST = 2026-12-05T18:00:00Z
    const dates = computeSnowfallObserverDates({
      eventStartDateTime: new Date("2026-12-05T14:00:00Z"),
      eventEndDateTime: new Date("2026-12-05T18:00:00Z"),
    });
    expect(dates).toEqual(["2026-12-06"]);
  });
});

describe("SB4b: Area-range snowfall selection (real Dec 14 values and edge cases)", () => {
  const dates = ["2026-12-06", "2026-12-07"];
  const effectiveEnd = new Date("2026-12-06T19:00:00Z");
  const now = new Date("2026-12-14T15:00:00Z");

  it("Aspen: drops Aurora 0.7 WSW (0.6\") as an outlier, giving 2.7–5.0\" from 4 observers", () => {
    const stations = [
      makeStation("AURORA 0.7 WSW", "CO-AR-1", 0.2, { "2026-12-06": "T", "2026-12-07": 0.6 }),
      makeStation("AURORA 2.1 W", "CO-AR-2", 1.8, { "2026-12-06": 1.8, "2026-12-07": 0.9 }),
      makeStation("AURORA 2.1 ESE", "CO-AR-3", 2.1, { "2026-12-06": 3.9, "2026-12-07": 0.6 }),
      makeStation("AURORA 2.7 WSW", "CO-AR-4", 2.5, { "2026-12-06": 3.5, "2026-12-07": 1.5 }),
      makeStation("AURORA 3.3 S", "CO-AR-5", 3.0, { "2026-12-06": 3.6, "2026-12-07": 0.7 }),
    ];

    const res = selectStormSnowfall(stations, dates, effectiveEnd, now);
    expect(res.snowfallStatus).toBe("reported");
    expect(res.snowfallLowIn).toBe(2.7);
    expect(res.snowfallHighIn).toBe(5.0);
    expect(res.snowfallObserverCount).toBe(4);
    expect(res.snowfallIn).toBe(4.4); // median of [2.7, 4.3, 4.5, 5.0]
    expect(res.searchRadiusMi).toBe(5);
    expect(res.droppedOutliers).toEqual([{ name: "Aurora 0.7 WSW", totalIn: 0.6, distanceMi: 0.2 }]);
    expect(res.snowfallFlags).toEqual(['dropped:Aurora 0.7 WSW 0.6"']);
  });

  it("Chestnut: uses the 3 complete observers (2.1–5.4\") with no outlier drop", () => {
    const stations = [
      makeStation("LITTLETON 4.7 W", "CO-JF-1", 0.4, { "2026-12-06": 2.5, "2026-12-07": 1.5 }),
      makeStation("MARSTON", "CO-DV-2", 1.5, { "2026-12-06": 2.1, "2026-12-07": "T" }),
      makeStation("LITTLETON 6.4 W", "CO-JF-3", 2.5, { "2026-12-06": 4.1, "2026-12-07": 1.3 }),
      makeStation("LITTLETON 5.1 WNW", "CO-JF-4", 1.9, { "2026-12-06": "M", "2026-12-07": 1.2 }),
    ];

    const res = selectStormSnowfall(stations, dates, effectiveEnd, now);
    expect(res.snowfallStatus).toBe("reported");
    expect(res.snowfallLowIn).toBe(2.1);
    expect(res.snowfallHighIn).toBe(5.4);
    expect(res.snowfallObserverCount).toBe(3);
    expect(res.snowfallIn).toBe(4.0);
    expect(res.droppedOutliers).toEqual([]);
    expect(res.snowfallFlags).toEqual([]);
  });

  it("Jewell Ridge: uses the 3 complete observers (3.0–6.0\") and skips the incomplete one", () => {
    const stations = [
      makeStation("LAKEWOOD 0.9 SE", "CO-JF-10", 0.9, { "2026-12-06": 2.2, "2026-12-07": 0.8 }),
      makeStation("LAKEWOOD 1.5 WSW", "CO-JF-11", 1.5, { "2026-12-06": 5.0, "2026-12-07": 1.0 }),
      makeStation("LAKEWOOD 2.2 ESE", "CO-JF-12", 2.2, { "2026-12-06": 1.4, "2026-12-07": 2.0 }),
      makeStation("LAKEWOOD 1.2 E", "CO-JF-13", 1.2, { "2026-12-06": 1.8, "2026-12-07": "M" }),
    ];

    const res = selectStormSnowfall(stations, dates, effectiveEnd, now);
    expect(res.snowfallStatus).toBe("reported");
    expect(res.snowfallLowIn).toBe(3.0);
    expect(res.snowfallHighIn).toBe(6.0);
    expect(res.snowfallObserverCount).toBe(3);
    expect(res.snowfallIn).toBe(3.4);
    expect(res.droppedOutliers).toEqual([]);
  });

  it("widens from 5 miles to 10 miles when fewer than 3 complete observers are within 5 miles", () => {
    const stations = [
      makeStation("NEAR 1", "S1", 2.0, { "2026-12-06": 2.0, "2026-12-07": 1.0 }),
      makeStation("NEAR 2", "S2", 4.5, { "2026-12-06": 2.5, "2026-12-07": 1.0 }),
      makeStation("MID 1", "S3", 6.5, { "2026-12-06": 3.0, "2026-12-07": 1.5 }),
      makeStation("TOO FAR", "S4", 11.0, { "2026-12-06": 9.0, "2026-12-07": 1.0 }),
    ];

    const res = selectStormSnowfall(stations, dates, effectiveEnd, now);
    expect(res.searchRadiusMi).toBe(10);
    expect(res.snowDistanceMi).toBe(10);
    expect(res.snowfallObserverCount).toBe(3);
    expect(res.snowfallLowIn).toBe(3.0);
    expect(res.snowfallHighIn).toBe(4.5);
  });

  it("never drops below 2 candidates even when 3 of 4 are outliers", () => {
    // Sorted: [0.0, 0.1, 4.0, 10.0], median = 2.05, half = 1.025, double = 4.1
    // Outliers: 0.0, 0.1, 10.0 (3 of 4). Must keep at least 2 candidates.
    const stations = [
      makeStation("STN A", "A", 1.0, { "2026-12-06": 0.0, "2026-12-07": 0.0 }),
      makeStation("STN B", "B", 1.5, { "2026-12-06": 0.1, "2026-12-07": 0.0 }),
      makeStation("STN C", "C", 2.0, { "2026-12-06": 3.0, "2026-12-07": 1.0 }),
      makeStation("STN D", "D", 2.5, { "2026-12-06": 8.0, "2026-12-07": 2.0 }),
    ];

    const res = selectStormSnowfall(stations, dates, effectiveEnd, now);
    expect(res.snowfallObserverCount).toBe(2);
    expect(res.droppedOutliers).toHaveLength(2);
  });

  it("falls back to partial reports with the partial_reports flag when none are complete within 10 miles", () => {
    const stations = [
      makeStation("PARTIAL A", "P1", 1.5, { "2026-12-06": 2.2, "2026-12-07": "M" }),
      makeStation("PARTIAL B", "P2", 3.5, { "2026-12-06": "M", "2026-12-07": 1.4 }),
    ];

    const res = selectStormSnowfall(stations, dates, effectiveEnd, now);
    expect(res.snowfallStatus).toBe("reported");
    expect(res.snowfallLowIn).toBe(1.4);
    expect(res.snowfallHighIn).toBe(2.2);
    expect(res.snowfallObserverCount).toBe(2);
    expect(res.snowfallFlags).toContain("partial_reports");
  });
});

describe("SB4b: ACIS 30s timeout, abort/5xx retry, and single call for 24 customers", () => {
  it("uses 30s timeout and retries once on AbortError and once on 5xx", async () => {
    expect(ACIS_TIMEOUT_MS).toBe(30_000);

    // Retry on AbortError
    let abortAttempts = 0;
    const abortFetch = vi.fn(async () => {
      abortAttempts++;
      if (abortAttempts === 1) {
        const err = new Error("This operation was aborted");
        err.name = "AbortError";
        throw err;
      }
      return jsonResponse({
        data: [{ meta: { name: "DENVER 1.0 N", ll: [-104.9, 39.7], sids: ["CO-1 10"] }, data: [["3.0"]] }],
      });
    }) as unknown as typeof fetch;

    const afterAbort = await dailySnowfall(39.7, -104.9, ["2026-12-06"], { fetchImpl: abortFetch });
    expect(abortAttempts).toBe(2);
    expect(afterAbort).toHaveLength(1);

    // Retry on 503
    let fiveXxAttempts = 0;
    const fiveXxFetch = vi.fn(async () => {
      fiveXxAttempts++;
      if (fiveXxAttempts === 1) return new Response("unavailable", { status: 503 });
      return jsonResponse({
        data: [{ meta: { name: "DENVER 1.0 N", ll: [-104.9, 39.7], sids: ["CO-1 10"] }, data: [["3.0"]] }],
      });
    }) as unknown as typeof fetch;

    const after5xx = await dailySnowfall(39.7, -104.9, ["2026-12-06"], { fetchImpl: fiveXxFetch });
    expect(fiveXxAttempts).toBe(2);
    expect(after5xx).toHaveLength(1);
  });

  it("makes exactly ONE padded-bbox ACIS call for 24 properties on a Dec 5–6 storm", async () => {
    const companyId = `sb4b-${crypto.randomUUID()}`;
    const userId = `sb4b-u-${crypto.randomUUID()}`;
    createdCompanyIds.push(companyId);

    await db.insert(companies).values({ id: companyId, name: "SB4b 24-Prop Co", slug: companyId });
    await db.insert(users).values({ id: userId, name: "SB4b Tester", passwordHash: "not-a-login" });
    await db.insert(settings).values({
      companyId,
      companyName: "SB4b 24-Prop Co",
      featureFlags: JSON.stringify({ invoiceCenter: true }),
    });
    const [season] = await db
      .insert(seasons)
      .values({ companyId, name: "2026-27 Snow", startDate: "2026-10-01", endDate: "2027-05-31" })
      .returning();

    // Seed 24 properties spanning Aurora (39.71, -104.82) to Littleton (39.61, -105.02)
    const propCoords = Array.from({ length: 24 }, (_, i) => ({
      lat: Number((39.61 + (i % 6) * 0.02).toFixed(4)),
      lng: Number((-105.02 + Math.floor(i / 6) * 0.06).toFixed(4)),
    }));
    const custIds: string[] = [];
    for (let i = 0; i < 24; i++) {
      const [cust] = await db
        .insert(customers)
        .values({
          companyId,
          name: `Snow Property ${String(i + 1).padStart(2, "0")}`,
          street: `${100 + i} Snow Ln`,
          city: "Denver",
          state: "CO",
          zip: "80202",
          locationLat: propCoords[i].lat,
          locationLng: propCoords[i].lng,
        })
        .returning();
      custIds.push(cust.id);
    }

    const [event] = await db
      .insert(snowEvents)
      .values({
        companyId,
        seasonId: season.id,
        eventName: "Dec 5–6 Storm (24 props)",
        eventStartDateTime: new Date("2026-12-06T00:00:00Z"), // Dec 5 5:00 PM MST
        eventEndDateTime: new Date("2026-12-06T19:00:00Z"), // Dec 6 12:00 PM MST
        snowRange: '2-4"',
        status: "locked",
        entryMode: "log",
        createdByUserId: userId,
      })
      .returning();

    await db.insert(snowBillingLines).values(
      custIds.map((cid, idx) => ({
        companyId,
        snowEventId: event.id,
        customerId: cid,
        kind: "check" as const,
        description: "Accumulation check – Dec 5, 2026",
        quantity: "1.00",
        unit: "EA",
        rateCents: 7500,
        computedQuantity: "1.00",
        computedRateCents: 7500,
        edited: false,
        included: true,
        flags: [],
        sortOrder: idx,
      })),
    );

    const acisBodies: any[] = [];
    const csv = [
      "GHCN_ID,LATITUDE,LONGITUDE,ELEVATION,STATE,NAME,GSN,(US)HCN_(US)CRN,WMO_ID,ICAO,ISO_CODE",
      "USW00003017,39.7200,-104.8800,1650,CO,\"DENVER INTL\",,,72565,KDEN,US",
    ].join("\n");

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/points/")) {
        return jsonResponse({ properties: { observationStations: "https://api.weather.gov/stations/KDEN" } });
      }
      if (url.includes("/stations/KDEN")) {
        return jsonResponse({
          features: [{ geometry: { coordinates: [-104.88, 39.72] }, properties: { stationIdentifier: "KDEN", name: "Denver Intl" } }],
        });
      }
      if (url.includes("ghcnh-station-list.csv")) {
        return new Response(csv, { status: 200 });
      }
      if (url.includes("/by-year/")) {
        const psv = [
          "DATE|Report_Type|temperature|wind_speed|wind_gust|pres_wx_AW1",
          "2026-12-06T01:53:00|FM-15|-4.0|5.0|10.0|-SN:03",
          "2026-12-06T12:53:00|FM-15|-6.0|4.0||SN:71",
        ].join("\n");
        return new Response(psv, { status: 200 });
      }
      if (url.includes("data.rcc-acis.org")) {
        acisBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({
          data: [
            { meta: { name: "AURORA 0.7 WSW", ll: [-104.84, 39.71], sids: ["CO-AR-1 10"] }, data: [["T"], ["0.6"]] },
            { meta: { name: "AURORA 2.1 W", ll: [-104.86, 39.70], sids: ["CO-AR-2 10"] }, data: [["1.8"], ["0.9"]] },
            { meta: { name: "AURORA 2.1 ESE", ll: [-104.82, 39.69], sids: ["CO-AR-3 10"] }, data: [["3.9"], ["0.6"]] },
            { meta: { name: "AURORA 2.7 WSW", ll: [-104.87, 39.68], sids: ["CO-AR-4 10"] }, data: [["3.5"], ["1.5"]] },
            { meta: { name: "LITTLETON 4.7 W", ll: [-105.01, 39.62], sids: ["CO-JF-1 10"] }, data: [["2.5"], ["1.5"]] },
            { meta: { name: "MARSTON", ll: [-105.00, 39.64], sids: ["CO-DV-2 10"] }, data: [["2.1"], ["T"]] },
            { meta: { name: "LITTLETON 6.4 W", ll: [-105.02, 39.61], sids: ["CO-JF-3 10"] }, data: [["4.1"], ["1.3"]] },
          ],
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const memCacheMap = new Map<string, { stations: any[]; fetchedAt: Date }>();
    const memCache = {
      async get(lat4: string, lng4: string) { return memCacheMap.get(`${lat4},${lng4}`) ?? null; },
      async set(lat4: string, lng4: string, stations: any[], fetchedAt: Date) {
        memCacheMap.set(`${lat4},${lng4}`, { stations, fetchedAt });
      },
    };

    const rows = await refreshStormWeather(companyId, event.id, {
      fetchImpl,
      cache: memCache,
      now: new Date("2026-12-14T15:00:00Z"),
    });

    expect(rows).toHaveLength(24);
    // Exactly ONE ACIS MultiStnData call for all 24 properties!
    expect(acisBodies).toHaveLength(1);
    const reqBody = acisBodies[0];
    expect(reqBody.sdate).toBe("2026-12-06");
    expect(reqBody.edate).toBe("2026-12-07");
    expect(reqBody.elems).toEqual([{ name: "snow" }]);
    expect(reqBody.meta).toEqual(["name", "ll", "sids"]);
    // Bbox covers min/max coords padded by 0.15°
    const minLng = Math.min(...propCoords.map(c => c.lng)) - ACIS_BBOX_PAD_DEG;
    const minLat = Math.min(...propCoords.map(c => c.lat)) - ACIS_BBOX_PAD_DEG;
    const maxLng = Math.max(...propCoords.map(c => c.lng)) + ACIS_BBOX_PAD_DEG;
    const maxLat = Math.max(...propCoords.map(c => c.lat)) + ACIS_BBOX_PAD_DEG;
    expect(reqBody.bbox).toEqual([
      Number(minLng.toFixed(4)),
      Number(minLat.toFixed(4)),
      Number(maxLng.toFixed(4)),
      Number(maxLat.toFixed(4)),
    ]);

    for (const row of rows) {
      expect(row.errorCode).toBeNull();
      expect(row.errorMessage).toBeNull();
      expect(row.snowfallStatus).toBe("reported");
      expect(row.snowfallObserverCount).toBeGreaterThanOrEqual(3);
      expect(row.snowfallLowIn).toBeGreaterThanOrEqual(2.1);
      expect(row.snowfallHighIn).toBeLessThanOrEqual(5.4);
      expect(row.summaryText).toContain("Official snowfall reports in the area ranged from about");
      expect(row.summaryText).not.toContain("Aurora");
      expect(row.summaryText).not.toContain("Littleton");
    }

    const [ev] = await db.select().from(snowEvents).where(eq(snowEvents.id, event.id));
    expect(ev.weatherStatus).toBe("done");
  }, 45_000);
});
