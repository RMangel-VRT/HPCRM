// @vitest-environment node
import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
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
  snowStormWeather,
  termRates,
  users,
} from "@workspace/db";
import { db } from "../db";
import { registerSnowBillingRoutes } from "./snowBilling";

const createdCompanyIds: string[] = [];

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
      billingAccess: role === "admin" || role === "office",
    };
    next();
  });
  registerSnowBillingRoutes(app);
  return app;
}

afterAll(async () => {
  if (createdCompanyIds.length > 0) {
    await db.delete(companies).where(inArray(companies.id, createdCompanyIds));
  }
});

describe("SB4d: Review work edits regenerate lines, totals, and Storm summary in one step", () => {
  it("updates work, minimums, preserved rates, hand-edited summaries, add-work, ice melt lbs, flag dismiss, and enforces refusals", async () => {
    const companyId = `sb4d-${crypto.randomUUID()}`;
    const userId = `sb4d-u-${crypto.randomUUID()}`;
    createdCompanyIds.push(companyId);

    await db.insert(companies).values({ id: companyId, name: "SB4d Test Co", slug: companyId });
    await db.insert(users).values({ id: userId, name: "Randy Owner", passwordHash: "not-a-login" });
    await db.insert(settings).values({
      companyId,
      companyName: "SB4d Test Co",
      featureFlags: JSON.stringify({ invoiceCenter: true }),
    });

    const [season] = await db
      .insert(seasons)
      .values({ companyId, name: "2026-27 Snow", startDate: "2026-10-01", endDate: "2027-05-31" })
      .returning();

    const [aspen] = await db
      .insert(customers)
      .values({
        companyId,
        name: "Aspen Townhomes",
        street: "100 Aspen",
        city: "Aurora",
        state: "CO",
        zip: "80012",
        locationLat: 39.74,
        locationLng: -104.88,
      })
      .returning();

    const [agr] = await db
      .insert(agreements)
      .values({ companyId, customerId: aspen.id })
      .returning();

    const [term] = await db
      .insert(agreementTerms)
      .values({
        companyId,
        agreementId: agr.id,
        seasonLabel: "2026-27 Snow",
        line: "snow",
        billingType: "time_and_materials",
        snowPricing: "time_and_materials",
        status: "active",
        startDate: "2026-10-01",
        endDate: "2027-05-31",
      })
      .returning();

    await db.insert(termRates).values([
      {
        companyId,
        termId: term.id,
        rateKey: "rate_hand_shovel",
        line: "snow",
        category: "Snow",
        label: "Hand shovel",
        unit: "HR",
        priceCents: 7500,
        sortOrder: 1,
      },
      {
        companyId,
        termId: term.id,
        rateKey: "rate_plow_truck",
        line: "snow",
        category: "Snow",
        label: "Plow truck",
        unit: "HR",
        minimum: "3 hour minimum",
        priceCents: 15000,
        sortOrder: 2,
      },
      {
        companyId,
        termId: term.id,
        rateKey: "rate_ice_melt",
        line: "snow",
        category: "Snow",
        label: "Ice melt",
        unit: "lb",
        priceCents: 125,
        sortOrder: 3,
      },
      {
        companyId,
        termId: term.id,
        rateKey: "rate_ice_melt_application",
        line: "snow",
        category: "Snow",
        label: "Ice melt application",
        unit: "HR",
        priceCents: 8500,
        sortOrder: 4,
      },
    ]);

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
        accumulationCheckEnabled: false,
        createdByUserId: userId,
      })
      .returning();

    const [stop] = await db
      .insert(snowRunStops)
      .values({
        companyId,
        snowEventId: event.id,
        teamId: null,
        customerId: aspen.id,
        methods: ["hand", "plow"],
        sortOrder: 1,
        status: "done",
        enteredByOffice: true,
        iceMeltLbs: "400.00",
      })
      .returning();

    const [handWork, plowWork] = await db
      .insert(snowStopWork)
      .values([
        { companyId, stopId: stop.id, method: "hand", people: 8, hours: 4, createdById: userId },
        { companyId, stopId: stop.id, method: "plow", people: 1, hours: 1, createdById: userId },
      ])
      .returning();

    // Seed saved weather row so summary regeneration uses saved facts with zero NOAA calls
    await db.insert(snowStormWeather).values({
      companyId,
      snowEventId: event.id,
      customerId: aspen.id,
      snowfallStatus: "reported",
      snowfallIn: 4.0,
      snowfallLowIn: 3.0,
      snowfallHighIn: 5.0,
      snowfallObserverCount: 3,
      lowTempF: 18,
      peakGustMph: 20,
      refreeze: false,
      summaryText: "Initial summary before Review edit.",
      generatedSummaryText: "Initial summary before Review edit.",
      summaryEdited: false,
    });

    const app = buildApp(companyId, userId, "admin");
    const fieldApp = buildApp(companyId, userId, "crew_supervisor");

    // Initial build
    const buildRes = await request(app).post(`/api/snow-events/${event.id}/billing/build`);
    expect(buildRes.status, JSON.stringify(buildRes.body)).toBe(200);

    // Verify 1-hr plow job with 3-hr minimum shows qty 3.00 and "3-hr minimum applied"
    const initialGroup = buildRes.body.customers.find((g: any) => g.customerId === aspen.id);
    const initialPlow = initialGroup.lines.find((l: any) => l.stopWorkId === plowWork.id);
    expect(initialPlow.quantity).toBe("3.00");
    expect(initialPlow.detail).toContain("3-hr minimum applied");

    const initialHand = initialGroup.lines.find((l: any) => l.stopWorkId === handWork.id);
    const initialIce = initialGroup.lines.find((l: any) => l.kind === "ice_melt");

    // Refusal: direct quantity patch on service or ice_melt line gets 409
    const directQtyService = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/lines/${initialHand.id}`)
      .send({ quantity: "48" });
    expect(directQtyService.status).toBe(409);
    expect(directQtyService.body.message).toContain("Change people, hours or pounds instead");

    const directQtyIce = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/lines/${initialIce.id}`)
      .send({ quantity: "500" });
    expect(directQtyIce.status).toBe(409);

    // Refusal: field roles get 403
    const fieldWorkRes = await request(fieldApp)
      .patch(`/api/snow-events/${event.id}/billing/work/${handWork.id}`)
      .send({ people: 8, hours: 6 });
    expect(fieldWorkRes.status).toBe(403);

    // 1) Correcting hand work: Aspen hand 8 × 4 -> 8 × 6 (on locked storm!)
    const handEditRes = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/work/${handWork.id}`)
      .send({ people: 8, hours: 6 });
    expect(handEditRes.status, JSON.stringify(handEditRes.body)).toBe(200);

    const aspenGroup1 = handEditRes.body.customers.find((g: any) => g.customerId === aspen.id);
    const updatedHand = aspenGroup1.lines.find((l: any) => l.stopWorkId === handWork.id);
    expect(updatedHand.description).toBe("Hand shovel – 8 people × 6 hr");
    expect(updatedHand.detail).toContain("6 hr on site");
    expect(updatedHand.quantity).toBe("48.00");
    expect(updatedHand.amountCents).toBe(360000);
    expect(updatedHand.workCorrectedFrom).toBe("8 × 4 hr");

    const [weather1] = await db
      .select()
      .from(snowStormWeather)
      .where(and(eq(snowStormWeather.snowEventId, event.id), eq(snowStormWeather.customerId, aspen.id)));
    expect(weather1.summaryText).toContain("Our crew of 8 cleared walks and entries for 6 hours");

    const logs1 = await db.select().from(snowEventLog).where(eq(snowEventLog.snowEventId, event.id));
    expect(logs1.some(l => l.text.includes("Review: Aspen Townhomes hand shovel 8 × 4 hr → 8 × 6 hr (Randy)"))).toBe(true);

    // 2) Rate preservation: edit hand rate to $85/hr, then correct hours 6 -> 5; rate stays $85/hr!
    const ratePatchRes = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/lines/${updatedHand.id}`)
      .send({ rateCents: 8500 });
    expect(ratePatchRes.status).toBe(200);

    const handEdit2 = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/work/${handWork.id}`)
      .send({ people: 8, hours: 5 });
    expect(handEdit2.status).toBe(200);
    const updatedHand2 = handEdit2.body.customers[0].lines.find((l: any) => l.stopWorkId === handWork.id);
    expect(updatedHand2.rateCents).toBe(8500);
    expect(updatedHand2.edited).toBe(true);
    expect(updatedHand2.quantity).toBe("40.00");
    expect(updatedHand2.description).toBe("Hand shovel – 8 people × 5 hr");

    // 3) Pounds: 400 -> 500 lb reprices and updates "applied 500 lb of ice melt"
    const iceRes = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/ice/${stop.id}`)
      .send({ lbs: 500 });
    expect(iceRes.status, JSON.stringify(iceRes.body)).toBe(200);
    const updatedIce = iceRes.body.customers[0].lines.find((l: any) => l.kind === "ice_melt");
    expect(updatedIce.quantity).toBe("500.00");
    expect(updatedIce.amountCents).toBe(62500);
    const [weatherIce] = await db
      .select()
      .from(snowStormWeather)
      .where(and(eq(snowStormWeather.snowEventId, event.id), eq(snowStormWeather.customerId, aspen.id)));
    expect(weatherIce.summaryText).toContain("applied 500 lb of ice melt");

    // 4) Add work: ice-melt application 1 × 4 hr priced from rate_ice_melt_application and in summary
    const addWorkRes = await request(app)
      .post(`/api/snow-events/${event.id}/billing/work`)
      .send({ stopId: stop.id, method: "ice_melt", people: 1, hours: 4 });
    expect(addWorkRes.status, JSON.stringify(addWorkRes.body)).toBe(201);
    const iceAppLine = addWorkRes.body.customers[0].lines.find((l: any) => l.method === "ice_melt");
    expect(iceAppLine).toBeTruthy();
    expect(iceAppLine.rateKey).toBe("rate_ice_melt_application");
    expect(iceAppLine.rateCents).toBe(8500);
    expect(iceAppLine.quantity).toBe("4.00");
    const [weatherAdd] = await db
      .select()
      .from(snowStormWeather)
      .where(and(eq(snowStormWeather.snowEventId, event.id), eq(snowStormWeather.customerId, aspen.id)));
    expect(weatherAdd.summaryText).toContain("applied ice melt for 4 hours");

    // 5) Hand-edited summary: not overwritten; pendingSummaryText populated; Keep mine & Use new text work
    const manualSummary = "My custom hand-edited storm summary.";
    const editSummaryRes = await request(app)
      .patch(`/api/snow-events/${event.id}/weather/${aspen.id}`)
      .send({ summaryText: manualSummary });
    expect(editSummaryRes.status).toBe(200);

    const handEdit3 = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/work/${handWork.id}`)
      .send({ people: 8, hours: 6 });
    expect(handEdit3.status).toBe(200);

    const [weatherPending] = await db
      .select()
      .from(snowStormWeather)
      .where(and(eq(snowStormWeather.snowEventId, event.id), eq(snowStormWeather.customerId, aspen.id)));
    expect(weatherPending.summaryText).toBe(manualSummary);
    expect(weatherPending.summaryEdited).toBe(true);
    expect(weatherPending.pendingSummaryText).toContain("Our crew of 8 cleared walks and entries for 6 hours");

    // Keep mine clears pendingSummaryText without changing summaryText
    const keepRes = await request(app)
      .patch(`/api/snow-events/${event.id}/weather/${aspen.id}`)
      .send({ dismissPendingSummary: true });
    expect(keepRes.status).toBe(200);
    expect(keepRes.body.summaryText).toBe(manualSummary);
    expect(keepRes.body.summaryEdited).toBe(true);
    expect(keepRes.body.pendingSummaryText).toBeNull();

    // Trigger pending again, then Use new text replaces summaryText and clears summaryEdited
    await request(app)
      .patch(`/api/snow-events/${event.id}/billing/work/${handWork.id}`)
      .send({ people: 8, hours: 5.5 });
    const useNewRes = await request(app)
      .patch(`/api/snow-events/${event.id}/weather/${aspen.id}`)
      .send({ acceptPendingSummary: true });
    expect(useNewRes.status).toBe(200);
    expect(useNewRes.body.summaryText).toContain("Our crew of 8 cleared walks and entries for 5.5 hours");
    expect(useNewRes.body.summaryEdited).toBe(false);
    expect(useNewRes.body.pendingSummaryText).toBeNull();

    // 6) Looks right clears storm_date_changed on an added line
    const addedRes = await request(app)
      .post(`/api/snow-events/${event.id}/billing/lines`)
      .send({ customerId: aspen.id, description: "Custom salt bag", quantity: "2", unit: "EA", rateCents: 2500 });
    expect(addedRes.status).toBe(201);
    await db
      .update(snowBillingLines)
      .set({ flags: ["storm_date_changed"] })
      .where(eq(snowBillingLines.id, addedRes.body.id));

    const dismissRes = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/lines/${addedRes.body.id}`)
      .send({ dismissFlag: "storm_date_changed" });
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.body.flags).not.toContain("storm_date_changed");

    // 7) Refusal: once invoice is live, work/ice/add-work return 409
    const invRes = await request(app).post(`/api/snow-events/${event.id}/invoices`);
    expect(invRes.status, JSON.stringify(invRes.body)).toBe(201);

    const lockedWork = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/work/${handWork.id}`)
      .send({ people: 8, hours: 7 });
    expect(lockedWork.status).toBe(409);

    const lockedIce = await request(app)
      .patch(`/api/snow-events/${event.id}/billing/ice/${stop.id}`)
      .send({ lbs: 600 });
    expect(lockedIce.status).toBe(409);

    const lockedAdd = await request(app)
      .post(`/api/snow-events/${event.id}/billing/work`)
      .send({ stopId: stop.id, method: "plow", people: 1, hours: 2 });
    expect(lockedAdd.status).toBe(409);
  }, 45_000);
});
