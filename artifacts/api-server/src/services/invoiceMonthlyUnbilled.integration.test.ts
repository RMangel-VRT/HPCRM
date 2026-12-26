import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { companies, customers, agreements, agreementTerms, termBillingMonths, invoiceLines, invoices, settings, users,
  pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { contractBillingStart, createMonthlyRun, previewMonthlyRun, unbilledContractPayments } from "./invoiceMonthly";
import { cancelDraftInvoice, patchDraftInvoice, reviseInvoice } from "./invoices";
import { loadContractRevenueRows } from "../lib/contractRevenue";
import { fullDetail } from "../lib/contractCenterPersistence";
import { invoicingSummary } from "../routes/dashboardSections";
import { registerInvoiceRoutes } from "../routes/invoices";
import type { UserWithContext } from "../auth";

const companyIds: string[] = [];
const actor = randomUUID();
let actorReady: Promise<unknown> | undefined;
const nov = "2025-11-01", dec = "2025-12-01", jan = "2026-01-01", feb = "2026-02-01";
const today = "2026-01-10";

afterAll(async () => {
  if (companyIds.length) {
    await db.delete(invoices).where(inArray(invoices.companyId, companyIds));
    await db.delete(companies).where(inArray(companies.id, companyIds));
  }
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

async function company() {
  const id = `mb1-${randomUUID()}`;
  companyIds.push(id);
  await db.insert(companies).values({ id, name: "MB1 disposable", slug: id });
  await db.insert(settings).values({ companyId: id, companyName: "MB1 disposable", featureFlags: '{"invoiceCenter":true}' });
  await (actorReady ??= db.insert(users).values({ id: actor, name: "MB1 fixture", passwordHash: "not-a-login" }).then());
  return id;
}
async function customer(companyId: string, name: string, linked = true) {
  const [row] = await db.insert(customers).values({ companyId, name, street: "1 Test Lane", city: "Test", state: "CO", zip: "00000",
    qboCustomerId: linked ? randomUUID() : null }).returning();
  return row.id;
}
async function season(companyId: string, customerId: string, extra: Partial<typeof agreementTerms.$inferInsert> = {}, agreementId?: string) {
  agreementId ??= (await db.insert(agreements).values({ companyId, customerId }).returning())[0].id;
  const [row] = await db.insert(agreementTerms).values({ companyId, agreementId,
    line: "landscape", form: "ours", seasonLabel: "2025", startDate: "2025-01-01", endDate: "2026-12-31",
    billingType: "equal_monthly", status: "signed", ...extra }).returning();
  return row;
}
async function pay(companyId: string, termId: string, month: string, amountCents = 10000, component = "Contract", isFee = false) {
  const [row] = await db.insert(termBillingMonths).values({ companyId, termId, month, amountCents, component, isFee }).returning();
  return row.id;
}
/** Stands in for a QuickBooks push; no external invoice is ever created. */
async function issue(companyId: string, month: string, customerId?: string) {
  await db.update(invoices).set({ status: "issued", qboInvoiceId: `fake-${randomUUID()}`, qboState: "pushed" })
    .where(and(eq(invoices.companyId, companyId), eq(invoices.periodMonth, month), eq(invoices.status, "draft"),
      ...(customerId ? [eq(invoices.customerId, customerId)] : [])));
}
const monthly = (companyId: string, month: string) => db.select().from(invoices)
  .where(and(eq(invoices.companyId, companyId), eq(invoices.periodMonth, month))).orderBy(asc(invoices.invoiceSeq), asc(invoices.revision));
const linesOf = (invoiceId: string) => db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId)).orderBy(asc(invoiceLines.displayOrder));
/** A company whose CRM billing started with one issued December invoice. */
async function started() {
  const companyId = await company();
  const customerId = await customer(companyId, "Alpha HOA");
  const term = await season(companyId, customerId);
  const decPayment = await pay(companyId, term.id, dec);
  await createMonthlyRun(companyId, null, { month: dec });
  await issue(companyId, dec);
  return { companyId, customerId, term, decPayment };
}
const monthOfResult = async (companyId: string, month: string, day = today) =>
  (await unbilledContractPayments(companyId, day)).months.find(m => m.month === month);

describe("MB1 billing start month", () => {
  it("is null with drafts only, the earliest issued month after, and ignores void and cancelled", async () => {
    const companyId = await company();
    const term = await season(companyId, await customer(companyId, "Start"));
    for (const month of [nov, dec, jan]) await pay(companyId, term.id, month);
    for (const month of [nov, dec, jan]) await createMonthlyRun(companyId, null, { month });
    expect(await contractBillingStart(db, companyId)).toBeNull();
    expect(await unbilledContractPayments(companyId, today)).toEqual({ billingStartMonth: null, months: [], count: 0 });
    expect(await previewMonthlyRun(companyId, nov)).toMatchObject({ billingStartMonth: null, beforeBillingStart: false });
    await issue(companyId, jan);
    expect(await contractBillingStart(db, companyId)).toBe(jan);
    await issue(companyId, dec);
    expect(await contractBillingStart(db, companyId)).toBe(dec);
    const [draft] = await monthly(companyId, nov);
    await cancelDraftInvoice(companyId, null, draft.id, "Disposable");
    expect(await contractBillingStart(db, companyId)).toBe(dec);
    await db.update(invoices).set({ status: "void" }).where(and(eq(invoices.companyId, companyId), eq(invoices.periodMonth, dec)));
    expect(await contractBillingStart(db, companyId)).toBe(jan);
  });

  it("previews nothing before the start and refuses to create, keeping existing invoices visible", async () => {
    const { companyId, customerId, term } = await started();
    await pay(companyId, term.id, nov);
    await season(companyId, await customer(companyId, "Storm"), { line: "snow", snowPricing: "time_and_materials", billingType: "time_and_materials" });
    const run = await previewMonthlyRun(companyId, nov);
    expect(run).toMatchObject({ beforeBillingStart: true, billingStartMonth: dec, groups: [], exceptions: [], snowTmCount: 0, invoices: [] });
    await expect(createMonthlyRun(companyId, null, { month: nov })).rejects.toMatchObject({ status: 409, error: "BEFORE_BILLING_START" });
    expect(await monthly(companyId, nov)).toHaveLength(0);
    // A draft made before the rule is still returned for its month.
    await db.insert(invoices).values({ companyId, customerId, invoicePrefix: "MA", invoiceSeq: 9000, kind: "monthly",
      periodMonth: nov, txnDate: nov, title: "Older draft", status: "draft" });
    expect((await previewMonthlyRun(companyId, nov)).invoices).toHaveLength(1);
  });
});

describe("MB1 unbilled contract payments", () => {
  it("lists a renewal signed after its month was run, and clears it once created", async () => {
    const companyId = await company();
    const first = await season(companyId, await customer(companyId, "Alpha"));
    await pay(companyId, first.id, dec);
    const late = await customer(companyId, "Late Signer");
    const sent = await season(companyId, late, { status: "sent" });
    const paymentId = await pay(companyId, sent.id, dec, 4200);
    await createMonthlyRun(companyId, null, { month: dec });
    await issue(companyId, dec);
    expect((await monthOfResult(companyId, dec))?.blocked).toMatchObject([{ paymentId, reasons: ["unsigned"] }]);
    await db.update(agreementTerms).set({ status: "signed" }).where(eq(agreementTerms.id, sent.id));
    expect((await monthOfResult(companyId, dec))).toEqual({ month: dec, notRun: false, blocked: [],
      ready: [{ customerId: late, customerName: "Late Signer", prefix: "MA", amountCents: 4200, components: ["Contract"], issuedInvoiceNumber: null }] });
    expect((await createMonthlyRun(companyId, null, { month: dec })).created).toBe(1);
    expect(await unbilledContractPayments(companyId, today)).toEqual({ billingStartMonth: dec, months: [], count: 0 });
  });

  it("shows a draft renewal without billing it, only while nothing else covers that line that month", async () => {
    const { companyId, customerId, term } = await started();
    await db.update(agreementTerms).set({ endDate: "2025-12-31" }).where(eq(agreementTerms.id, term.id));
    const draft = await season(companyId, customerId, { status: "draft", renewedFromTermId: term.id, seasonLabel: "2026",
      startDate: "2026-01-01", endDate: "2026-12-31" }, term.agreementId);
    const paymentId = await pay(companyId, draft.id, jan, 7700);
    await pay(companyId, draft.id, feb, 7700);
    const run = await previewMonthlyRun(companyId, jan);
    expect(run.groups).toHaveLength(0);
    expect(run.exceptions).toMatchObject([{ paymentId, reasons: ["renewal_draft"] }]);
    expect(run.totals.needsAttention).toBe(0);
    expect(await createMonthlyRun(companyId, null, { month: jan })).toMatchObject({ created: 0, waiting: 1 });
    expect(await monthly(companyId, jan)).toHaveLength(0);
    expect((await monthOfResult(companyId, jan))?.blocked).toMatchObject([{ paymentId, reasons: ["renewal_draft"] }]);
    const reasons = async (month: string) => (await previewMonthlyRun(companyId, month)).exceptions.filter(e => e.reasons.includes("renewal_draft")).length;

    await db.update(agreementTerms).set({ nonRenewalOn: "2025-12-01" }).where(eq(agreementTerms.id, term.id));
    expect(await reasons(jan)).toBe(0);
    await db.update(agreementTerms).set({ nonRenewalOn: null }).where(eq(agreementTerms.id, term.id));

    // Another in-effect season bills the same line in January only ("both" matches landscape).
    const cover = await season(companyId, customerId, { line: "both", seasonLabel: "cover" });
    const coverPayment = await pay(companyId, cover.id, jan, 100, "Cover");
    expect(await reasons(jan)).toBe(0);
    expect(await reasons(feb)).toBe(1);
    const february = await monthOfResult(companyId, feb, "2026-02-10");
    expect(february?.blocked.some(e => e.reasons.includes("renewal_draft"))).toBe(true);
    await db.delete(termBillingMonths).where(eq(termBillingMonths.id, coverPayment));
    // A different line does not cover it.
    const snow = await season(companyId, customerId, { line: "snow", snowPricing: "flat_rate", snowFlatPriceCents: 1, seasonLabel: "snow" });
    await pay(companyId, snow.id, jan, 100, "Snow");
    expect(await reasons(jan)).toBe(1);

    // A draft that isn't a renewal never appears.
    await db.update(agreementTerms).set({ renewedFromTermId: null }).where(eq(agreementTerms.id, draft.id));
    expect(await reasons(jan)).toBe(0);
    expect((await previewMonthlyRun(companyId, jan)).exceptions.some(e => e.termId === draft.id)).toBe(false);
  });

  it("puts a late charge on a new draft and never changes the issued invoice or an open revision", async () => {
    const { companyId, customerId, term } = await started();
    const [original] = await monthly(companyId, dec);
    await reviseInvoice(companyId, actor, original.id);
    const snapshot = async () => {
      const rows = (await monthly(companyId, dec)).filter(r => r.invoiceSeq === original.invoiceSeq);
      return Promise.all(rows.map(async row => ({ row, lines: await linesOf(row.id) })));
    };
    const before = await snapshot();
    expect(before).toHaveLength(2);
    const paymentId = await pay(companyId, term.id, dec, 2500, "Late fee", true);
    const number = `MA-${original.invoiceSeq}`;
    expect((await monthOfResult(companyId, dec))?.ready).toMatchObject([{ customerId, amountCents: 2500, issuedInvoiceNumber: number }]);
    const preview = await previewMonthlyRun(companyId, dec);
    expect(preview.totals).toMatchObject({ invoiceCount: 2, maCount: 2, amountCents: 12500 });
    expect(await createMonthlyRun(companyId, null, { month: dec })).toMatchObject({ created: 1, errors: [] });
    expect(await snapshot()).toEqual(before);
    const added = (await monthly(companyId, dec)).find(r => r.invoiceSeq !== original.invoiceSeq)!;
    expect(added).toMatchObject({ status: "draft", title: "December 2025 contract billing (added charges)", supersedesInvoiceId: null });
    expect(added.invoiceSeq).toBeGreaterThan(original.invoiceSeq);
    expect((await linesOf(added.id)).map(l => l.sourceId)).toEqual([paymentId]);
    expect((await createMonthlyRun(companyId, null, { month: dec })).created).toBe(0);
    expect(await monthly(companyId, dec)).toHaveLength(3);
    expect((await previewMonthlyRun(companyId, dec)).totals).toMatchObject({ invoiceCount: 2, amountCents: 12500 });
  });

  it("still appends a late charge to an open ordinary draft, keeping the user's title and memo", async () => {
    const { companyId, term } = await started();
    await pay(companyId, term.id, jan);
    await createMonthlyRun(companyId, null, { month: jan });
    const [draft] = await monthly(companyId, jan);
    await patchDraftInvoice(companyId, null, draft.id, { title: "Owner title", memo: "Owner memo" });
    await pay(companyId, term.id, jan, 300, "Late fee", true);
    // The ready group folds into the draft, so it is not counted as a second invoice.
    expect((await previewMonthlyRun(companyId, jan)).totals.invoiceCount).toBe(1);
    expect((await createMonthlyRun(companyId, null, { month: jan })).created).toBe(0);
    const after = await monthly(companyId, jan);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: draft.id, title: "Owner title", memo: "Owner memo" });
    expect(await linesOf(draft.id)).toHaveLength(2);
  });

  it("brings back the payments of a cancelled draft", async () => {
    const { companyId, term, customerId } = await started();
    await pay(companyId, term.id, jan, 8800);
    await createMonthlyRun(companyId, null, { month: jan });
    expect(await monthOfResult(companyId, jan)).toBeUndefined();
    const [draft] = await monthly(companyId, jan);
    await cancelDraftInvoice(companyId, null, draft.id, "Disposable");
    expect(await monthOfResult(companyId, jan)).toMatchObject({ notRun: true, ready: [{ customerId, amountCents: 8800 }] });
  });

  it("lists held lines in a past month with their reason", async () => {
    const { companyId } = await started();
    const review = await season(companyId, await customer(companyId, "Review"), { needsReview: true, reviewNote: "Check price" });
    const unlinked = await season(companyId, await customer(companyId, "Unlinked", false));
    const unsorted = await season(companyId, await customer(companyId, "Unsorted"));
    await pay(companyId, review.id, dec);
    await pay(companyId, unlinked.id, dec);
    await pay(companyId, unsorted.id, dec, 500, "Pond service");
    const entry = await monthOfResult(companyId, dec);
    expect(entry?.notRun).toBe(false);
    expect(Object.fromEntries(entry!.blocked.map(e => [e.customerName, e.reasons]))).toEqual({
      Review: ["needs_review"], Unlinked: ["customer_unlinked"], Unsorted: ["category_missing"] });
    expect((await unbilledContractPayments(companyId, today)).count).toBe(3);
  });

  it("counts a month that hasn't been run once, and never $0 payments or future months", async () => {
    const { companyId, term } = await started();
    const others = [];
    for (const name of ["Bravo", "Charlie"]) others.push(await season(companyId, await customer(companyId, name)));
    const zero = await season(companyId, await customer(companyId, "Zero"));
    const zeroHeld = await season(companyId, await customer(companyId, "Zero held"), { needsReview: true });
    for (const t of [term, ...others]) { await pay(companyId, t.id, jan); await pay(companyId, t.id, feb); }
    await pay(companyId, zero.id, dec, 0);
    await pay(companyId, zeroHeld.id, dec, 0);
    const result = await unbilledContractPayments(companyId, today);
    expect(result.count).toBe(1);
    expect(result.months.map(m => m.month)).toEqual([jan]);
    expect(result.months[0]).toMatchObject({ notRun: true, blocked: [] });
    expect(result.months[0].ready.map(r => r.customerName)).toEqual(["Alpha HOA", "Bravo", "Charlie"]);
    // Once February starts, January is three separate missed bills plus February's one "not run".
    const later = await unbilledContractPayments(companyId, "2026-02-01");
    expect(later.months.map(m => [m.month, m.notRun])).toEqual([[jan, false], [feb, true]]);
    expect(later.count).toBe(4);
  });

  it("never includes another company's payments", async () => {
    const mine = await started();
    const theirs = await started();
    const paymentId = await pay(theirs.companyId, theirs.term.id, jan, 999);
    await pay(theirs.companyId, theirs.term.id, dec, 111, "Late fee", true);
    expect(await unbilledContractPayments(mine.companyId, today)).toEqual({ billingStartMonth: dec, months: [], count: 0 });
    const result = await unbilledContractPayments(theirs.companyId, today);
    expect(result.count).toBe(2);
    expect(JSON.stringify(result)).not.toContain(mine.customerId);
    expect(paymentId).toBeTruthy();
  });

  it("leaves every other caller of the revenue loader unchanged when draft renewals exist", async () => {
    const { companyId, customerId, term } = await started();
    const load = () => loadContractRevenueRows(db, companyId, dec, feb);
    const basis = () => loadContractRevenueRows(db, companyId, dec, feb, { includeLostFrom: dec });
    const before = [await load(), await basis()];
    const draft = await season(companyId, customerId, { status: "draft", renewedFromTermId: term.id }, term.agreementId);
    await pay(companyId, draft.id, jan, 7700, "Renewal");
    expect([await load(), await basis()]).toEqual(before);
    expect(Object.keys(before[0][0])).not.toContain("renewedFromTermId");
  });
});

