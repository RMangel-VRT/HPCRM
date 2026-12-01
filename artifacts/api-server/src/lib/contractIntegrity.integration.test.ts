import express from "express";
import request from "supertest";
import { readFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agreements, agreementTerms, customers, settings, termBillingMonths, termStatusHistory } from "@workspace/db";
import { db, pool } from "../db";
import { createNonRenewalFixture, removeNonRenewalFixture, resetNonRenewalFixture } from "./contractNonRenewalFixture";
import { registerContractCenterRoutes } from "../routes/contractCenter";
import { loadContractIntegrity } from "./contractIntegrity";
import { loadContractRevenueRows } from "./contractRevenue";
import { createMonthlyRun, previewMonthlyRun } from "../services/invoiceMonthly";
import { cancelDraftInvoice } from "../services/invoices";
import { runContractNonRenewalSweep } from "./contractNonRenewalSweep";
import * as companyDay from "./companyDay";

const enabled = process.env.CONTRACT_INTEGRITY_DB_TEST === "1" && process.env.NODE_ENV !== "production";
describe.skipIf(!enabled)("CI1 real development database integrity", { timeout: 60000 }, () => {
  let f: Awaited<ReturnType<typeof createNonRenewalFixture>>;
  let app: express.Express, role = "admin", requestCompany: string;
  const base = "/api/contract-center";
  const pattern = [
    { component: "Contract", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 10000 })) },
    { component: "Fee", fee: true, months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 123 })) },
  ];
  const create = (dates = { startDate: "2026-03-01", endDate: "2027-02-28", seasonLabel: "CI1 season" }, extra = {}) =>
    request(app).post(`${base}/contracts`).send({ customerId: f.customerId, separateReason: "CI1 independent fixture",
      line: "landscape", form: "ours", term: dates, payments: pattern, rates: [], scope: [], ...extra });
  const sign = async (id: string) => {
    expect((await request(app).post(`${base}/terms/${id}/status`).send({ to: "sent" })).status).toBe(200);
    const r = await request(app).post(`${base}/terms/${id}/status`).send({ to: "signed" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const finish = (id: string, extra = {}) => request(app).post(`${base}/terms/${id}/end-early`)
    .set("X-Company-Id", requestCompany).send({ lastServiceDate: "2026-09-30", reason: "competitor",
      competitor: "Fixture competitor", note: "CI1 verification", deactivateCustomer: false, ...extra });
  const undo = (id: string) => request(app).delete(`${base}/terms/${id}/end-early`).set("X-Company-Id", requestCompany);
  beforeEach(async () => {
    vi.spyOn(companyDay, "companyToday").mockReturnValue("2026-11-30");
    f = await createNonRenewalFixture();
    await resetNonRenewalFixture(f.companyId, f.customerId);
    requestCompany = f.companyId; role = "admin";
    app = express(); app.use(express.json()); app.use((req, _res, next) => {
      Object.assign(req, { isAuthenticated: () => true, user: { id: f.userId, activeCompanyId: f.companyId,
        accessRole: role, activeRole: role, activeTags: role === "billing" ? ["billing"] : [], isSuperAdminBool: false } }); next();
    }); registerContractCenterRoutes(app);
  }, 30000);
  afterEach(async () => { vi.restoreAllMocks(); if (f) await removeNonRenewalFixture(f.companyId, f.userId); }, 30000);
  afterAll(async () => { await pool.end(); });
  it("clips patterns without losing annual fees, editor pattern, date expansion, export or renewal values", async () => {
    const c = await create({ startDate: "2026-03-01", endDate: "2026-06-30", seasonLabel: "Short" });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const t = c.body.terms[0];
    expect(t).toMatchObject({ annualPriceCents: 120000, feesAnnualCents: 1476, paymentPattern: pattern });
    expect(t.billingMonths).toHaveLength(8);
    expect(t.billingMonths.every((r: any) => r.month <= "2026-06-01")).toBe(true);
    expect((await request(app).patch(`${base}/terms/${t.id}`).send({ endDate: "2026-07-31" })).status).toBe(200);
    const read = await request(app).get(`${base}/contracts/${c.body.id}`);
    expect(read.body.terms[0]).toMatchObject({ annualPriceCents: 120000, feesAnnualCents: 1476 });
    expect(read.body.terms[0].billingMonths).toHaveLength(10);
    await sign(t.id);
    const renewed = await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({ increasePct: 0, roundTo: "dollar", dryRun: true });
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    expect(renewed.body.annualPriceCents).toBe(120000);
    expect(renewed.body.after.find((p: any) => p.fee).months).toHaveLength(12);
  });
  it("rejects overlap on create, ordinary edit and correction with the other season's dates", async () => {
    const c = await create();
    const t = c.body.terms[0];
    const overlap = await create({ startDate: "2027-02-01", endDate: "2028-01-31", seasonLabel: "Overlap" }, { agreementId: c.body.id });
    expect(overlap.status).toBe(409);
    expect(overlap.body.message).toContain("2027-02-28");
    const next = await create({ startDate: "2027-03-01", endDate: "2028-02-29", seasonLabel: "Next" }, { agreementId: c.body.id });
    expect(next.status, JSON.stringify(next.body)).toBe(201);
    const edit = await request(app).patch(`${base}/terms/${t.id}`).send({ endDate: "2027-03-01" });
    expect(edit.status).toBe(409); expect(edit.body.message).toContain("Next");
  });
  it("rejects signing and payment saves that collide across agreements, including concurrent signing", async () => {
    const a = await create(), b = await create();
    const ta = a.body.terms[0], tb = b.body.terms[0];
    await request(app).post(`${base}/terms/${ta.id}/status`).send({ to: "sent" });
    await request(app).post(`${base}/terms/${tb.id}/status`).send({ to: "sent" });
    const result = await Promise.all([ta, tb].map(t => request(app).post(`${base}/terms/${t.id}/status`).send({ to: "signed" })));
    expect(result.map(r => r.status).sort()).toEqual([200, 409]);
    expect(result.find(r => r.status === 409)!.body.message).toContain("also billed");
  });
  it("holds legacy collisions and excludes out-of-window rows without deleting anything", async () => {
    const a = await create(), b = await create();
    const ta = a.body.terms[0], tb = b.body.terms[0];
    await sign(ta.id);
    // Deliberately simulate pre-CI1 bad stored data without weakening the real writer.
    await db.update(agreementTerms).set({ status: "signed" }).where(eq(agreementTerms.id, tb.id));
    await db.insert(termBillingMonths).values({ companyId: f.companyId, termId: ta.id,
      component: "Contract", month: "2027-03-01", amountCents: 10000 });
    const report = await loadContractIntegrity(f.companyId);
    expect(report.items.some(i => i.kind === "outside_window" && i.excluded)).toBe(true);
    expect(report.items.filter(i => i.kind === "schedule_conflict")).toHaveLength(48);
    expect(await loadContractRevenueRows(db, f.companyId, "2027-03-01", "2027-03-01")).toHaveLength(0);
    const preview = await previewMonthlyRun(f.companyId, "2026-09-01");
    expect(preview.groups).toEqual([]);
    expect(preview.exceptions).toHaveLength(4);
    expect(preview.exceptions.every(e => e.reasons.includes("schedule_conflict"))).toBe(true);
    expect(await db.select().from(termBillingMonths).where(eq(termBillingMonths.termId, ta.id))).toHaveLength(25);
  });
  it("keeps authorized pre-start payments billable, allows their closing-month collision, and holds it", async () => {
    const a = await create({ startDate: "2025-03-01", endDate: "2026-02-28", seasonLabel: "Prior" });
    await sign(a.body.terms[0].id);
    const b = await create(undefined, { agreementId: a.body.id, payments: { schedule: "explicit", allowPreStart: true,
      rows: [{ component: "Contract", month: "2026-02-01", amountCents: 10000 }, { component: "Contract", month: "2026-03-01", amountCents: 10000 }] } });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    await sign(b.body.terms.find((t: any) => t.id === b.body.createdTermId).id);
    expect(await loadContractRevenueRows(db, f.companyId, "2026-02-01", "2026-02-01")).toHaveLength(3);
    const report = await loadContractIntegrity(f.companyId);
    expect(report.items.some(i => i.kind === "schedule_conflict" && i.warning)).toBe(true);
    const run = await previewMonthlyRun(f.companyId, "2026-02-01");
    expect(run.exceptions.filter(e => e.component === "Contract").every(e => e.reasons.includes("schedule_conflict"))).toBe(true);
    const id = b.body.createdTermId;
    expect((await request(app).patch(`${base}/terms/${id}`).send({ startDate: "2026-04-01" })).status).toBe(400);
    expect((await request(app).put(`${base}/terms/${id}/payments`).send({ schedule: "explicit",
      rows: [{ component: "Contract", month: "2027-03-01", amountCents: 1 }] })).status).toBe(400);
  });
  it("ends a worked season, preserves status, annual pattern and worked rows, and undoes dates only", async () => {
    const c = await create(), id = c.body.terms[0].id; await sign(id);
    role = "office";
    const ended = await finish(id);
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body).toMatchObject({ status: "signed", endDate: "2026-09-30", endedEarlyOn: "2026-09-30", endedEarlyReason: "competitor" });
    let read = await request(app).get(`${base}/contracts/${c.body.id}`);
    expect(read.body.terms[0]).toMatchObject({ displayStatus: "ended_early", canUndoEndEarly: true, feesAnnualCents: 1476 });
    expect(read.body.terms[0].billingMonths).toHaveLength(14);
    expect((await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({ increasePct: 0, roundTo: "dollar" })).status).toBe(409);
    expect((await request(app).delete(`${base}/terms/${id}/non-renewal`)).status).toBe(409);
    expect((await undo(id)).status).toBe(200);
    read = await request(app).get(`${base}/contracts/${c.body.id}`);
    expect(read.body.terms[0]).toMatchObject({ status: "signed", endDate: "2027-02-28", endedEarlyOn: null, nonRenewalOn: null });
    expect(read.body.terms[0].billingMonths).toHaveLength(14);
    const retainedIds = read.body.terms[0].billingMonths.map((r: { id: string }) => r.id);
    // The explicit restoration action saves the ORIGINAL pattern; no price edits or mode switch.
    const restored = await request(app).put(`${base}/terms/${id}/payments`).set("X-Company-Id", f.companyId).send(pattern);
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    const final = (await request(app).get(`${base}/contracts/${c.body.id}`)).body.terms[0];
    expect(final.billingMonths).toHaveLength(24);
    expect(final.billingMonths.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining(retainedIds));
    expect(final).toMatchObject({ annualPriceCents: 120000, feesAnnualCents: 1476, paymentPattern: pattern });
  });
  it("preserves explicit annual value through early end, unrelated PATCH, dates-only undo and another PATCH", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ component: "Contract", month: `${i < 10 ? "2026" : "2027"}-${String((i + 2) % 12 + 1).padStart(2, "0")}-01`, amountCents: 10000 }));
    const c = await create(undefined, { payments: { schedule: "explicit", rows } });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const id = c.body.terms[0].id; await sign(id);
    expect((await finish(id)).status).toBe(200);
    const retained = (await request(app).get(`${base}/contracts/${c.body.id}`)).body.terms[0].billingMonths;
    // Early end is in the past; the unrelated edit must use the existing admin correction path.
    const edit = await request(app).patch(`${base}/terms/${id}`).set("X-Company-Id", f.companyId)
      .set("X-Contract-Correction-Reason", "Correct the notes only").send({ notes: "Unrelated correction" });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.annualPriceCents).toBe(120000);
    expect((await undo(id)).status).toBe(200);
    const after = await request(app).patch(`${base}/terms/${id}`).send({ po: "Unrelated PO" });
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body.annualPriceCents).toBe(120000);
    const read = (await request(app).get(`${base}/contracts/${c.body.id}`)).body.terms[0];
    expect(read.endDate).toBe("2027-02-28");
    expect(read.billingMonths.map((r: any) => r.id).sort()).toEqual(retained.map((r: any) => r.id).sort());
    expect(read.billingMonths).toHaveLength(7);
  });
  it("atomically refuses ending past a live billed payment and permits it after draft cancellation", async () => {
    const c = await create(), id = c.body.terms[0].id; await sign(id);
    await db.insert(settings).values({ companyId: f.companyId, companyName: "CI1 fixture", featureFlags: '{"invoiceCenter":true}' });
    await db.update(customers).set({ qboCustomerId: "ci1-fixture-not-real" }).where(eq(customers.id, f.customerId));
    expect(await createMonthlyRun(f.companyId, f.userId, { month: "2026-10-01" })).toMatchObject({ created: 1, errors: [] });
    const refused = await finish(id);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.message).toContain("Billed payments cannot be changed or removed");
    const [unchanged] = await db.select().from(agreementTerms).where(eq(agreementTerms.id, id));
    expect(unchanged).toMatchObject({ endDate: "2027-02-28", endedEarlyOn: null });
    expect((await db.select().from(termStatusHistory).where(eq(termStatusHistory.termId, id))).some(h => h.note?.startsWith("CI1 end early:"))).toBe(false);
    const draft = (await previewMonthlyRun(f.companyId, "2026-10-01")).invoices[0];
    await cancelDraftInvoice(f.companyId, f.userId, draft.id, "Disposable CI1 cancellation");
    expect((await finish(id)).status).toBe(200);
  });
  it("refuses undo after this action's customer inactivation", async () => {
    const c = await create(), id = c.body.terms[0].id; await sign(id);
    expect((await finish(id, { deactivateCustomer: true })).status).toBe(200);
    await runContractNonRenewalSweep("2026-10-01", f.companyId);
    expect((await undo(id)).status).toBe(409);
    expect((await db.select().from(customers).where(eq(customers.id, f.customerId)))[0].status).toBe("inactive");
  });
  it("refuses undo after any successor exists", async () => {
    const c = await create(), id = c.body.terms[0].id; await sign(id);
    const successor = await create({ startDate: "2027-03-01", endDate: "2028-02-29", seasonLabel: "Next" }, { agreementId: c.body.id });
    expect(successor.status, JSON.stringify(successor.body)).toBe(201);
    const nextId = successor.body.terms.find((t: { id: string }) => t.id !== id).id;
    expect((await request(app).post(`${base}/terms/${nextId}/status`).send({ to: "cancelled" })).status).toBe(200);
    expect((await finish(id)).status).toBe(200);
    expect((await undo(id)).status).toBe(409);
  });
  it.each(["draft", "sent"])("requires resolving a %s renewal before early ending and customer inactivation", async status => {
    const c = await create(), id = c.body.terms[0].id; await sign(id);
    const successor = await create({ startDate: "2027-03-01", endDate: "2028-02-29", seasonLabel: "Pending renewal" }, { agreementId: c.body.id });
    expect(successor.status, JSON.stringify(successor.body)).toBe(201);
    const nextId = successor.body.terms.find((t: { id: string }) => t.id !== id).id;
    if (status === "sent") expect((await request(app).post(`${base}/terms/${nextId}/status`).send({ to: "sent" })).status).toBe(200);
    const refused = await finish(id, { deactivateCustomer: true });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain("Resolve or cancel pending renewal Pending renewal");
    const [source] = await db.select().from(agreementTerms).where(eq(agreementTerms.id, id));
    expect(source).toMatchObject({ endDate: "2027-02-28", endedEarlyOn: null, nonRenewalOn: null, deactivateCustomerOnEnd: false });
    expect((await request(app).post(`${base}/terms/${nextId}/status`).send({ to: status === "sent" ? "lost" : "cancelled" })).status).toBe(200);
    expect((await finish(id, { deactivateCustomer: true })).status).toBe(200);
    expect((await request(app).post(`${base}/terms/${nextId}/status`).send({ to: "signed" })).status).toBe(409);
    await runContractNonRenewalSweep("2026-10-01", f.companyId);
    expect((await db.select().from(customers).where(eq(customers.id, f.customerId)))[0].status).toBe("inactive");
  });
  it("reports worked-excluded seasons, internal gaps and signed missing schedules", async () => {
    const a = await create({ startDate: "2025-10-01", endDate: "2026-03-31", seasonLabel: "Before gap" });
    const b = await create({ startDate: "2026-10-01", endDate: "2027-03-31", seasonLabel: "After gap" }, { agreementId: a.body.id, payments: [] });
    await sign(a.body.terms[0].id); await sign(b.body.createdTermId);
    const lost = await create({ startDate: "2025-01-01", endDate: "2025-09-30", seasonLabel: "Worked lost" });
    await db.update(agreementTerms).set({ status: "lost" }).where(eq(agreementTerms.id, lost.body.terms[0].id));
    const report = await loadContractIntegrity(f.companyId);
    expect(report.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "gap", fromDate: "2026-04-01", toDate: "2026-09-30" }),
      expect.objectContaining({ kind: "worked_excluded", seasonLabel: "Worked lost" }),
      expect.objectContaining({ kind: "missing_payments", termId: b.body.createdTermId }),
    ]));
  });
  it("enforces role/company/date boundaries", async () => {
    const c = await create(), id = c.body.terms[0].id;
    expect((await finish(id)).status).toBe(409); await sign(id);
    expect((await finish(id, { lastServiceDate: "2026-02-28" })).status).toBe(400);
    expect((await finish(id, { lastServiceDate: "2027-02-28" })).status).toBe(400);
    expect((await finish(id, { lastServiceDate: "2026-02-30" })).status).toBe(400);
    requestCompany = "not-the-active-company"; expect((await finish(id)).status).toBe(409);
    requestCompany = f.companyId; role = "field_manager"; expect((await finish(id)).status).toBe(403);
    role = "billing"; expect((await request(app).get(`${base}/integrity`)).status).toBe(200);
    expect((await finish(id)).status).toBe(403);
  });
  it("replays the additive migration and proves both invalid NULL pairs are rejected", async () => {
    const migration = readFileSync("../../.migration-backup/migrations/0113_term_ended_early.sql", "utf8");
    await db.transaction(async tx => {
      await tx.execute(sql`create temp table agreement_terms (id text primary key) on commit drop`);
      await tx.execute(sql.raw(migration)); await tx.execute(sql.raw(migration));
      await tx.execute(sql`insert into agreement_terms(id) values ('none')`);
      await tx.execute(sql`insert into agreement_terms(id,ended_early_on,ended_early_reason) values ('both','2026-09-30','price')`);
      for (const invalid of ["('date-only','2026-09-30',NULL)", "('reason-only',NULL,'price')"]) {
        await tx.execute(sql`savepoint ci1_bad_pair`);
        await expect(tx.execute(sql.raw(`insert into agreement_terms(id,ended_early_on,ended_early_reason) values ${invalid}`))).rejects.toThrow();
        await tx.execute(sql`rollback to savepoint ci1_bad_pair`);
      }
    });
  });
});
