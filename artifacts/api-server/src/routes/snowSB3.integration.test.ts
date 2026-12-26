import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  companies, users, customers, settings, snowEvents, snowBillingLines, invoices, invoiceLines,
  pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowBillingRoutes } from "./snowBilling";
import { registerInvoiceRoutes } from "./invoices";
import { computeStormBilledMap, runStormBillingBuild } from "../services/snowBilling";
import { cancelDraftInvoice } from "../services/invoices";

const company = randomUUID(), other = randomUUID(), actor = randomUUID();
const aspen = randomUUID(), check = randomUUID(), excluded = randomUUID();
function app(role = "admin", companyId = company, tags: string[] = []) {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true,
      user: { id: actor, activeCompanyId: companyId, activeRole: role, activeTags: tags } });
    next();
  });
  registerSnowBillingRoutes(app);
  registerInvoiceRoutes(app);
  return app;
}
async function storm() {
  const [event] = await db.insert(snowEvents).values({
    companyId: company, createdByUserId: actor, eventName: "Dec 2 storm", snowRange: '2-4"',
    eventStartDateTime: new Date("2026-12-02T11:30:00Z"), status: "locked",
  }).returning();
  return event.id;
}
async function add(eventId: string, customerId: string, extra: Partial<typeof snowBillingLines.$inferInsert> = {}) {
  const [line] = await db.insert(snowBillingLines).values({
    companyId: company, snowEventId: eventId, customerId, kind: "added",
    description: "Snow service", quantity: "1", unit: "EA", rateCents: 7500, ...extra,
  }).returning();
  return line;
}
const create = (id: string) => request(app()).post(`/api/snow-events/${id}/invoices`);
const list = (id: string) => request(app()).get(`/api/snow-events/${id}/invoices`);
const billed = async (id: string) => (await computeStormBilledMap(db, company, [id])).get(id);

