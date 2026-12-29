// @vitest-environment node
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { agreements, agreementTerms, companies, companyUsers, customers, invoiceLines, invoices, seasons, settings,
  snowBillingLines, snowEvents, snowGuideChecks, snowGuides, snowGuideStandards, snowStormWeather, termRates,
  termScopeLines, users, pool as schemaPool } from "@workspace/db";
import { HOLIDAY_RATE_KEY } from "../../../../lib/db/src/snowBillingPricing";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { runStormBillingBuild } from "../services/snowBilling";
import { invoiceDocumentHtml } from "../services/documents/invoice";
import { invoiceFixture } from "../services/documents/fixtures";

vi.mock("../services/invoiceFeature", () => ({ isInvoiceCenterEnabled: vi.fn(async () => true) }));
vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 });

const company = randomUUID(), other = randomUUID(), season = randomUUID(), actor = randomUUID();
const aspen = randomUUID(), birch = randomUUID();
const PREFIX = "This storm ran above the usual range for your property because of ";

function app(role = "admin", companyId = company) {
  const instance = express();
  instance.use(express.json(), (req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true,
      user: { id: actor, activeCompanyId: companyId, activeRole: role, activeTags: [] } });
    next();
  });
  registerSnowRoutes(instance);
  return instance;
}

interface StormOptions { at?: string; trigger?: number | null; weather?: number; checks?: boolean; hours?: Record<string, number> }
/** A logged, locked and priced storm. Hours are one person hand shovelling at $75. */
async function storm({ at = "2026-12-02T18:00:00Z", trigger = 3, weather, checks, hours = { [aspen]: 10 } }: StormOptions = {}) {
  const [event] = await db.insert(snowEvents).values({ companyId: company, seasonId: season, createdByUserId: actor,
    eventName: "Synthetic SG3", snowRange: '2-4"', triggerInches: trigger, eventStartDateTime: new Date(at), entryMode: "log",
    accumulationCheckEnabled: !!checks, accumulationCheckScope: "all" }).returning();
  for (const [customerId, value] of Object.entries(hours)) {
    const added = await request(app()).post(`/api/snow-events/${event.id}/run-stops`)
      .send({ customerId, teamId: null, services: [{ method: "hand", people: 1, hours: value }] });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    if (weather != null) await db.insert(snowStormWeather).values({ companyId: company, snowEventId: event.id, customerId,
      snowfallIn: weather, snowfallStatus: "reported", summaryText: `Summary for ${customerId === aspen ? "Aspen" : "Birch"}.` });
  }
  expect((await request(app()).post(`/api/snow-events/${event.id}/lock`)).status).toBe(200);
  await runStormBillingBuild(company, event.id, actor);
  return event.id;
}
const review = async (eventId: string) => (await request(app()).get(`/api/snow-events/${eventId}/billing`)).body;
const group = async (eventId: string, customerId = aspen) =>
  (await review(eventId)).customers.find((c: { customerId: string }) => c.customerId === customerId);
const guideOf = async (eventId: string, customerId = aspen) => (await group(eventId, customerId)).guide;
const lines = (eventId: string) => db.select().from(snowBillingLines).where(eq(snowBillingLines.snowEventId, eventId))
  .orderBy(asc(snowBillingLines.id));
const save = (eventId: string, body: object, customerId = aspen, role = "admin", companyId = company) =>
  request(app(role, companyId)).put(`/api/snow-events/${eventId}/billing/guide-check/${customerId}`).send(body);
/** Every successful guide action must leave the billing lines exactly as they were. */
async function answer(eventId: string, body: object, customerId = aspen) {
  const before = await lines(eventId);
  const res = await save(eventId, body, customerId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(await lines(eventId)).toEqual(before);
  return res.body.customers.find((c: { customerId: string }) => c.customerId === customerId).guide;
}
const setHours = async (eventId: string, hours: number, customerId = aspen) => {
  const line = (await group(eventId, customerId)).lines.find((l: { stopWorkId: string | null }) => l.stopWorkId);
  const res = await request(app()).patch(`/api/snow-events/${eventId}/billing/work/${line.stopWorkId}`).send({ hours });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const invoice = (eventId: string) => request(app()).post(`/api/snow-events/${eventId}/invoices`);
async function draftFor(eventId: string, customerId = aspen) {
  const ids = (await lines(eventId)).filter(l => l.customerId === customerId).map(l => l.id);
  const [row] = await db.select({ invoice: invoices }).from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoiceLines.live, true), inArray(invoiceLines.sourceId, ids)));
  return row.invoice;
}
const checkRow = async (eventId: string, customerId = aspen) => (await db.select().from(snowGuideChecks)
  .where(and(eq(snowGuideChecks.snowEventId, eventId), eq(snowGuideChecks.customerId, customerId))))[0];
