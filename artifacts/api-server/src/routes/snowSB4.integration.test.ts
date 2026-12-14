// @vitest-environment node
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import {
  companies,
  customers,
  invoices,
  settings,
  snowBillingLines,
  snowEvents,
  snowRunStops,
  snowStopWork,
  snowStormWeather,
  users,
  weatherStationCache,
  pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowBillingRoutes } from "./snowBilling";
import {
  computeSnowfallObserverDates,
  computeStormWeatherWindow,
  extractHourlyStormFacts,
  selectStormSnowfall,
  setStormWeatherFetchOverride,
} from "../services/snowStormWeather";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SB4 storm weather pure helpers", () => {
  it("computes window bounds (start - 3h, end + 12h, or start + 24h + 12h when end is null)", () => {
    const start = new Date("2026-12-02T11:30:00Z");
    const end = new Date("2026-12-02T20:30:00Z");
    const withEnd = computeStormWeatherWindow({ eventStartDateTime: start, eventEndDateTime: end });
    expect(withEnd.startUtc.toISOString()).toBe("2026-12-02T08:30:00.000Z");
    expect(withEnd.endUtc.toISOString()).toBe("2026-12-03T08:30:00.000Z");

    const noEnd = computeStormWeatherWindow({ eventStartDateTime: start, eventEndDateTime: null });
    expect(noEnd.startUtc.toISOString()).toBe("2026-12-02T08:30:00.000Z");
    expect(noEnd.endUtc.toISOString()).toBe("2026-12-03T23:30:00.000Z");

    expect(computeSnowfallObserverDates({ eventStartDateTime: start, eventEndDateTime: end })).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
  });

  it("extracts snow start/end, low temp, peak gust (or wind fallback), and refreeze true/false", () => {
    const refreezeTrue = extractHourlyStormFacts([
      { at: "2026-12-02T11:00:00Z", tempF: 28, windMph: 10, windGustMph: null, windDirDeg: 320, humidityPct: 80, conditions: "Snow", snowing: true },
      { at: "2026-12-02T13:00:00Z", tempF: 22, windMph: 14, windGustMph: 26, windDirDeg: 330, humidityPct: 85, conditions: "Snow", snowing: true },
      { at: "2026-12-02T14:00:00Z", tempF: 20, windMph: 12, windGustMph: null, windDirDeg: 330, humidityPct: 75, conditions: "Cloudy", snowing: false },
      { at: "2026-12-02T15:00:00Z", tempF: 14, windMph: 8, windGustMph: null, windDirDeg: 340, humidityPct: 70, conditions: "Clear", snowing: false },
    ]);
    expect(refreezeTrue).toMatchObject({
      snowStartedAt: new Date("2026-12-02T11:00:00Z"),
      snowEndedAt: new Date("2026-12-02T13:00:00Z"),
      lowTempF: 14,
      peakGustMph: 26,
      refreeze: true,
      hasRain: false,
      hasSnow: true,
      rainBeforeSnow: false,
    });

    const refreezeFalse = extractHourlyStormFacts([
      { at: "2026-12-02T11:00:00Z", tempF: 30, windMph: 18, windGustMph: null, windDirDeg: 300, humidityPct: 80, conditions: "Snow", snowing: true },
      { at: "2026-12-02T12:00:00Z", tempF: 31, windMph: 12, windGustMph: null, windDirDeg: 300, humidityPct: 70, conditions: "Cloudy", snowing: false },
      { at: "2026-12-02T13:00:00Z", tempF: 38, windMph: 10, windGustMph: null, windDirDeg: 290, humidityPct: 60, conditions: "Clear", snowing: false },
    ]);
    expect(refreezeFalse.peakGustMph).toBe(18); // fell back to max windMph
    expect(refreezeFalse.refreeze).toBe(false);
  });

  it("sums snowfall across two observer days, picks nearest within 10 miles, and handles trace/waiting/none_nearby", () => {
    const dates = ["2026-12-02", "2026-12-03"];
    const end = new Date("2026-12-02T20:00:00Z");

    const summed = selectStormSnowfall(
      [
        { name: "TOO FAR", sid: "FAR", lat: 40, lng: -104, distanceMi: 12.5, values: { "2026-12-02": { valueIn: 8, trace: false, accumulated: false } } },
        { name: "MISSING NEAR", sid: "M1", lat: 39.8, lng: -104.9, distanceMi: 0.8, values: {} },
        {
          name: "THORNTON 2.1 NE",
          sid: "CO-AD-1",
          lat: 39.89,
          lng: -104.95,
          distanceMi: 1.4,
          values: {
            "2026-12-02": { valueIn: 2.1, trace: false, accumulated: false },
            "2026-12-03": { valueIn: 1.4, trace: false, accumulated: false },
          },
        },
      ],
      dates,
      end,
      new Date("2026-12-05T12:00:00Z"),
    );
    expect(summed).toMatchObject({
      snowStationId: "CO-AD-1",
      snowStationName: "THORNTON 2.1 NE",
      snowDistanceMi: 10,
      snowfallIn: 3.5,
      snowfallLowIn: 3.5,
      snowfallHighIn: 3.5,
      snowfallObserverCount: 1,
      snowfallFlags: [],
      snowfallStatus: "reported",
    });

    const trace = selectStormSnowfall(
      [{ name: "TRACE STN", sid: "TR", lat: 39.8, lng: -104.9, distanceMi: 2.0, values: { "2026-12-02": { valueIn: 0, trace: true, accumulated: false } } }],
      dates,
      end,
      new Date("2026-12-05T12:00:00Z"),
    );
    expect(trace.snowfallStatus).toBe("trace");
    expect(trace.snowfallIn).toBe(0);

    const waiting = selectStormSnowfall([], dates, end, new Date("2026-12-03T12:00:00Z"));
    expect(waiting.snowfallStatus).toBe("waiting");

    const noneNearby = selectStormSnowfall([], dates, end, new Date("2026-12-05T12:00:00Z"));
    expect(noneNearby.snowfallStatus).toBe("none_nearby");
  });
});