describe("SB3 storm invoice ownership and delivery", () => {
  beforeAll(async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0121_snow_billing_invoices.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(ddl));
    await db.insert(companies).values([
      { id: company, name: "Synthetic SB3", slug: company }, { id: other, name: "Other SB3", slug: other },
    ]);
    await db.insert(users).values({ id: actor, name: "SB3 Admin", passwordHash: "not-a-login" });
    await db.insert(settings).values({ companyId: company, companyName: "Synthetic SB3", featureFlags: JSON.stringify({ invoiceCenter: true }) });
    await db.insert(customers).values([
      { id: aspen, companyId: company, name: "Aspen Townhomes", street: "100 Aspen Way", city: "Aurora", state: "CO", zip: "80012" },
      { id: check, companyId: company, name: "College Hills", street: "200 Hill Rd", city: "Westminster", state: "CO", zip: "80031", billingEmails: ["billing@example.test"] },
      { id: excluded, companyId: company, name: "Excluded property", street: "300 Skip St", city: "Denver", state: "CO", zip: "80202" },
    ]);
  }, 60000);
  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [company, other]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("creates the Dec 2 $4,220 Aspen and $75 check drafts; excludes customers, is idempotent, appends to the same draft", async () => {
    const id = await storm();
    await add(id, aspen, { kind: "service", rateKey: "rate_hand_shovel", description: "Hand shovel",
      quantity: "48", unit: "HR", rateCents: 7500, detail: "8 people × 6 hours" });
    await add(id, aspen, { kind: "ice_melt", rateKey: "rate_ice_melt", quantity: "400", unit: "LB", rateCents: 155 });
    await add(id, check, { kind: "check", description: "Accumulation check" });
    await add(id, excluded, { included: false, rateCents: null });
    const res = await create(id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ created: 2, appended: 0 });
    const rows = (await list(id)).body;
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.customerId === aspen)).toMatchObject({
      amountCents: 422000, status: "draft", title: "Snow service – Dec 2, 2026", invoicePrefix: "SN",
    });
    expect(rows.find((r: any) => r.customerId === check)).toMatchObject({
      amountCents: 7500, title: "Accumulation check – Dec 2, 2026", defaultTo: ["billing@example.test"],
    });
    expect((await create(id)).body).toMatchObject({ created: 0, appended: 0 });
    const extra = await add(id, aspen, { rateCents: 1000 });
    const appended = await create(id);
    expect(appended.body).toMatchObject({ created: 0, appended: 1 });
    expect((await list(id)).body).toHaveLength(2);
    const [source] = await db.select().from(invoiceLines).where(eq(invoiceLines.sourceId, extra.id));
    // RC4: the report category is frozen from the billing line kind.
    const reportCategories = (await db.select().from(invoiceLines).where(eq(invoiceLines.companyId, source.companyId))).map(l => l.reportCategory);
    expect(new Set(reportCategories)).toEqual(new Set(["Snow service", "Ice melt", "Check", "Added"]));
    expect(source).toMatchObject({ reportCategory: "Added", category: "snow_services", sourceType: "snow_billing_line", live: true, rateSource: "manual" });
    expect(source.invoiceId).toBe(rows.find((r: any) => r.customerId === aspen).id);
  }, 60000);

  it("blocks all invoices with 409 naming unpriced customers and rolls back an earlier property on later failure", async () => {
    const id = await storm();
    await add(id, aspen);
    const bad = await add(id, check, { rateCents: null });
    const noRate = await create(id);
    expect(noRate.status).toBe(409);
    expect(noRate.body.message).toContain("College Hills");
    expect((await list(id)).body).toEqual([]);
    // Aspen sorts first and is materialized before College's invalid quantity is detected.
    await db.update(snowBillingLines).set({ rateCents: 7500, quantity: "0" }).where(eq(snowBillingLines.id, bad.id));
    expect((await create(id)).status).toBe(409);
    expect((await list(id)).body).toEqual([]);
  });

  it("serializes duplicate creates; rebuild preserves live sources, cancellation/void releases sources and Billed", async () => {
    const id = await storm();
    const line = await add(id, aspen, { kind: "service", rateKey: "rate_hand_shovel" });
    const results = await Promise.all([create(id), create(id)]);
    expect(results.map(r => r.status)).toEqual([201, 201]);
    expect(results.reduce((n, r) => n + r.body.created, 0)).toBe(1);
    const invoice = (await list(id)).body[0];
    await runStormBillingBuild(company, id, actor);
    expect(await db.select().from(snowBillingLines).where(eq(snowBillingLines.id, line.id))).toHaveLength(1);
    expect((await request(app()).patch(`/api/snow-events/${id}/billing/lines/${line.id}`).send({ rateCents: 1 })).status).toBe(409);
    expect(await billed(id)).toBe(false);
    await db.update(invoices).set({ status: "issued", deliveryState: "not_sent" }).where(eq(invoices.id, invoice.id));
    expect(await billed(id)).toBe(false);
    await db.update(invoices).set({ deliveryState: "sent" }).where(eq(invoices.id, invoice.id));
    expect(await billed(id)).toBe(true);
    const newLine = await add(id, check);
    expect(await billed(id)).toBe(false);
    await db.update(snowBillingLines).set({ included: false }).where(eq(snowBillingLines.id, newLine.id));
    expect(await billed(id)).toBe(true);
    // Same local lifecycle transition used by successful QuickBooks void.
    await db.transaction(async tx => {
      await tx.update(invoices).set({ status: "void" }).where(eq(invoices.id, invoice.id));
      await tx.update(invoiceLines).set({ live: false }).where(eq(invoiceLines.invoiceId, invoice.id));
    });
    expect(await billed(id)).toBe(false);
    expect((await create(id)).body.created).toBe(1);
    const replacement = (await list(id)).body[0];
    expect(replacement.id).not.toBe(invoice.id);
    await cancelDraftInvoice(company, actor, replacement.id, "Synthetic cancellation");
    await runStormBillingBuild(company, id, actor);
    expect(await db.select().from(snowBillingLines).where(eq(snowBillingLines.id, line.id))).toHaveLength(0);
  }, 60000);

  it("enforces billing/company access and admin-only defaults, reads defaults in Review and SN-only picker", async () => {
    const id = await storm();
    expect((await request(app("crew_supervisor")).post(`/api/snow-events/${id}/invoices`)).status).toBe(403);
    expect((await request(app("crew_supervisor", company, ["billing"])).get(`/api/snow-events/${id}/invoices`)).status).toBe(200);
    expect((await request(app("admin", other)).get(`/api/snow-events/${id}/invoices`)).status).toBe(404);
    expect((await request(app()).post(`/api/snow-events/${id}/invoices`).set("X-Company-Id", other)).status).toBe(409);
    for (const role of ["office", "crew_supervisor"]) {
      expect((await request(app(role)).patch("/api/snow/billing-settings").send({ accumulationCheckCents: 9900 })).status).toBe(403);
    }
    expect((await request(app()).patch("/api/snow/billing-settings").send({ accumulationCheckCents: -1 })).status).toBe(400);
    expect((await request(app()).patch("/api/snow/billing-settings").send({
      accumulationCheckCents: 9900, accumulationCheckDetail: "Company measurement detail",
    })).status).toBe(200);
    const review = await request(app()).get(`/api/snow-events/${id}/billing`);
    expect(review.body.accumulationCheck).toMatchObject({ cents: 9900, defaultCents: 9900, defaultDetail: "Company measurement detail" });
    for (const prefix of ["SN", "MA", "PR"]) {
      const picker = await request(app()).get(`/api/invoices/picker/quick-items?kind=fee&prefix=${prefix}`);
      expect(picker.status, JSON.stringify(picker.body)).toBe(200);
      const item = picker.body.find((i: any) => i.id === "__snow_accumulation_check");
      if (prefix === "SN") expect(item).toMatchObject({ defaultRateCents: 9900, defaultDetail: "Company measurement detail", invoiceCategory: "snow_services" });
      else expect(item).toBeUndefined();
    }
  }, 60000);

  it("migration 0121 widens invoice_lines_source_type_v3_check, drops old checks, and accepts snow_billing_line inserts", async () => {
    const constraints = await db.execute(sql`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'invoice_lines'::regclass AND contype = 'c' AND conname LIKE '%source_type%'
    `);
    const rows = constraints.rows as Array<{ conname: string; def: string }>;
    const names = rows.map(r => r.conname);
    expect(names).toContain("invoice_lines_source_type_v3_check");
    expect(names).not.toContain("invoice_lines_source_type_check");
    expect(names).not.toContain("invoice_lines_source_type_v2_check");
    const v3Def = rows.find(r => r.conname === "invoice_lines_source_type_v3_check")?.def ?? "";
    expect(v3Def).toContain("snow_billing_line");
    expect(v3Def).toContain("ticket_work_line");
  }, 30000);
});
