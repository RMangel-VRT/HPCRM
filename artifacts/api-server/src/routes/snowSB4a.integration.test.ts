// @vitest-environment node
import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  agreements,
  agreementTerms,
  companies,
  customers,
  seasons,
  settings,
  snowBillingLines,
  snowEventLog,
  snowEvents,
  snowRunStops,
  snowStopWork,
  termRates,
  users,
  weatherStationCache,
} from "@workspace/db";
import { db } from "../db";
import { registerSnowBillingRoutes } from "./snowBilling";
import {
  refreshStormWeather,
  setStormWeatherFetchOverride,
} from "../services/snowStormWeather";

const createdCompanyIds: string[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function buildApp(companyId: string, userId: string, role: string, canSeeBilling = true) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).isAuthenticated = () => true;
    (req as any).user = {
      id: userId,
      activeCompanyId: companyId,
      activeRole: role,
      accessRole: role,
      billingAccess: canSeeBilling,
    };
    next();
  });
  registerSnowBillingRoutes(app);
  return app;
}

async function seedCompanyAndUser() {
  const companyId = `sb4a-${crypto.randomUUID()}`;
  const userId = `sb4a-u-${crypto.randomUUID()}`;
  createdCompanyIds.push(companyId);

  await db.insert(companies).values({ id: companyId, name: "SB4a Test Co", slug: companyId });
  await db.insert(users).values({
    id: userId,
    name: "SB4a Tester",
    passwordHash: "not-a-login",
  });
  await db.insert(settings).values({
    companyId,
    companyName: "SB4a Test Co",
    featureFlags: JSON.stringify({ invoiceCenter: true }),
  });

  const [season] = await db
    .insert(seasons)
    .values({
      companyId,
      name: "2026-27 Snow",
      startDate: "2026-10-01",
      endDate: "2027-05-31",
    })
    .returning();

  return { companyId, userId, seasonId: season.id };
}

