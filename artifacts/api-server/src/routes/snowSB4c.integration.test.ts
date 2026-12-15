// @vitest-environment node
import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  companies,
  customers,
  DEFAULT_ACCUMULATION_CHECK_MEMO,
  invoices,
  seasons,
  settings,
  snowBillingLines,
  snowEventLog,
  snowEvents,
  snowRunStops,
  snowStopWork,
  snowStormWeather,
  users,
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

function buildApp(companyId: string, userId: string, role = "admin") {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).isAuthenticated = () => true;
    (req as any).user = {
      id: userId,
      activeCompanyId: companyId,
      activeRole: role,
      accessRole: role,
      billingAccess: true,
    };
    next();
  });
  registerSnowBillingRoutes(app);
  return app;
}

afterEach(() => {
  setStormWeatherFetchOverride(null);
});

afterAll(async () => {
  if (createdCompanyIds.length > 0) {
    await db.delete(companies).where(inArray(companies.id, createdCompanyIds));
  }
});

describe("SB4c: serviced-only weather summaries and fixed check-invoice memo wording", () => {
  it("pulls weather only for serviced properties, cleans stale check-only rows unless issued, sets memos by kind, and syncs wording edits to check-only drafts", async () => {
    const companyId = `sb4c-${crypto.randomUUID()}`;
    const userId = `sb4c-u-${crypto.randomUUID()}`;
    createdCompanyIds.push(companyId);

    await db.insert(companies).values({ id: companyId, name: "SB4c Test Co", slug: companyId });
    await db.insert(users).values({ id: userId, name: "SB4c Admin", passwordHash: "not-a-login" });
    await db.insert(settings).values({
      companyId,
      companyName: "SB4c Test Co",
      featureFlags: JSON.stringify({ invoiceCenter: true }),
    });

    const [season] = await db
      .insert(seasons)
      .values({ companyId, name: "2026-27 Snow", startDate: "2026-10-01", endDate: "2027-05-31" })
      .returning();

    const [servicedCust, bothCust, checkDraftCust, checkIssuedCust] = await db
      .insert(customers)
      .values([
        { companyId, name: "Aspen Serviced", street: "100 Aspen", city: "Aurora", state: "CO", zip: "80012", locationLat: 39.74, locationLng: -104.88 },
        { companyId, name: "Boulder Service+Check", street: "200 Boulder", city: "Boulder", state: "CO", zip: "80301", locationLat: 40.01, locationLng: -105.27 },
        { companyId, name: "Ute Creek Check Draft", street: "300 Ute", city: "Longmont", state: "CO", zip: "80501", locationLat: 40.17, locationLng: -105.10 },
        { companyId, name: "Mesa Check Issued", street: "400 Mesa", city: "Denver", state: "CO", zip: "80202", locationLat: 39.70, locationLng: -104.99 },
      ])
      .returning();

    const [event] = await db
      .insert(snowEvents)
      .values({
        companyId,
        seasonId: season.id,
        eventName: "Dec 5–6 Storm",
        eventStartDateTime: new Date("2026-12-06T00:00:00Z"),
        eventEndDateTime: new Date("2026-12-06T19:00:00Z"),
        snowRange: '2-4"',
        status: "locked",
        entryMode: "log",
        accumulationCheckEnabled: true,
        accumulationCheckCents: 7500,
        accumulationCheckScope: "all",
        createdByUserId: userId,
      })
      .returning();

    const [stop1, stop2] = await db
      .insert(snowRunStops)
      .values([
        { companyId, snowEventId: event.id, teamId: null, customerId: servicedCust.id, methods: ["hand"], sortOrder: 1, status: "done", enteredByOffice: true },
        { companyId, snowEventId: event.id, teamId: null, customerId: bothCust.id, methods: ["hand"], sortOrder: 2, status: "done", enteredByOffice: true },
      ])
      .returning();

    await db.insert(snowStopWork).values([
      { companyId, stopId: stop1.id, method: "hand", people: 4, hours: 3, createdById: userId },
      { companyId, stopId: stop2.id, method: "hand", people: 2, hours: 2, createdById: userId },
    ]);

    await db.insert(snowBillingLines).values([
      { companyId, snowEventId: event.id, customerId: servicedCust.id, kind: "service", stopId: stop1.id, method: "hand", rateKey: "rate_hand_shovel", description: "Hand shovel", quantity: "12.00", unit: "HR", rateCents: 7500, included: true, sortOrder: 1 },
      { companyId, snowEventId: event.id, customerId: bothCust.id, kind: "service", stopId: stop2.id, method: "hand", rateKey: "rate_hand_shovel", description: "Hand shovel", quantity: "4.00", unit: "HR", rateCents: 7500, included: true, sortOrder: 2 },
      { companyId, snowEventId: event.id, customerId: bothCust.id, kind: "check", description: "Accumulation check – Dec 5, 2026", quantity: "1.00", unit: "EA", rateCents: 7500, included: true, sortOrder: 3 },
      { companyId, snowEventId: event.id, customerId: checkDraftCust.id, kind: "check", description: "Accumulation check – Dec 5, 2026", quantity: "1.00", unit: "EA", rateCents: 7500, included: true, sortOrder: 4 },
      { companyId, snowEventId: event.id, customerId: checkIssuedCust.id, kind: "check", description: "Accumulation check – Dec 5, 2026", quantity: "1.00", unit: "EA", rateCents: 7500, included: true, sortOrder: 5 },
    ]);

    // Pre-seed stale check-only weather rows for both check-only customers
    await db.insert(snowStormWeather).values([
      { companyId, snowEventId: event.id, customerId: checkDraftCust.id, snowfallStatus: "reported", summaryText: "Old stale check weather", generatedSummaryText: "Old stale check weather" },
      { companyId, snowEventId: event.id, customerId: checkIssuedCust.id, snowfallStatus: "reported", summaryText: "Preserved issued check weather", generatedSummaryText: "Preserved issued check weather" },
    ]);

    const app = buildApp(companyId, userId, "admin");

    // Create invoices first, then mark Mesa Check Issued as issued before refreshing weather
    const requestedUrls: string[] = [];
    const csv = [
      "GHCN_ID,LATITUDE,LONGITUDE,ELEVATION,STATE,NAME,GSN,(US)HCN_(US)CRN,WMO_ID,ICAO,ISO_CODE",
      "USW00003017,39.7400,-104.8800,1650,CO,\"DENVER INTL\",,,72565,KDEN,US",
    ].join("\n");
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/points/")) {
        return jsonResponse({ properties: { observationStations: "https://api.weather.gov/stations/KDEN" } });
      }
      if (url.includes("/stations/KDEN")) {
        return jsonResponse({
          features: [{ geometry: { coordinates: [-104.88, 39.74] }, properties: { stationIdentifier: "KDEN", name: "Denver Intl" } }],
        });
      }
      if (url.includes("ghcnh-station-list.csv")) return new Response(csv, { status: 200 });
      if (url.includes("/by-year/")) {
        return new Response(
          "DATE|Report_Type|temperature|wind_speed|pres_wx_AW1\n2026-12-06T02:00:00|FM-15|-5.0|4.0|SN:71\n",
          { status: 200 },
        );
      }
      if (url.includes("data.rcc-acis.org")) {
        return jsonResponse({
          data: [
            { meta: { name: "AURORA 1.0 W", ll: [-104.88, 39.74], sids: ["A1 10"] }, data: [["3.0"], ["1.0"]] },
            { meta: { name: "BOULDER 1.0 E", ll: [-105.27, 40.01], sids: ["B1 10"] }, data: [["4.0"], ["2.0"]] },
          ],
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const memCacheMap = new Map<string, { stations: any[]; fetchedAt: Date }>();
    const memCache = {
      async get(lat4: string, lng4: string) { return memCacheMap.get(`${lat4},${lng4}`) ?? null; },
      async set(lat4: string, lng4: string, stations: any[], fetchedAt: Date) { memCacheMap.set(`${lat4},${lng4}`, { stations, fetchedAt }); },
    };

    // First refresh weather for serviced properties (before any invoices exist)
    const rowsBefore = await refreshStormWeather(companyId, event.id, {
      fetchImpl,
      cache: memCache,
      now: new Date("2026-12-15T15:00:00Z"),
    });
    // Only the 2 serviced customers were pulled; check-only customers had NO NOAA calls and stale rows were deleted
    expect(rowsBefore.map(r => r.customerId).sort()).toEqual([servicedCust.id, bothCust.id].sort());
    expect(requestedUrls.some(u => u.includes("40.17") || u.includes("39.70"))).toBe(false);

    // Create invoices for all 4 customers
    const createRes = await request(app).post(`/api/snow-events/${event.id}/invoices`);
    expect(createRes.status, JSON.stringify(createRes.body)).toBe(201);
    expect(createRes.body.created).toBe(4);

    const createdInvs = await db.select().from(invoices).where(inArray(invoices.id, createRes.body.invoiceIds));
    const servicedInv = createdInvs.find(i => i.customerId === servicedCust.id)!;
    const bothInv = createdInvs.find(i => i.customerId === bothCust.id)!;
    const checkDraftInv = createdInvs.find(i => i.customerId === checkDraftCust.id)!;
    const checkIssuedInv = createdInvs.find(i => i.customerId === checkIssuedCust.id)!;

    // Serviced and Service+Check get their weather summaries; check-only get fixed setting memo
    expect(servicedInv.memo).toContain('measured about 4.0"');
    expect(bothInv.memo).toContain('measured about 6.0"');
    expect(checkDraftInv.memo).toBe(DEFAULT_ACCUMULATION_CHECK_MEMO);
    expect(checkIssuedInv.memo).toBe(DEFAULT_ACCUMULATION_CHECK_MEMO);

    // Issue Mesa Check Issued and re-seed stale weather rows for both check-only customers
    await db.update(invoices).set({ status: "issued" }).where(eq(invoices.id, checkIssuedInv.id));
    await db.insert(snowStormWeather).values([
      { companyId, snowEventId: event.id, customerId: checkDraftCust.id, snowfallStatus: "reported", summaryText: "Stale draft row", generatedSummaryText: "Stale draft row" },
      { companyId, snowEventId: event.id, customerId: checkIssuedCust.id, snowfallStatus: "reported", summaryText: "Issued row preserved", generatedSummaryText: "Issued row preserved" },
    ]);

    // Refresh again: draft check-only row is deleted, issued check-only row is preserved!
    await refreshStormWeather(companyId, event.id, {
      fetchImpl,
      cache: memCache,
      now: new Date("2026-12-15T15:05:00Z"),
    });
    const remainingWeather = await db
      .select()
      .from(snowStormWeather)
      .where(and(eq(snowStormWeather.companyId, companyId), eq(snowStormWeather.snowEventId, event.id)));
    const remainingIds = remainingWeather.map(r => r.customerId);
    expect(remainingIds).not.toContain(checkDraftCust.id);
    expect(remainingIds).toContain(checkIssuedCust.id);

    // Edit wording as admin: updates check-only draft only, logs on storm, never touches issued or serviced!
    const newMemo = "Custom check statement: trigger not confirmed to be met upon visit.";
    const patchRes = await request(app)
      .patch("/api/snow/billing-settings")
      .send({ accumulationCheckMemo: newMemo, snowEventId: event.id });
    expect(patchRes.status, JSON.stringify(patchRes.body)).toBe(200);
    expect(patchRes.body.accumulationCheckMemo).toBe(newMemo);

    const afterInvs = await db.select().from(invoices).where(inArray(invoices.id, createRes.body.invoiceIds));
    expect(afterInvs.find(i => i.id === checkDraftInv.id)!.memo).toBe(newMemo);
    expect(afterInvs.find(i => i.id === checkIssuedInv.id)!.memo).toBe(DEFAULT_ACCUMULATION_CHECK_MEMO);
    expect(afterInvs.find(i => i.id === servicedInv.id)!.memo).toBe(servicedInv.memo);
    expect(afterInvs.find(i => i.id === bothInv.id)!.memo).toBe(bothInv.memo);

    // Storm log recorded the wording change
    const logs = await db
      .select()
      .from(snowEventLog)
      .where(and(eq(snowEventLog.companyId, companyId), eq(snowEventLog.snowEventId, event.id)));
    expect(logs.some(l => l.text.toLowerCase().includes("wording"))).toBe(true);

    // Non-admin (office) is refused on PATCH /api/snow/billing-settings
    const officeApp = buildApp(companyId, userId, "office");
    const officeRes = await request(officeApp)
      .patch("/api/snow/billing-settings")
      .send({ accumulationCheckMemo: "Should be forbidden" });
    expect(officeRes.status).toBe(403);
  }, 45_000);
});
