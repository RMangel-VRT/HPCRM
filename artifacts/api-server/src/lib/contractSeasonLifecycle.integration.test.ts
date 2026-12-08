import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agreementTerms, customers, invoiceLines, invoices, settings, termBillingMonths, termDocuments, termStatusHistory, tickets, ticketTypes, ticketTypeStatuses } from "@workspace/db";
import { db, pool } from "../db";
import { createNonRenewalFixture, removeNonRenewalFixture, resetNonRenewalFixture } from "./contractNonRenewalFixture";
import { registerContractCenterRoutes } from "../routes/contractCenter";
import { loadContractIntegrity, projectContractIntegrity } from "./contractIntegrity";
import { createMonthlyRun, previewMonthlyRun } from "../services/invoiceMonthly";
import { cancelDraftInvoice } from "../services/invoices";
import * as companyDay from "./companyDay";

const enabled = process.env.CONTRACT_INTEGRITY_DB_TEST === "1" && process.env.NODE_ENV !== "production";

describe("CI4 integrity projection (unit)", () => {
  const owners = [{ id: "ag1", customerId: "c1" }, { id: "ag2", customerId: "c1" }];
  const people = [{ id: "c1", name: "Autumn Meadows" }];
  const baseTerm = (overrides: Record<string, unknown>) => ({
    id: "t1", companyId: "co", agreementId: "ag1", seasonLabel: "2025–26", line: "snow", form: "ours",
    startDate: "2025-11-01", endDate: "2026-04-30", status: "signed", snowPricing: "time_and_materials",
    paymentSchedule: "pattern", annualPriceCents: null, feesAnnualCents: 0, contractTotalCents: null,
    billingType: null, snowFlatPriceCents: null, snowTriggers: null, snowWalksInches: null, snowDrivesInches: null,
    legalName: null, managingAgentName: null, projectContact: null, contactPhone: null, contactEmail: null,
    projectAddress: null, po: null, notes: null, needsReview: false, reviewNote: null,
    renewedFromTermId: null, bidTicketId: null, renewalIncreasePct: null, paymentPattern: null,
    sentAt: null, signedAt: null, nonRenewalOn: null, nonRenewalReason: null, nonRenewalCompetitor: null,
    nonRenewalNote: null, nonRenewalBy: null, deactivateCustomerOnEnd: false,
    endedEarlyOn: null, endedEarlyReason: null, createdBy: null, createdAt: new Date(), updatedAt: new Date(),
    ...overrides,
  }) as unknown as typeof agreementTerms.$inferSelect;

  it("omits gap between two snow seasons while preserving landscape and mixed gaps", () => {
    const snow1 = baseTerm({ id: "s1", agreementId: "ag1", line: "snow", startDate: "2025-11-01", endDate: "2026-04-30", seasonLabel: "2025–26" });
    const snow2 = baseTerm({ id: "s2", agreementId: "ag1", line: "snow", startDate: "2026-11-01", endDate: "2027-04-30", seasonLabel: "2026–27" });
    const land1 = baseTerm({ id: "l1", agreementId: "ag2", line: "landscape", snowPricing: null, startDate: "2025-03-01", endDate: "2025-11-30", seasonLabel: "2025" });
    const land2 = baseTerm({ id: "l2", agreementId: "ag2", line: "landscape", snowPricing: null, startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026" });
    const res = projectContractIntegrity({
      terms: [snow1, snow2, land1, land2],
      payments: [
        { termId: "l1", component: "Contract", month: "2025-03-01", amountCents: 1000 },
        { termId: "l2", component: "Contract", month: "2026-03-01", amountCents: 1000 },
      ],
      owners, customers: people, history: [],
    }, "2026-12-08");
    const gaps = res.items.filter(i => i.kind === "gap");
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ agreementId: "ag2", termId: "l2", otherTermId: "l1" });
  });
});