describe("MB1 endpoints and readers", () => {
  const billingApp = (companyId: string, role = "office") => {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
      req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
      req.user = { id: actor, activeCompanyId: companyId, activeRole: role, accessRole: role, activeTags: [] } as unknown as Express.User;
      next();
    });
    registerInvoiceRoutes(app); return app;
  };
  it("serves the unbilled check behind billing access and the feature flag", async () => {
    const { companyId, term } = await started();
    await pay(companyId, term.id, dec, 100, "Late fee", true);
    const url = "/api/invoices/runs/monthly/unbilled";
    const ok = await request(billingApp(companyId)).get(url);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ billingStartMonth: dec });
    expect(ok.body.months[0].month).toBe(dec);
    expect((await request(billingApp(companyId, "field")).get(url)).status).toBe(403);
    await db.update(settings).set({ featureFlags: "{}" }).where(eq(settings.companyId, companyId));
    expect((await request(billingApp(companyId)).get(url)).status).toBe(404);
  });

  it("adds the count to the dashboard invoicing summary only with Invoice Center on", async () => {
    const { companyId, term } = await started();
    const user = { id: actor, activeCompanyId: companyId, activeRole: "admin", accessRole: "admin", activeTags: [],
      isSuperAdminBool: false, language: "en" } as unknown as UserWithContext;
    const now = new Date("2026-01-10T18:00:00Z");
    const clean = await invoicingSummary(user, now);
    await pay(companyId, term.id, dec, 100, "Late fee", true);
    await pay(companyId, term.id, jan);
    expect(await invoicingSummary(user, now)).toMatchObject({ total: clean.total + 2, overdue: clean.overdue + 2,
      oldest: { label: "Alpha HOA", detail: "Not invoiced · December 2025", href: `/dashboard/invoicing/runs/monthly?month=${dec}` } });
    await createMonthlyRun(companyId, null, { month: dec });
    expect((await invoicingSummary({ ...user, language: "es" }, now)).oldest).toMatchObject({ label: "enero de 2026",
      href: `/dashboard/invoicing/runs/monthly?month=${jan}` });
    await db.update(settings).set({ featureFlags: "{}" }).where(eq(settings.companyId, companyId));
    const off = await invoicingSummary(user, now);
    expect(off.oldest?.href ?? "").not.toContain("runs/monthly");
  });

  it("returns the billing start with the contract detail", async () => {
    const { companyId, term } = await started();
    expect((await fullDetail(db, companyId, term.agreementId)).billingStartMonth).toBe(dec);
  });
});
