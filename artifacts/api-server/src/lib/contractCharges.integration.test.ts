import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agreementTerms, customers, settings, termBillingMonths, termStatusHistory } from "@workspace/db";
import { db, pool } from "../db";
import { createNonRenewalFixture, removeNonRenewalFixture, resetNonRenewalFixture } from "./contractNonRenewalFixture";
import { registerContractCenterRoutes } from "../routes/contractCenter";
import { createMonthlyRun, previewMonthlyRun } from "../services/invoiceMonthly";
import { setInvoiceStatus, cancelDraftInvoice } from "../services/invoices";
import * as companyDay from "./companyDay";

const enabled = process.env.CONTRACT_CHARGES_DB_TEST === "1" && process.env.NODE_ENV !== "production";
describe.skipIf(!enabled)("CI2 real database charge endpoints", { timeout: 60000 }, () => {
  let f: Awaited<ReturnType<typeof createNonRenewalFixture>>, other: typeof f | undefined;
  let app: express.Express, role: string, company: string, id: string, agreementId: string;
  const base = "/api/contract-center";
  const paymentPattern = [{ component: "Grounds maintenance", months: Array.from({ length: 12 }, (_, i) =>
    ({ month: i + 1, amountCents: 10000 })) }];
  const add = { component: "Gazebo trash can service", fee: true, mode: "weekly", units: 1, rateCents: 1500,
    spread: "even", fromMonth: "2027-01", throughMonth: "2028-09", reason: "Board requested service" };
  const post = (suffix: string, input: object, target = id) => request(app).post(`${base}/terms/${target}/charges${suffix}`)
    .set("X-Company-Id", company).send(input);
  const detail = async () => (await request(app).get(`${base}/contracts/${agreementId}`)).body.terms.find((t: any) => t.id === id);
  const rows = () => db.select().from(termBillingMonths).where(eq(termBillingMonths.termId, id));
  const history = () => db.select().from(termStatusHistory).where(eq(termStatusHistory.termId, id));
  beforeEach(async () => {
    vi.spyOn(companyDay, "companyToday").mockReturnValue("2026-12-01");
    f = await createNonRenewalFixture(); await resetNonRenewalFixture(f.companyId, f.customerId);
    company = f.companyId; role = "admin";
    app = express(); app.use(express.json()); app.use((req, _res, next) => {
      Object.assign(req, { isAuthenticated: () => true, user: { id: f.userId, activeCompanyId: company,
        accessRole: role, activeRole: role, activeTags: role === "billing" ? ["billing"] : [], isSuperAdminBool: false } }); next();
    }); registerContractCenterRoutes(app);
    const created = await request(app).post(`${base}/contracts`).send({ customerId: f.customerId, line: "landscape", form: "ours",
      term: { seasonLabel: "CI2 fixture", startDate: "2026-10-01", endDate: "2028-09-30" },
      payments: paymentPattern, rates: [], scope: [] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    agreementId = created.body.id; id = created.body.terms[0].id;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    if (other) { await removeNonRenewalFixture(other.companyId, other.userId); other = undefined; }
    if (f) await removeNonRenewalFixture(f.companyId, f.userId);
  });
  afterAll(async () => { await pool.end(); });
  const sign = async () => {
    expect((await request(app).post(`${base}/terms/${id}/status`).send({ to: "sent" })).status).toBe(200);
    expect((await request(app).post(`${base}/terms/${id}/status`).send({ to: "signed" })).status).toBe(200);
  };
  const bill = async (month = "2027-02-01") => {
    await sign();
    await db.insert(settings).values({ companyId: f.companyId, companyName: "CI2 fixture", featureFlags: '{"invoiceCenter":true}' });
    await db.update(customers).set({ qboCustomerId: "ci2-no-provider" }).where(eq(customers.id, f.customerId));
    const run = await createMonthlyRun(f.companyId, f.userId, { month });
    expect(run).toMatchObject({ created: 1, errors: [] });
    return (await previewMonthlyRun(f.companyId, month)).invoices[0];
  };
  it("adds 21 computed fees without changing contract price or retained IDs, with one attributed event", async () => {
    const original = await rows(), before = await history();
    const result = await post("", add);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.body).toMatchObject({ firstChangedMonth: "2027-01-01", term: {
      paymentSchedule: "explicit", paymentPattern: null, annualPriceCents: 120000 } });
    const now = await rows(), added = now.filter(r => r.component === add.component);
    expect(added).toHaveLength(21); expect(added.every(r => r.amountCents === 6500 && r.isFee)).toBe(true);
    expect(now.filter(r => r.component !== add.component)).toEqual(original);
    const events = await history(); expect(events.length).toBe(before.length + 1);
    expect(events.at(-1)).toMatchObject({ changedBy: f.userId, companyId: f.companyId });
    expect(events.at(-1)!.note).toContain("Added charge Gazebo trash can service");
  });
  it("changes actual Monday amounts and ends a fee while retaining row identities and unrelated rows", async () => {
    expect((await post("", add)).status).toBe(201);
    const before = await rows();
    const changed = await post("/change", { component: add.component, fromMonth: "2027-02",
      mode: "weekly", units: 2, rateCents: 1500, spread: "weeks", reason: add.reason });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const now = await rows();
    expect(now.map(r => r.id).sort()).toEqual(before.map(r => r.id).sort());
    expect(now.find(r => r.component === add.component && r.month === "2027-02-01")!.amountCents).toBe(12000);
    expect(now.find(r => r.component === add.component && r.month === "2027-03-01")!.amountCents).toBe(15000);
    const ended = await post("/end", { component: add.component, lastMonth: "2027-03", reason: add.reason });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body.firstChangedMonth).toBe("2027-04-01");
    expect((await rows()).filter(r => r.component === add.component)).toHaveLength(3);
    expect((await rows()).filter(r => r.component !== add.component)).toEqual(before.filter(r => r.component !== add.component));
  });
  it("uses only first-twelve non-fee months for intentional charge annual value", async () => {
    const result = await post("", { ...add, fee: false });
    expect(result.status).toBe(201);
    expect(result.body.term.annualPriceCents).toBe(120000 + 9 * 6500);
    const later = await post("/change", { component: add.component, fromMonth: "2027-10", mode: "flat", amountCents: 99999, reason: add.reason });
    expect(later.status).toBe(200); expect(later.body.term.annualPriceCents).toBe(178500);
  });
  it("atomically rejects out-of-season ranges, duplicate components, invalid reasons and mixed classification", async () => {
    const before = await rows(), events = await history();
    for (const patch of [{ fromMonth: "2026-09" }, { throughMonth: "2028-10" }, { throughMonth: "2026-12" },
      { component: "Grounds maintenance" }, { reason: "bad" }, { units: 0 }, { companyId: "untrusted" }]) {
      expect((await post("", { ...add, ...patch })).status).toBeGreaterThanOrEqual(400);
    }
    expect(await rows()).toEqual(before); expect(await history()).toEqual(events);
    expect((await post("", add)).status).toBe(201);
    const mixed = await post("", { ...add, fee: false, fromMonth: "2026-12", throughMonth: "2026-12" });
    expect(mixed.status).toBe(400);
  });
  it("projects draft and issued claims, blocks any invoiced month including another line, permits cancelled claims", async () => {
    const draft = await bill();
    let read = await detail();
    expect(read.billingMonths.find((r: any) => r.month === "2027-02-01").invoice)
      .toMatchObject({ id: draft.id, number: expect.stringMatching(/^MA-\d+$/), status: "draft" });
    const before = await rows(), events = await history();
    const refused = await post("", add);
    expect(refused.status).toBe(409); expect(refused.body.message).toContain("Billed payments cannot");
    expect(await rows()).toEqual(before); expect(await history()).toEqual(events);
    await db.transaction(tx => setInvoiceStatus(tx, f.companyId, draft.id, "issued"));
    read = await detail(); expect(read.billingMonths.find((r: any) => r.month === "2027-02-01").invoice.status).toBe("issued");
    expect((await post("", add)).status).toBe(409);
    await db.transaction(tx => setInvoiceStatus(tx, f.companyId, draft.id, "void"));
    expect((await detail()).billingMonths.find((r: any) => r.month === "2027-02-01").invoice).toBeNull();
    expect((await post("", add)).status).toBe(201);
  });
  it("rejects billed end/change even for identical requested amounts and rolls everything back", async () => {
    expect((await post("", add)).status).toBe(201);
    const draft = await bill();
    const before = await rows(), events = await history();
    expect((await post("/end", { component: add.component, lastMonth: "2027-01", reason: add.reason })).status).toBe(409);
    expect((await post("/change", { component: add.component, fromMonth: "2027-02", mode: "flat", amountCents: 6500, reason: add.reason })).status).toBe(409);
    expect(await rows()).toEqual(before); expect(await history()).toEqual(events);
    await cancelDraftInvoice(f.companyId, f.userId, draft.id, "CI2 disposable cancellation");
    expect((await post("/end", { component: add.component, lastMonth: "2027-01", reason: add.reason })).status).toBe(200);
  });
  it("serializes overlapping concurrent additions and rejects CI1 customer/component collisions", async () => {
    const results = await Promise.all([post("", add), post("", add)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    await sign();
    const otherContract = await request(app).post(`${base}/contracts`).send({ customerId: f.customerId, line: "landscape",
      separateReason: "Independent fixture contract", form: "ours",
      term: { seasonLabel: "Other fixture", startDate: "2026-10-01", endDate: "2028-09-30" },
      payments: [{ component: "Other contract", months: [{ month: 1, amountCents: 1 }] }], rates: [], scope: [] });
    const otherId = otherContract.body.terms[0].id;
    await request(app).post(`${base}/terms/${otherId}/status`).send({ to: "sent" });
    expect((await request(app).post(`${base}/terms/${otherId}/status`).send({ to: "signed" })).status).toBe(200);
    const collision = await post("", add, otherId);
    expect(collision.status, JSON.stringify(collision.body)).toBe(409); expect(collision.body.message).toContain("also billed");
  });
  it("serializes a monthly draft claim racing a new charge without changing a billed month", async () => {
    await bill();
    const [run, added] = await Promise.all([
      createMonthlyRun(f.companyId, f.userId, { month: "2027-03-01" }),
      post("", { ...add, fromMonth: "2027-03", throughMonth: "2027-03" }),
    ]);
    expect(run).toMatchObject({ created: 1, errors: [] });
    expect([201, 409]).toContain(added.status);
    const invoice = (await previewMonthlyRun(f.companyId, "2027-03-01")).invoices[0];
    const charge = (await rows()).find(r => r.component === add.component);
    if (added.status === 201) {
      expect(invoice.preTaxTotalCents).toBe(16500);
      expect(charge).toBeDefined();
      expect((await detail()).billingMonths.find((r: any) => r.id === charge!.id).invoice.id).toBe(invoice.id);
    } else {
      expect(invoice.preTaxTotalCents).toBe(10000);
      expect(charge).toBeUndefined();
    }
  });
  it("enforces roles, initiating company, isolated suggestions and admin past-season correction", async () => {
    role = "billing"; expect((await post("", add)).status).toBe(403);
    role = "crew"; expect((await post("", add)).status).toBe(403);
    role = "office"; expect((await post("", add)).status).toBe(201);
    expect((await request(app).post(`${base}/terms/${id}/charges`).send(add)).status).toBe(409);
    other = await createNonRenewalFixture();
    company = other.companyId;
    expect((await post("/end", { component: add.component, lastMonth: "2027-01", reason: add.reason })).status).toBe(404);
    expect((await request(app).get(`${base}/charge-components`)).body).not.toContain(add.component);
    company = f.companyId;
    expect((await request(app).get(`${base}/charge-components`)).body).toContain(add.component);
    await db.update(agreementTerms).set({ status: "signed", endDate: "2026-11-30" }).where(eq(agreementTerms.id, id));
    const charge = { ...add, fromMonth: "2026-11", throughMonth: "2026-11", component: "Past correction" };
    expect((await post("", charge)).status).toBe(409);
    const correction = () => request(app).post(`${base}/terms/${id}/charges`).set("X-Company-Id", company)
      .set("X-Contract-Correction-Reason", "Correct an omitted fee").send(charge);
    expect((await correction()).status).toBe(403);
    role = "admin"; expect((await correction()).status).toBe(201);
    expect((await history()).at(-1)!.note).toContain("Corrected past season");
  });
  it("retains excluded legacy rows unchanged while adding unrelated valid charges", async () => {
    await db.insert(termBillingMonths).values({ companyId: f.companyId, termId: id, component: "Legacy",
      month: "2028-10-01", amountCents: 700 });
    const before = (await rows()).find(r => r.component === "Legacy");
    expect((await post("", add)).status).toBe(201);
    expect((await rows()).find(r => r.component === "Legacy")).toEqual(before);
    expect((await detail()).billingMonths.find((r: any) => r.component === "Legacy"))
      .toMatchObject({ outsideSeason: true, excludedFromBilling: true, invoice: null });
  });
  it("supports snow T&M fees but atomically rejects non-fee additions", async () => {
    await db.delete(termBillingMonths).where(eq(termBillingMonths.termId, id));
    await db.update(agreementTerms).set({ line: "snow", snowPricing: "time_and_materials", annualPriceCents: null })
      .where(eq(agreementTerms.id, id));
    expect((await post("", { ...add, fee: false })).status).toBe(400);
    expect(await rows()).toHaveLength(0);
    expect((await post("", add)).status).toBe(201);
    expect((await detail()).annualPriceCents).toBeNull();
  });
});