describe.skipIf(!enabled)("CI4 real development database season restore & delete", { timeout: 60000 }, () => {
  let f: Awaited<ReturnType<typeof createNonRenewalFixture>>;
  let app: express.Express, role = "admin", requestCompany: string;
  const base = "/api/contract-center";
  const pattern = [
    { component: "Contract", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 10000 })) },
  ];
  const create = (dates = { startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026" }, extra = {}) =>
    request(app).post(`${base}/contracts`).send({
      customerId: f.customerId, separateReason: "CI4 fixture",
      line: "landscape", form: "ours", term: dates, payments: pattern, rates: [], scope: [], ...extra,
    });
  const sign = async (id: string) => {
    expect((await request(app).post(`${base}/terms/${id}/status`).send({ to: "sent" })).status).toBe(200);
    const r = await request(app).post(`${base}/terms/${id}/status`).send({ to: "signed" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const restore = (id: string, reason = "Worked through end of season") =>
    request(app).post(`${base}/terms/${id}/restore-worked`).set("X-Company-Id", requestCompany).send({ reason });
  const remove = (id: string, reason = "Duplicate never worked") =>
    request(app).delete(`${base}/terms/${id}`).set("X-Company-Id", requestCompany).send({ reason });

  beforeEach(async () => {
    vi.spyOn(companyDay, "companyToday").mockReturnValue("2026-11-30");
    f = await createNonRenewalFixture();
    await resetNonRenewalFixture(f.companyId, f.customerId);
    requestCompany = f.companyId;
    role = "admin";
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, {
        isAuthenticated: () => true,
        user: {
          id: f.userId, activeCompanyId: f.companyId,
          accessRole: role, activeRole: role, activeTags: [], isSuperAdminBool: false,
        },
      });
      next();
    });
    registerContractCenterRoutes(app);
  }, 30000);

  afterEach(async () => {
    vi.restoreAllMocks();
    if (f) await removeNonRenewalFixture(f.companyId, f.userId);
  }, 30000);

  afterAll(async () => { await pool.end(); });

  it("restores lost and cancelled worked seasons, keeps signedAt, writes history, clears worked_excluded, and allows non-renewal & end-early", async () => {
    // 1. lost -> signed, then recordNonRenewal
    const a = await create({ startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026 Lost" });
    expect(a.status).toBe(201);
    const ta = a.body.terms[0].id;
    await db.update(agreementTerms).set({ status: "lost", signedAt: null }).where(eq(agreementTerms.id, ta));
    expect((await loadContractIntegrity(f.companyId)).items.some(i => i.kind === "worked_excluded" && i.termId === ta)).toBe(true);

    const resA = await restore(ta, "Customer worked full 2026 season");
    expect(resA.status, JSON.stringify(resA.body)).toBe(200);
    expect(resA.body).toMatchObject({ id: ta, status: "signed", signedAt: null });
    expect((await loadContractIntegrity(f.companyId)).items.some(i => i.kind === "worked_excluded" && i.termId === ta)).toBe(false);
    const histA = await db.select().from(termStatusHistory).where(eq(termStatusHistory.termId, ta));
    expect(histA.some(h => h.note === "Restored as worked season: Customer worked full 2026 season")).toBe(true);

    const nr = await request(app).post(`${base}/terms/${ta}/non-renewal`).send({
      decidedOn: "2026-11-30", reason: "competitor", competitor: "Other Co", note: "After restore", deactivateCustomer: false,
    });
    expect(nr.status, JSON.stringify(nr.body)).toBe(200);

    // 2. cancelled -> signed (preserving existing signedAt), then endSeasonEarly
    const b = await create({ startDate: "2026-03-01", endDate: "2027-02-28", seasonLabel: "2026–27 Cancelled" }, {
      payments: [{ component: "Snow", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 5000 })) }],
    });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const tb = b.body.terms[0].id;
    const originalSignedAt = new Date("2026-02-15T12:00:00.000Z");
    await db.update(agreementTerms).set({ status: "cancelled", signedAt: originalSignedAt }).where(eq(agreementTerms.id, tb));

    const resB = await restore(tb, "Worked March to September");
    expect(resB.status, JSON.stringify(resB.body)).toBe(200);
    expect(resB.body.status).toBe("signed");
    expect(new Date(resB.body.signedAt).toISOString()).toBe(originalSignedAt.toISOString());

    const ee = await request(app).post(`${base}/terms/${tb}/end-early`).set("X-Company-Id", requestCompany).send({
      lastServiceDate: "2026-09-30", reason: "competitor", competitor: "Other Co", note: "Left in Sept", deactivateCustomer: false,
    });
    expect(ee.status, JSON.stringify(ee.body)).toBe(200);
  });

  it("refuses restore for future season, non-admin, wrong company, later multi-year set member, and payment collision", async () => {
    const c = await create({ startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026" });
    const t1 = c.body.terms[0].id;
    await sign(t1);

    // Future season (not started yet on 2026-11-30)
    const future = await create({ startDate: "2027-03-01", endDate: "2027-11-30", seasonLabel: "2027" }, { agreementId: c.body.id });
    const tFuture = future.body.createdTermId;
    await db.update(agreementTerms).set({ status: "lost" }).where(eq(agreementTerms.id, tFuture));
    expect((await restore(tFuture)).status).toBe(409);

    // Non-admin refused
    const d = await create({ startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026 Dup" });
    const tDup = d.body.terms[0].id;
    await db.update(agreementTerms).set({ status: "cancelled" }).where(eq(agreementTerms.id, tDup));
    role = "office";
    expect((await restore(tDup)).status).toBe(403);
    role = "admin";

    // Wrong company header refused
    requestCompany = "other-company-id";
    expect((await restore(tDup)).status).toBe(409);
    requestCompany = f.companyId;

    // Payment collision with t1 (same customer, same Contract months in 2026)
    const collision = await restore(tDup);
    expect(collision.status).toBe(409);
    expect(collision.body.message).toContain("also billed");
    expect((await db.select().from(agreementTerms).where(eq(agreementTerms.id, tDup)))[0].status).toBe("cancelled");

    // Multi-year renewal set: later year refused with renewalSet message
    const multi = await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({
      increasePct: 0, laterYearPcts: [0], roundTo: "dollar",
    });
    expect(multi.status, JSON.stringify(multi.body)).toBe(201);
    const setTerms = multi.body.terms.filter((t: { id: string }) => t.id !== t1 && t.id !== tFuture)
      .sort((a: { startDate: string }, b: { startDate: string }) => a.startDate.localeCompare(b.startDate));
    expect(setTerms).toHaveLength(2);
    // Make them started & lost so only the head-of-set rule refuses year 2
    vi.spyOn(companyDay, "companyToday").mockReturnValue("2030-01-01");
    await db.update(agreementTerms).set({ status: "lost" }).where(eq(agreementTerms.id, setTerms[0].id));
    await db.update(agreementTerms).set({ status: "lost" }).where(eq(agreementTerms.id, setTerms[1].id));
    const laterRes = await restore(setTerms[1].id);
    expect(laterRes.status).toBe(409);
    expect(laterRes.body.message).toContain(`year 2 of a renewal; change its status from ${setTerms[0].seasonLabel}`);
  });

  it("restore updates renewal source to renewed and leaves RFP ticket and customer status untouched", async () => {
    const c = await create({ startDate: "2025-03-01", endDate: "2026-02-28", seasonLabel: "2025–26" });
    const srcId = c.body.terms[0].id;
    await sign(srcId);
    const ren = await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({ increasePct: 0, roundTo: "dollar" });
    expect(ren.status).toBe(201);
    const childId = ren.body.terms.find((t: { id: string }) => t.id !== srcId).id;

    // Seed an RFP ticket linked to childId and set customer inactive to prove neither is touched
    const [tType] = await db.insert(ticketTypes).values({ companyId: f.companyId, name: "RFP Request", typeKey: "rfp_request" }).returning();
    const [tStatus] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: tType.id, name: "Closed Lost", statusKey: "closed_lost", displayOrder: 0 }).returning();
    const [rfp] = await db.insert(tickets).values({
      companyId: f.companyId, customerId: f.customerId, ticketTypeId: tType.id, currentStatusId: tStatus.id,
      createdById: f.userId, title: "CI4 RFP",
    }).returning();
    await db.update(agreementTerms).set({ status: "lost", bidTicketId: rfp.id }).where(eq(agreementTerms.id, childId));
    await db.update(customers).set({ status: "inactive" }).where(eq(customers.id, f.customerId));

    const res = await restore(childId, "Worked 2026 renewal");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await db.select().from(agreementTerms).where(eq(agreementTerms.id, srcId)))[0].status).toBe("renewed");
    expect((await db.select().from(tickets).where(eq(tickets.id, rfp.id)))[0].currentStatusId).toBe(tStatus.id);
    expect((await db.select().from(customers).where(eq(customers.id, f.customerId)))[0].status).toBe("inactive");
  });

  it("deletes a cancelled renewal, returns source to signed, writes audit row, clears worked_excluded, and narrows covering documents", async () => {
    const c = await create({ startDate: "2025-03-01", endDate: "2026-02-28", seasonLabel: "2025–26" });
    const srcId = c.body.terms[0].id;
    await sign(srcId);
    const ren = await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({ increasePct: 0, roundTo: "dollar" });
    const childId = ren.body.terms.find((t: { id: string }) => t.id !== srcId).id;
    await db.update(agreementTerms).set({ status: "renewed" }).where(eq(agreementTerms.id, srcId));
    await db.update(agreementTerms).set({ status: "cancelled" }).where(eq(agreementTerms.id, childId));

    // Covering document stored on srcId covering through childId must survive with coversThroughTermId = null
    const [coverDoc] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId: srcId, kind: "signed", filename: "multi.pdf",
      mimeType: "application/pdf", fileSize: 100, storageObjectPath: "/objects/ci4-cover.pdf",
      coversThroughTermId: childId, uploadedBy: f.userId,
    }).returning();

    expect((await loadContractIntegrity(f.companyId)).items.some(i => i.kind === "worked_excluded" && i.termId === childId)).toBe(true);

    // Non-admin refused
    role = "office";
    expect((await remove(childId)).status).toBe(403);
    role = "admin";

    const del = await remove(childId, "Customer left at end of 2025–26");
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(del.body).toMatchObject({ deletedTermId: childId, agreementId: c.body.id, auditTermId: srcId });

    // Deleted term gone; source returned to signed; worked_excluded gone; covering doc survived with null coversThroughTermId
    expect(await db.select().from(agreementTerms).where(eq(agreementTerms.id, childId))).toHaveLength(0);
    expect((await db.select().from(agreementTerms).where(eq(agreementTerms.id, srcId)))[0].status).toBe("signed");
    expect((await loadContractIntegrity(f.companyId)).items.some(i => i.termId === childId)).toBe(false);
    const [afterDoc] = await db.select().from(termDocuments).where(eq(termDocuments.id, coverDoc.id));
    expect(afterDoc).toBeTruthy();
    expect(afterDoc.coversThroughTermId).toBeNull();

    const hist = await db.select().from(termStatusHistory).where(eq(termStatusHistory.termId, srcId));
    expect(hist.some(h => h.note?.startsWith("Deleted season ") && h.note?.includes("was cancelled): Customer left at end of 2025–26"))).toBe(true);
  });

  it("refuses delete when only season, renewal source, linked to RFP, has stored doc, or invoiced (live or voided)", async () => {
    const c = await create({ startDate: "2025-03-01", endDate: "2026-02-28", seasonLabel: "2025–26" });
    const t1 = c.body.terms[0].id;

    // 1. Only season
    const onlyRes = await remove(t1);
    expect(onlyRes.status).toBe(409);
    expect(onlyRes.body.message).toMatch(/only season/i);

    await sign(t1);
    const ren = await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({ increasePct: 0, roundTo: "dollar" });
    const t2 = ren.body.terms.find((t: { id: string }) => t.id !== t1).id;

    // 2. Renewal source (t1 is renewedFromTermId of t2)
    await db.update(agreementTerms).set({ status: "cancelled" }).where(eq(agreementTerms.id, t1));
    const srcRes = await remove(t1);
    expect(srcRes.status).toBe(409);
    expect(srcRes.body.message).toMatch(/renews from it/i);
    await db.update(agreementTerms).set({ status: "signed" }).where(eq(agreementTerms.id, t1));

    // 3. Linked to RFP
    const [tType] = await db.insert(ticketTypes).values({ companyId: f.companyId, name: "RFP Request", typeKey: "rfp_request" }).returning();
    const [tStatus] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: tType.id, name: "Open", displayOrder: 0 }).returning();
    const [rfp] = await db.insert(tickets).values({
      companyId: f.companyId, customerId: f.customerId, ticketTypeId: tType.id, currentStatusId: tStatus.id,
      createdById: f.userId, title: "CI4 Del RFP",
    }).returning();
    await db.update(agreementTerms).set({ bidTicketId: rfp.id }).where(eq(agreementTerms.id, t2));
    const rfpRes = await remove(t2);
    expect(rfpRes.status).toBe(409);
    expect(rfpRes.body.message).toMatch(/RFP/i);
    await db.update(agreementTerms).set({ bidTicketId: null }).where(eq(agreementTerms.id, t2));

    // 4. Document stored on this season
    const [doc] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId: t2, kind: "signed", filename: "draft.pdf",
      mimeType: "application/pdf", fileSize: 50, storageObjectPath: "/objects/ci4-draft.pdf",
      uploadedBy: f.userId,
    }).returning();
    const docRes = await remove(t2);
    expect(docRes.status).toBe(409);
    expect(docRes.body.message).toMatch(/document/i);
    await db.delete(termDocuments).where(eq(termDocuments.id, doc.id));

    // 5. Invoiced (live line, then voided/cancelled line)
    await sign(t2);
    await db.insert(settings).values({ companyId: f.companyId, companyName: "CI4 fixture", featureFlags: '{"invoiceCenter":true}' });
    await db.update(customers).set({ qboCustomerId: "ci4-fixture-qbo" }).where(eq(customers.id, f.customerId));
    expect(await createMonthlyRun(f.companyId, f.userId, { month: "2026-04-01" })).toMatchObject({ created: 1, errors: [] });
    await db.update(agreementTerms).set({ status: "cancelled" }).where(eq(agreementTerms.id, t2));

    // Live invoice line refuses
    const liveInvRes = await remove(t2);
    expect(liveInvRes.status).toBe(409);
    expect(liveInvRes.body.message).toMatch(/invoiced/i);

    // Cancel draft -> invoice line becomes live=false, still refuses!
    const draft = (await previewMonthlyRun(f.companyId, "2026-04-01")).invoices[0];
    await cancelDraftInvoice(f.companyId, f.userId, draft.id, "CI4 void provenance test");
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, draft.id));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every(l => l.live === false)).toBe(true);
    const voidedInvRes = await remove(t2);
    expect(voidedInvRes.status).toBe(409);
    expect(voidedInvRes.body.message).toMatch(/invoiced/i);
  });
});