describe("SB4 storm weather refresh, summary edits, and invoice memo wiring", () => {
  const company = randomUUID();
  const actor = randomUUID();
  const aspen = randomUUID();
  const noAddr = randomUUID();
  const checkCust = randomUUID();

  function buildApp(role = "admin") {
    const app = express();
    app.use(express.json(), (req, _res, next) => {
      Object.assign(req, {
        isAuthenticated: () => true,
        user: { id: actor, activeCompanyId: company, activeRole: role, activeTags: [] },
      });
      next();
    });
    registerSnowBillingRoutes(app);
    return app;
  }

  beforeAll(async () => {
    const ddl = readFileSync(
      new URL("../../../../.migration-backup/migrations/0122_noaa_weather_and_storm_summary.sql", import.meta.url),
      "utf8",
    );
    await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(ddl));

    await db.insert(companies).values({ id: company, name: "Synthetic SB4", slug: company });
    await db.insert(users).values({ id: actor, name: "SB4 Admin", passwordHash: "not-a-login" });
    await db.insert(settings).values({
      companyId: company,
      companyName: "Synthetic SB4",
      featureFlags: JSON.stringify({ invoiceCenter: true }),
    });
    await db.insert(customers).values([
      {
        id: aspen,
        companyId: company,
        name: "Aspen Townhomes",
        street: "100 Aspen Way",
        city: "Aurora",
        state: "CO",
        zip: "80012",
        locationLat: 39.7392,
        locationLng: -104.8803,
      },
      {
        id: checkCust,
        companyId: company,
        name: "College Hills",
        street: "200 Hill Rd",
        city: "Westminster",
        state: "CO",
        zip: "80031",
        locationLat: 39.8367,
        locationLng: -105.0372,
      },
      {
        id: noAddr,
        companyId: company,
        name: "Blank Address Property",
        street: "",
        city: "",
        state: "",
        zip: "",
      },
    ]);
  }, 60_000);

  afterEach(() => {
    setStormWeatherFetchOverride(null);
  });

  afterAll(async () => {
    setStormWeatherFetchOverride(null);
    await db.delete(companies).where(eq(companies.id, company));
    await db.delete(users).where(eq(users.id, actor));
    await db.delete(weatherStationCache).where(inArray(weatherStationCache.lat4, ["39.7392", "39.8367"]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("isolates per-customer failures, preserves edited summaries on refresh, populates draft memo on create, and syncs edits to drafts only", async () => {
    const [event] = await db.insert(snowEvents).values({
      companyId: company,
      createdByUserId: actor,
      eventName: "Dec 2 storm",
      snowRange: '2-4"',
      eventStartDateTime: new Date("2026-12-02T11:30:00Z"),
      eventEndDateTime: new Date("2026-12-02T20:30:00Z"),
      status: "locked",
    }).returning();

    const [stop] = await db.insert(snowRunStops).values({
      companyId: company,
      snowEventId: event.id,
      customerId: aspen,
      teamId: null,
      sortOrder: 0,
      status: "done",
      enteredByOffice: true,
      iceMeltLbs: "400",
      methods: ["hand"],
    }).returning();

    await db.insert(snowStopWork).values({
      companyId: company,
      stopId: stop.id,
      method: "hand",
      people: 8,
      hours: 6,
      createdById: actor,
    });

    await db.insert(snowBillingLines).values([
      {
        companyId: company,
        snowEventId: event.id,
        customerId: aspen,
        kind: "service",
        stopId: stop.id,
        method: "hand",
        rateKey: "rate_hand_shovel",
        description: "Hand shovel",
        quantity: "48",
        unit: "HR",
        rateCents: 7500,
      },
      {
        companyId: company,
        snowEventId: event.id,
        customerId: checkCust,
        kind: "check",
        description: "Accumulation check",
        quantity: "1",
        unit: "EA",
        rateCents: 7500,
      },
      {
        companyId: company,
        snowEventId: event.id,
        customerId: noAddr,
        kind: "check",
        description: "Accumulation check",
        quantity: "1",
        unit: "EA",
        rateCents: 7500,
      },
    ]);

    let snowDepth = "3.5";
    setStormWeatherFetchOverride(
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/points/")) {
          return jsonResponse({ properties: { observationStations: "https://api.weather.gov/stations/mock" } });
        }
        if (url.includes("/stations/mock")) {
          return jsonResponse({
            features: [
              { geometry: { coordinates: [-104.88, 39.74] }, properties: { stationIdentifier: "KDEN", name: "Denver International Airport" } },
            ],
          });
        }
        if (url.includes("ghcnh-station-list.csv")) {
          return new Response(
            [
              "GHCN_ID,LATITUDE,LONGITUDE,ELEVATION,STATE,NAME,GSN,(US)HCN_(US)CRN,WMO_ID,ICAO,ISO_CODE",
              "USW00003017,39.7400,-104.8800,1650.2,CO,\"DENVER INTL AP\",,,72565,KDEN,US",
            ].join("\n"),
            { status: 200 },
          );
        }
        if (url.includes("GHCNh_USW00003017_")) {
          const psv = [
            "DATE|Report_Type|temperature|wind_speed|wind_gust|wind_direction|relative_humidity|precipitation|pres_wx_MW1|pres_wx_AW1|pres_wx_AU1",
            "2026-12-02T11:10:00|FM-15|-5.0|5.0|11.2|320|82|1.0|SN:71||",
            "2026-12-02T20:30:00|FM-15|-10.0|4.0||320|85|0.8|SN:71||",
            "2026-12-02T22:00:00|FM-15|-8.0|3.0||320|80|0.0|||",
            "2026-12-02T23:00:00|FM-15|-9.0|3.0||320|78|0.0|||",
          ].join("\n");
          return new Response(psv, { status: 200 });
        }
        if (url.includes("/observations")) {
          return jsonResponse({
            features: [
              { properties: { timestamp: "2026-12-02T11:10:00Z", temperature: { value: -5, unitCode: "wmoUnit:degC" }, windGust: { value: 40.23, unitCode: "wmoUnit:km_h-1" }, textDescription: "Snow" } },
              { properties: { timestamp: "2026-12-02T20:30:00Z", temperature: { value: -10, unitCode: "wmoUnit:degC" }, textDescription: "Snow" } },
              { properties: { timestamp: "2026-12-02T22:00:00Z", temperature: { value: -8, unitCode: "wmoUnit:degC" }, textDescription: "Cloudy" } },
              { properties: { timestamp: "2026-12-02T23:00:00Z", temperature: { value: -9, unitCode: "wmoUnit:degC" }, textDescription: "Clear" } },
            ],
          });
        }
        if (url.includes("data.rcc-acis.org")) {
          return jsonResponse({
            data: [
              { meta: { name: "THORNTON 2.1 NE", ll: [-104.89, 39.75], sids: ["CO-AD-123 10"] }, data: [[snowDepth], ["M"]] },
            ],
          });
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch,
    );

    const app = buildApp();
    const waitForWeather = async () => {
      for (let i = 0; i < 60; i++) {
        const res = await request(app).get(`/api/snow-events/${event.id}/weather`);
        if (res.headers["x-weather-status"] === "done" || res.headers["x-weather-status"] === "failed") {
          return res.body;
        }
        await new Promise(r => setTimeout(r, 50));
      }
      throw new Error("Timed out waiting for background weather refresh");
    };

    const refreshRes = await request(app).post(`/api/snow-events/${event.id}/weather/refresh`);
    expect(refreshRes.status, JSON.stringify(refreshRes.body)).toBe(202);
    const weatherRows = await waitForWeather();
    expect(weatherRows).toHaveLength(3);

    const aspenWeather = weatherRows.find((r: any) => r.customerId === aspen);
    const checkWeather = weatherRows.find((r: any) => r.customerId === checkCust);
    const noAddrWeather = weatherRows.find((r: any) => r.customerId === noAddr);

    expect(aspenWeather).toMatchObject({
      errorCode: null,
      snowfallStatus: "reported",
      snowfallIn: 3.5,
      lowTempF: 14,
      refreeze: true,
      summaryEdited: false,
    });
    expect(aspenWeather.summaryText).toContain("Our crew of 8 cleared walks and entries for 6 hours and applied 400 lb of ice melt.");
    expect(checkWeather.summaryText).toContain("Our crew checked and measured the property; no plowing or shoveling was needed.");
    expect(noAddrWeather).toMatchObject({ errorCode: "no_location" });

    // Create snow invoices: memo should come from summaryText.
    const createRes = await request(app).post(`/api/snow-events/${event.id}/invoices`);
    expect(createRes.status, JSON.stringify(createRes.body)).toBe(201);
    expect(createRes.body.created).toBe(3);

    const createdInvoices = await db.select().from(invoices).where(inArray(invoices.id, createRes.body.invoiceIds));
    const aspenInv = createdInvoices.find(i => i.customerId === aspen)!;
    const checkInv = createdInvoices.find(i => i.customerId === checkCust)!;
    expect(aspenInv.memo).toBe(aspenWeather.summaryText);
    expect(checkInv.memo).toBe(checkWeather.summaryText);

    // Simulate issuing College Hills' invoice; Aspen remains a draft.
    await db.update(invoices).set({ status: "issued" }).where(eq(invoices.id, checkInv.id));

    // Edit both summaries on Review.
    const editAspen = await request(app)
      .patch(`/api/snow-events/${event.id}/weather/${aspen}`)
      .send({ summaryText: "Custom edited Aspen storm summary." });
    expect(editAspen.status).toBe(200);
    expect(editAspen.body).toMatchObject({ summaryText: "Custom edited Aspen storm summary.", summaryEdited: true });

    const editCheck = await request(app)
      .patch(`/api/snow-events/${event.id}/weather/${checkCust}`)
      .send({ summaryText: "Attempted edit after issue." });
    expect(editCheck.status).toBe(200);

    // Draft invoice memo is synced; issued invoice memo is untouched!
    const [aspenInvAfter] = await db.select().from(invoices).where(eq(invoices.id, aspenInv.id));
    const [checkInvAfter] = await db.select().from(invoices).where(eq(invoices.id, checkInv.id));
    expect(aspenInvAfter.memo).toBe("Custom edited Aspen storm summary.");
    expect(checkInvAfter.memo).toBe(checkWeather.summaryText);

    // Refresh weather again with updated snowfall: edited Aspen summary must NOT be overwritten.
    snowDepth = "4.2";
    const refresh2 = await request(app).post(`/api/snow-events/${event.id}/weather/refresh`);
    expect(refresh2.status).toBe(202);
    const weatherRows2 = await waitForWeather();
    const aspenAfterRefresh = weatherRows2.find((r: any) => r.customerId === aspen);
    expect(aspenAfterRefresh.summaryText).toBe("Custom edited Aspen storm summary.");
    expect(aspenAfterRefresh.summaryEdited).toBe(true);
    expect(aspenAfterRefresh.weatherUpdatedAfterEdit).toBe(true);
    expect(aspenAfterRefresh.generatedSummaryText).toContain('measured about 4.2"');

    // Reset to generated restores the new text and updates the draft memo.
    const resetRes = await request(app)
      .patch(`/api/snow-events/${event.id}/weather/${aspen}`)
      .send({ resetToGenerated: true });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.summaryEdited).toBe(false);
    expect(resetRes.body.weatherUpdatedAfterEdit).toBe(false);
    expect(resetRes.body.summaryText).toContain('measured about 4.2"');

    const [aspenInvReset] = await db.select().from(invoices).where(eq(invoices.id, aspenInv.id));
    expect(aspenInvReset.memo).toBe(resetRes.body.summaryText);

    // Clean up weather rows for this synthetic storm
    await db.delete(snowStormWeather).where(eq(snowStormWeather.snowEventId, event.id));
  }, 60_000);
});