async function waitForWeatherStatus(
  app: express.Express,
  eventId: string,
  expected: Array<"done" | "failed"> = ["done", "failed"],
) {
  for (let i = 0; i < 80; i++) {
    const res = await request(app).get(`/api/snow-events/${eventId}/weather`);
    const st = res.headers["x-weather-status"];
    if (st && expected.includes(st as any)) {
      return { status: st, rows: res.body };
    }
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error("Timed out waiting for weather status");
}

afterEach(() => {
  setStormWeatherFetchOverride(null);
});

afterAll(async () => {
  if (createdCompanyIds.length > 0) {
    await db.delete(companies).where(inArray(companies.id, createdCompanyIds));
  }
  await db.delete(weatherStationCache).where(eq(weatherStationCache.lat4, "999.0000"));
});

describe("SB4a: GHCNh refresh memoization, concurrency, background build, and locked storm date edits", () => {
  it("memoizes hourly station downloads (1 per station across 12 customers), runs 4 at a time, and keeps hourly facts when ACIS fails", async () => {
    const { companyId, userId, seasonId } = await seedCompanyAndUser();

    // Seed 12 properties mapped to 3 distinct coordinates/stations
    const coords = [
      { lat: 39.85, lng: -104.67, icao: "KDEN", ghcn: "USW00003017", name: "Denver Intl" },
      { lat: 39.57, lng: -104.85, icao: "KAPA", ghcn: "USW00093067", name: "Centennial" },
      { lat: 39.91, lng: -105.12, icao: "KBJC", ghcn: "USW00000099", name: "Rocky Mountain Metro" },
    ];

    const custIds: string[] = [];
    for (let i = 0; i < 12; i++) {
      const c = coords[i % 3];
      const [cust] = await db
        .insert(customers)
        .values({
          companyId,
          name: `Property ${String(i + 1).padStart(2, "0")}`,
          street: `${100 + i} Main St`,
          city: "Denver",
          state: "CO",
          zip: "80202",
          locationLat: c.lat,
          locationLng: c.lng,
        })
        .returning();
      custIds.push(cust.id);
    }

    const [event] = await db
      .insert(snowEvents)
      .values({
        companyId,
        seasonId,
        eventName: "Dec 5 Storm",
        eventStartDateTime: new Date("2026-12-05T12:00:00Z"),
        eventEndDateTime: new Date("2026-12-06T02:00:00Z"),
        snowRange: '2-4"',
        status: "locked",
        entryMode: "log",
        createdByUserId: userId,
      })
      .returning();

    // Seed one check line per customer so refreshStormWeather processes all 12
    await db.insert(snowBillingLines).values(
      custIds.map((cid, idx) => ({
        companyId,
        snowEventId: event.id,
        customerId: cid,
        kind: "check" as const,
        description: "Accumulation check – Dec 5, 2026",
        detail: "Storm near trigger",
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

    const psvDownloads = new Map<string, number>();
    let activeWorkers = 0;
    let maxWorkers = 0;
    let acisCalls = 0;

    const csv = [
      "GHCN_ID,LATITUDE,LONGITUDE,ELEVATION,STATE,NAME,GSN,(US)HCN_(US)CRN,WMO_ID,ICAO,ISO_CODE",
      "USW00003017,39.8500,-104.6700,1650,CO,\"DENVER INTL\",,,72565,KDEN,US",
      "USW00093067,39.5700,-104.8500,1790,CO,\"CENTENNIAL\",,,72466,KAPA,US",
      "USW00000099,39.9100,-105.1200,1720,CO,\"ROCKY MTN\",,,,KBJC,US",
    ].join("\n");

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/points/")) {
        activeWorkers++;
        maxWorkers = Math.max(maxWorkers, activeWorkers);
        await new Promise(r => setTimeout(r, 20));
        activeWorkers--;
        const match = url.match(/\/points\/([^,]+),(.+)$/);
        const lat = Number(match?.[1] ?? 39.85);
        const target = coords.reduce((best, c) =>
          Math.abs(c.lat - lat) < Math.abs(best.lat - lat) ? c : best,
        );
        return jsonResponse({ properties: { observationStations: `https://api.weather.gov/stations/${target.icao}` } });
      }
      if (url.includes("/stations/K")) {
        const icao = url.split("/").pop()!;
        const c = coords.find(x => x.icao === icao)!;
        return jsonResponse({
          features: [{ geometry: { coordinates: [c.lng, c.lat] }, properties: { stationIdentifier: c.icao, name: c.name } }],
        });
      }
      if (url.includes("ghcnh-station-list.csv")) {
        return new Response(csv, { status: 200 });
      }
      if (url.includes("/by-year/")) {
        const m = url.match(/GHCNh_([^_]+)_/);
        const id = m?.[1] ?? "unknown";
        psvDownloads.set(id, (psvDownloads.get(id) ?? 0) + 1);
        await new Promise(r => setTimeout(r, 20));
        const psv = [
          "DATE|Report_Type|temperature|wind_speed|wind_gust|pres_wx_AW1",
          "2026-12-05T13:53:00|FM-15|-4.0|5.0|10.0|-SN:03",
          "2026-12-05T18:53:00|FM-15|-6.0|4.0||SN:71",
        ].join("\n");
        return new Response(psv, { status: 200 });
      }
      if (url.includes("data.rcc-acis.org")) {
        acisCalls++;
        // Simulate ACIS failure: must NOT fail the whole property!
        return new Response("ACIS down", { status: 503 });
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

    expect(rows).toHaveLength(12);
    // Exact 3 GHCNh downloads (1 per station) across 12 properties
    expect(psvDownloads.size).toBe(3);
    for (const count of psvDownloads.values()) {
      expect(count).toBe(1);
    }
    // Concurrency capped at 4; one ACIS logical call (2 HTTP attempts with 5xx retry)
    expect(maxWorkers).toBeGreaterThan(1);
    expect(maxWorkers).toBeLessThanOrEqual(4);
    expect(acisCalls).toBe(2);

    // ACIS failed, yet every property saved hourly facts with none_nearby & acis_failed flag
    for (const row of rows) {
      expect(row.errorCode).toBeNull();
      expect(row.obsStationId).toBeTruthy();
      expect(row.lowTempF).toBe(21);
      expect(row.snowfallStatus).toBe("none_nearby");
      expect(row.snowfallFlags).toContain("acis_failed");
      expect(row.errorMessage).toContain("ACIS");
      expect(row.summaryText).toContain("No official snowfall report was available within 10 miles.");
    }

    // Status transitioned to done
    const [ev] = await db.select().from(snowEvents).where(eq(snowEvents.id, event.id));
    expect(ev.weatherStatus).toBe("done");
  }, 30_000);

  it("responds to POST /billing/build before slow weather finishes, returns 409 on concurrent refresh, and supports PATCH /dates on locked uninvoiced storms", async () => {
    const { companyId, userId, seasonId } = await seedCompanyAndUser();

    const [cust] = await db
      .insert(customers)
      .values({
        companyId,
        name: "Aspen Townhomes",
        street: "100 Aspen Way",
        city: "Denver",
        state: "CO",
        zip: "80202",
        locationLat: 39.85,
        locationLng: -104.67,
      })
      .returning();

    const [agreement] = await db
      .insert(agreements)
      .values({ companyId, customerId: cust.id })
      .returning();
    const [term] = await db
      .insert(agreementTerms)
      .values({
        companyId,
        agreementId: agreement.id,
        seasonLabel: "2026-27 Snow",
        line: "snow" as const,
        billingType: "time_and_materials" as const,
        status: "active" as const,
        startDate: "2026-10-01",
        endDate: "2027-05-31",
        snowPricing: "time_and_materials" as const,
      })
      .returning();
    await db.insert(termRates).values({
      companyId,
      termId: term.id,
      rateKey: "rate_hand_shovel",
      line: "snow",
      category: "snow",
      label: "Hand shovel",
      priceCents: 7500,
      unit: "HR",
      sortOrder: 1,
    });

    const [event] = await db
      .insert(snowEvents)
      .values({
        companyId,
        seasonId,
        eventName: "Light Snow - partial Service",
        eventStartDateTime: new Date("2026-12-02T12:00:00Z"),
        eventEndDateTime: new Date("2026-12-02T18:00:00Z"),
        snowRange: '2-4"',
        status: "locked",
        entryMode: "log",
        accumulationCheckEnabled: true,
        accumulationCheckCents: 7500,
        accumulationCheckScope: "all",
        createdByUserId: userId,
      })
      .returning();

    const [stop] = await db
      .insert(snowRunStops)
      .values({
        companyId,
        snowEventId: event.id,
        teamId: null,
        customerId: cust.id,
        methods: ["hand"],
        sortOrder: 1,
        status: "done",
        enteredByOffice: true,
      })
      .returning();

    await db.insert(snowStopWork).values({
      companyId,
      stopId: stop.id,
      method: "hand",
      people: 4,
      hours: 3,
      createdById: userId,
    });

    // Hold the weather fetch on a deferred promise so we deterministically prove
    // POST /billing/build responds BEFORE weather finishes and concurrent refresh returns 409.
    let weatherBlocked = true;
    let releaseWeather!: () => void;
    const weatherGate = new Promise<void>(resolve => {
      releaseWeather = resolve;
    });
    const csv = [
      "GHCN_ID,LATITUDE,LONGITUDE,ELEVATION,STATE,NAME,GSN,(US)HCN_(US)CRN,WMO_ID,ICAO,ISO_CODE",
      "USW00003017,39.8500,-104.6700,1650,CO,\"DENVER INTL\",,,72565,KDEN,US",
    ].join("\n");

    setStormWeatherFetchOverride(
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (weatherBlocked && (url.includes("/points/") || url.includes("/by-year/"))) {
          await weatherGate;
        }
        if (url.includes("/points/")) {
          return jsonResponse({ properties: { observationStations: "https://api.weather.gov/stations/KDEN" } });
        }
        if (url.includes("/stations/KDEN")) {
          return jsonResponse({
            features: [{ geometry: { coordinates: [-104.67, 39.85] }, properties: { stationIdentifier: "KDEN", name: "Denver Intl" } }],
          });
        }
        if (url.includes("ghcnh-station-list.csv")) {
          return new Response(csv, { status: 200 });
        }
        if (url.includes("/by-year/")) {
          const psv = [
            "DATE|Report_Type|temperature|wind_speed|pres_wx_AW1",
            "2026-12-02T13:53:00|FM-15|-5.0|4.0|-SN:03",
            "2026-12-05T13:53:00|FM-15|-3.0|5.0|SN:71",
          ].join("\n");
          return new Response(psv, { status: 200 });
        }
        if (url.includes("data.rcc-acis.org")) {
          return jsonResponse({
            data: [{ meta: { name: "DENVER 1.0 N", ll: [-104.67, 39.86], sids: ["CO-1 10"] }, data: [["2.0"], ["M"]] }],
          });
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch,
    );

    const app = buildApp(companyId, userId, "admin", true);

    // 1. POST /billing/build returns immediately while weatherGate is still blocked
    const buildRes = await request(app).post(`/api/snow-events/${event.id}/billing/build`);
    expect(buildRes.status).toBe(200);
    expect(buildRes.body.weatherStatus).toBe("running");

    // 2. Concurrent POST /weather/refresh while running gets 409
    const dupRes = await request(app).post(`/api/snow-events/${event.id}/weather/refresh`);
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.message).toContain("Weather is already being pulled");

    // Release the weather gate and verify background refresh finishes with rows saved
    weatherBlocked = false;
    releaseWeather();
    const afterBuild = await waitForWeatherStatus(app, event.id, ["done"]);
    expect(afterBuild.status).toBe("done");
    expect(afterBuild.rows).toHaveLength(1);

    // Edit the service line so we verify PATCH /dates keeps edits and flags storm_date_changed
    const serviceLine = buildRes.body.customers[0].lines[0];
    const editRes = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/lines/${serviceLine.id}`)
      .send({ quantity: "10.00" });
    expect(editRes.status).toBe(200);
    expect(editRes.body.edited).toBe(true);

    // 4. Field role is refused on PATCH /dates
    const fieldApp = buildApp(companyId, userId, "field_manager", false);
    const fieldRes = await request(fieldApp)
      .patch(`/api/snow-events/${event.id}/dates`)
      .send({
        eventStartDateTime: "2026-12-05T12:00:00Z",
        eventEndDateTime: "2026-12-06T02:00:00Z",
        reason: "Entered wrong date",
      });
    expect(fieldRes.status).toBe(403);

    // 5. Missing reason is refused (400)
    const noReasonRes = await request(app)
      .patch(`/api/snow-events/${event.id}/dates`)
      .send({
        eventStartDateTime: "2026-12-05T12:00:00Z",
        eventEndDateTime: "2026-12-06T02:00:00Z",
        reason: "   ",
      });
    expect(noReasonRes.status).toBe(400);

    // 6. Changing dates on a locked, uninvoiced storm succeeds
    const datesRes = await request(app)
      .patch(`/api/snow-events/${event.id}/dates`)
      .send({
        eventStartDateTime: "2026-12-05T12:00:00Z",
        eventEndDateTime: "2026-12-06T02:00:00Z",
        reason: "Service actually ran Dec 5–6",
      });
    expect(datesRes.status, JSON.stringify(datesRes.body)).toBe(200);
    expect(datesRes.body.stormDate).toBe("2026-12-05");

    // Unedited check line description regenerated with Dec 5, 2026
    expect(datesRes.body.checks[0].description).toContain("Dec 5, 2026");

    // Edited service line kept its edited quantity and gained storm_date_changed flag
    const updatedService = datesRes.body.customers[0].lines.find((l: any) => l.id === serviceLine.id);
    expect(updatedService.quantity).toBe("10.00");
    expect(updatedService.edited).toBe(true);
    expect(updatedService.flags).toContain("storm_date_changed");

    // Storm log recorded the change
    const logs = await db
      .select()
      .from(snowEventLog)
      .where(and(eq(snowEventLog.companyId, companyId), eq(snowEventLog.snowEventId, event.id)));
    expect(logs.some(l => l.text.includes("Storm dates changed from") && l.text.includes("Service actually ran Dec 5–6"))).toBe(true);

    await waitForWeatherStatus(app, event.id, ["done"]);

    // 7. Once an invoice exists, PATCH /dates returns 409
    const invRes = await request(app).post(`/api/snow-events/${event.id}/invoices`);
    expect(invRes.status).toBe(201);

    const blockedDatesRes = await request(app)
      .patch(`/api/snow-events/${event.id}/dates`)
      .send({
        eventStartDateTime: "2026-12-07T12:00:00Z",
        eventEndDateTime: "2026-12-07T18:00:00Z",
        reason: "Too late",
      });
    expect(blockedDatesRes.status).toBe(409);
    expect(blockedDatesRes.body.message).toContain("Invoices already exist for this storm");
  }, 45_000);
});