/** Approved guides in 2-4": full is `full` hand hours; light (below 5 h) is 4. */
async function setGuide(customerId: string, full: number, cutoff = 5, approved = true) {
  await db.delete(snowGuides).where(and(eq(snowGuides.companyId, company), eq(snowGuides.customerId, customerId)));
  const [guide] = await db.insert(snowGuides).values({ companyId: company, seasonId: season, customerId,
    lightMaxHandHours: cutoff, approvedAt: approved ? new Date() : null }).returning();
  await db.insert(snowGuideStandards).values(([["full", full], ["light", 4]] as const).map(([level, quantity]) => ({
    companyId: company, guideId: guide.id, level, band: "2_4" as const, measure: "hand" as const, quantity, source: "manual" as const })));
}

describe("SG3 storm bills checked against the guide", () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: company, name: "Synthetic SG3", slug: company }, { id: other, name: "Other SG3", slug: other }]);
    await db.insert(users).values({ id: actor, name: "SG3 Admin", passwordHash: "not-a-login" });
    await db.insert(companyUsers).values({ companyId: company, userId: actor, role: "admin" });
    await db.insert(settings).values({ companyId: company, companyName: "Synthetic SG3", featureFlags: JSON.stringify({ invoiceCenter: true }) });
    await db.insert(seasons).values({ id: season, companyId: company, name: "2026-27", startDate: "2026-10-01", endDate: "2027-05-31" });
    await db.insert(customers).values(([[aspen, "Aspen"], [birch, "Birch"]] as const)
      .map(([id, name]) => ({ id, companyId: company, name, street: "1 Synthetic", city: "Test", state: "CO", zip: "80000" })));
    for (const customerId of [aspen, birch]) {
      const [agreement] = await db.insert(agreements).values({ companyId: company, customerId }).returning();
      const [term] = await db.insert(agreementTerms).values({ companyId: company, agreementId: agreement.id, seasonLabel: "2026-27 Snow",
        line: "snow", billingType: "time_and_materials", snowPricing: "time_and_materials", status: "active",
        startDate: "2026-10-01", endDate: "2027-05-31" }).returning();
      await db.insert(termScopeLines).values({ companyId: company, termId: term.id, serviceKey: "snow_walks", line: "snow" });
      await db.insert(termRates).values([
        { companyId: company, termId: term.id, rateKey: "rate_hand_shovel", unit: "HR", line: "snow", category: "Snow",
          label: "Hand", priceCents: 7500, sortOrder: 0 },
        { companyId: company, termId: term.id, rateKey: HOLIDAY_RATE_KEY, unit: "x", line: "snow", category: "Snow",
          label: "Holiday", priceText: "1.5x", sortOrder: 1 },
      ]);
    }
    await setGuide(aspen, 10);
    await setGuide(birch, 10);
  });
  afterAll(async () => {
    await db.delete(invoices).where(eq(invoices.companyId, company));
    await db.delete(companies).where(inArray(companies.id, [company, other]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("compares the bill with the range, edges included, and follows Review edits", async () => {
    const id = await storm();
    expect(await guideOf(id)).toMatchObject({ status: "in_range", band: "2_4", level: "full", inches: 3, guideCents: 75000,
      lowCents: 60000, highCents: 90000, billCents: 75000, percentDiff: 0, reasonNeeded: false, availableLevels: ["light", "full"] });
    for (const [hours, status] of [[12, "in_range"], [8, "in_range"], [12.25, "above"], [7.75, "below"]] as const) {
      await setHours(id, hours);
      expect(await guideOf(id), `${hours} h`).toMatchObject({ status, reasonNeeded: status !== "in_range" });
    }
    const body = await review(id);
    expect(body.summary).toMatchObject({ guideReasonNeededCount: 1, guideTotalCents: 75000 });
  });

  it("does not flag a holiday storm for the holiday rate", async () => {
    const id = await storm({ at: "2026-12-25T18:00:00Z" });
    expect(await guideOf(id)).toMatchObject({ status: "in_range", billCents: 112500, guideCents: 112500 });
  });

  it("leaves accumulation checks out of the bill", async () => {
    const id = await storm({ checks: true });
    expect((await review(id)).checks.length).toBeGreaterThan(0);
    expect(await guideOf(id)).toMatchObject({ billCents: 75000, status: "in_range" });
  });

  it("picks the default level, takes the office's level and reports a level with no guide", async () => {
    const id = await storm({ hours: { [aspen]: 4 } });
    expect(await guideOf(id)).toMatchObject({ level: "light", guideCents: 30000, status: "in_range" });
    expect(await answer(id, { level: "full" })).toMatchObject({ level: "full", status: "below", percentDiff: -60 });
    expect(await answer(id, { level: "" })).toMatchObject({ level: "light" });

    const deep = await storm({ weather: 5 });
    expect(await guideOf(deep)).toMatchObject({ status: "no_guide", band: "4_6", reasonNeeded: false, guideCents: null });
    expect((await save(deep, { reason: "ice" })).status).toBe(422);
    expect((await invoice(deep)).status).toBe(201);
  });

  it("uses measured snowfall, then the trigger, then reports no snowfall", async () => {
    expect(await guideOf(await storm({ weather: 2.5, trigger: 7 }))).toMatchObject({ inches: 2.5, band: "2_4" });
    expect(await guideOf(await storm({ trigger: 3 }))).toMatchObject({ inches: 3, band: "2_4" });
    const id = await storm({ trigger: null });
    expect(await guideOf(id)).toMatchObject({ status: "no_snowfall", inches: null, band: null, reasonNeeded: false });
  });

  it("shows nothing without an approved guide", async () => {
    await setGuide(aspen, 10, 5, false);
    const id = await storm({ hours: { [aspen]: 30 } });
    expect(await guideOf(id)).toBeNull();
    await setGuide(aspen, 10);
  });

  it("validates reasons and forgets one when the direction flips", async () => {
    const id = await storm({ hours: { [aspen]: 20 } });
    expect((await save(id, { reason: "less_work" })).status).toBe(422);
    expect(await answer(id, { reason: "other" })).toMatchObject({ reason: "other", reasonNeeded: true, sentence: null });
    expect(await answer(id, { note: "a burst pipe." })).toMatchObject({ reasonNeeded: false, sentence: `${PREFIX}a burst pipe.` });
    expect(await answer(id, { reason: "drifting", printOnInvoice: true })).toMatchObject({ printOnInvoice: true,
      sentence: `${PREFIX}heavy drifting.` });

    await setHours(id, 10); // back in range: kept, ignored
    expect(await guideOf(id)).toMatchObject({ status: "in_range", reason: null, printOnInvoice: false, reasonNeeded: false });
    expect(await checkRow(id)).toMatchObject({ reason: "drifting" });
    await setHours(id, 20);
    expect(await guideOf(id)).toMatchObject({ reason: "drifting", printOnInvoice: true, reasonNeeded: false });

    await setHours(id, 5); // flips to below: cleared, and stays cleared when it flips back
    expect(await checkRow(id)).toMatchObject({ reason: null, reasonNote: null, printOnInvoice: false });
    expect((await save(id, { printOnInvoice: true })).status).toBe(422);
    expect(await answer(id, { reason: "less_work" })).toMatchObject({ status: "below", reasonNeeded: false, sentence: null });
    await setHours(id, 20);
    expect(await guideOf(id)).toMatchObject({ status: "above", reason: null, reasonNeeded: true });
    expect((await invoice(id)).status).toBe(409);
  });

  it("blocks invoicing until reasons are given, never for a customer already invoiced", async () => {
    const id = await storm({ hours: { [aspen]: 10, [birch]: 20 } });
    const birchLine = (await lines(id)).find(l => l.customerId === birch)!;
    const include = (included: boolean) => request(app()).patch(`/api/snow-events/${id}/billing/lines/${birchLine.id}`).send({ included });
    await include(false);
    expect((await invoice(id)).status).toBe(201);
    await setGuide(aspen, 2); // Aspen would now be above, but is already invoiced
    await include(true);

    const blocked = await invoice(id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain("needed for Birch.");
    expect(blocked.body.message).not.toContain("Aspen");
    expect((await save(id, { reason: "ice" })).status).toBe(409);
    await answer(id, { reason: "parked_cars" }, birch);
    const created = await invoice(id);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.created).toBe(1);
    expect((await review(id)).summary.guideReasonNeededCount).toBe(0);
    await setGuide(aspen, 10);
  });

  it("prints the sentence once, only when chosen, and leaves an existing draft's memo alone", async () => {
    const id = await storm({ weather: 3, hours: { [aspen]: 20, [birch]: 20 } });
    await answer(id, { reason: "more_snow", printOnInvoice: true });
    await answer(id, { reason: "ice" }, birch);
    expect((await invoice(id)).status).toBe(201);
    const sentence = `${PREFIX}snow continuing after the first pass.`;
    const memo = `Summary for Aspen.\n\n${sentence}`;
    expect((await draftFor(id)).memo).toBe(memo);
    expect((await draftFor(id, birch)).memo).toBe("Summary for Birch.");
    const html = invoiceDocumentHtml({ ...invoiceFixture(), memo });
    expect(html).toContain("Summary for Aspen.");
    expect(html).toContain(sentence);

    // Adding a line appends to the same draft without touching its memo.
    await request(app()).post(`/api/snow-events/${id}/billing/lines`)
      .send({ customerId: aspen, description: "Extra", quantity: "1", unit: "HR", rateCents: 100 });
    const appended = await invoice(id);
    expect(appended.body).toMatchObject({ created: 0, appended: 1 });
    expect((await draftFor(id)).memo).toBe(memo);

    // Rewording the storm summary keeps the one sentence after it.
    for (const summaryText of ["New summary.", "Newer summary."]) {
      expect((await request(app()).patch(`/api/snow-events/${id}/weather/${aspen}`).send({ summaryText })).status).toBe(200);
      expect((await draftFor(id)).memo).toBe(`${summaryText}\n\n${sentence}`);
    }

    const quiet = await storm({ weather: 3, hours: { [aspen]: 5 } });
    await answer(quiet, { level: "full", reason: "less_work" });
    expect((await invoice(quiet)).status).toBe(201);
    expect((await draftFor(quiet)).memo).toBe("Summary for Aspen.");
  });

  it("freezes the guide values on a new draft", async () => {
    const id = await storm();
    expect((await invoice(id)).status).toBe(201);
    const frozen = await checkRow(id);
    expect(frozen).toMatchObject({ frozenBand: "2_4", frozenLevel: "full", frozenPriceCents: 75000,
      frozenLowCents: 60000, frozenHighCents: 90000 });
    expect(frozen.frozenAt).toBeInstanceOf(Date);
    const before = await lines(id);
    await setGuide(aspen, 40);
    expect(await checkRow(id)).toEqual(frozen);
    expect(await guideOf(id)).toMatchObject({ invoiced: true, guideCents: 75000, status: "in_range" });
    expect(await lines(id)).toEqual(before);
    await setGuide(aspen, 10);
  });

  it("limits the answer to billing users of the same company", async () => {
    const id = await storm({ hours: { [aspen]: 20 } });
    for (const role of ["field", "crew_supervisor"]) expect((await save(id, { reason: "ice" }, aspen, role)).status).toBe(403);
    expect((await save(id, { reason: "ice" }, aspen, "admin", other)).status).toBe(404);
    expect((await save(id, { reason: "ice" }, randomUUID())).status).toBe(404);
    expect((await save(id, { reason: "nope" })).status).toBe(400);
    expect(await checkRow(id)).toBeUndefined();
  });
});
