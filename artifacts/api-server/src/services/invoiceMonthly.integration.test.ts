import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { companies, customers, agreements, agreementTerms, termBillingMonths, invoiceLines, invoices,
  invoiceComponentCategories, qboUmbrellaItems, UMBRELLA_KEYS, CONTRACT_ITEM_KEYS, users, settings, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { classifyMonthlyRows, monthlyCategory, monthlyPrefix, createMonthlyRun, previewMonthlyRun,
  saveComponentCategories, monthlyRunReminder } from "./invoiceMonthly";
import { loadContractRevenueRows, summarizeBillingMonth, type ContractBillingRevenueRow } from "../lib/contractRevenue";
import { cancelDraftInvoice, patchInvoiceLine, patchDraftInvoice } from "./invoices";
import { provisionUmbrellas } from "./qboItems";
import { closeDocumentBrowser } from "./documents/browser";
import { registerContractCenterRoutes } from "../routes/contractCenter";

const companyId = `ic7-${randomUUID()}`, other = `ic7-${randomUUID()}`;
const actor = randomUUID();
const month = "2032-12-01";
let landscape: string, snow: string, parent: string;
let review: string, unlinked: string, unsigned: string;
const source = (extra: Partial<ContractBillingRevenueRow> = {}): ContractBillingRevenueRow => ({
  agreementId: "a", customerId: "parent", customerName: "Parent", termId: "t", seasonLabel: "2032",
  line: "landscape", form: "ours", startDate: "2032-01-01", endDate: "2032-12-31",
  notRenewing: false, stream: "contract", component: "Contract", isFee: false, month,
  amountCents: 12345, paymentId: "p", po: null, needsReview: false, reviewNote: null, snowPricing: null,
  status: "signed", billingType: "equal_monthly", qboCustomerId: "qbo-parent", ...extra,
});
async function customer(name: string, linked = true) {
  const [row] = await db.insert(customers).values({ companyId, name, street: "123 Test Lane", city: "Test", state: "CO", zip: "00000",
    qboCustomerId: linked ? randomUUID() : null }).returning();
  return row.id;
}
async function term(customerId: string, extra: Partial<typeof agreementTerms.$inferInsert> = {}) {
  const [agreement] = await db.insert(agreements).values({ companyId, customerId }).returning();
  const [row] = await db.insert(agreementTerms).values({ companyId, agreementId: agreement.id,
    line: "landscape", form: "ours", seasonLabel: "2032", startDate: "2032-01-01", endDate: "2032-12-31",
    billingType: "equal_monthly", status: "signed", ...extra }).returning();
  return row.id;
}
async function payments(termId: string, rows: Array<{ component: string; amountCents: number; isFee?: boolean }>, period = month) {
  await db.insert(termBillingMonths).values(rows.map(row => ({ companyId, termId, month: period, ...row })));
}
beforeAll(async () => {
  await db.insert(companies).values([companyId, other].map(id => ({ id, name: "IC7 disposable", slug: id })));
  await db.insert(users).values({ id: actor, name: "IC7 owner endpoint fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC7 disposable", featureFlags: '{"invoiceCenter":true}' });
  landscape = await customer("IC7 grounds and chemical");
  snow = await customer("IC7 snow");
  parent = await customer("IC7 parent bank");
  const lt = await term(landscape, { po: "PO-L" });
  await payments(lt, [{ component: "Contract", amountCents: 10001 }, { component: "Chemical", amountCents: 2002 },
    { component: "Admin fee", amountCents: 303, isFee: true }]);
  await payments(lt, [{ component: "Contract", amountCents: 999 }], "2032-11-01");
  const st = await term(snow, { line: "snow", snowPricing: "flat_rate", snowFlatPriceCents: 5005, po: "PO-S" });
  await payments(st, [{ component: "Snow", amountCents: 5005 }, { component: "Snow fee", amountCents: 101, isFee: true }]);
  const pt = await term(parent, { po: "PO-P1", form: "theirs" });
  await payments(pt, [{ component: "Branch North", amountCents: 7007 }, { component: "Branch South", amountCents: 8008 }]);
  await payments(await term(parent, { po: "PO-P2", form: "theirs" }), [{ component: "Contract", amountCents: 1000 }]);
});
afterAll(async () => {
  await closeDocumentBrowser();
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(sql`${companies.id} IN (${companyId},${other})`);
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

describe("monthly contract billing mapping", () => {
  it.each([
    ["Snow", false, "snow_contract"], ["Chemical", false, "chemical_contract"], ["Contract", false, "grounds_contract"],
    ["Grounds maintenance", false, "grounds_contract"], ["Snow", true, "fees_surcharges"], ["snow", false, null],
    ["Maintenance", false, null], ["Pond fountain service", false, null],
  ])("maps exact name %s and fee %s", (component, isFee, category) => {
    expect(monthlyCategory({ component, isFee }, new Map())).toBe(category);
  });
  it("uses saved choices, but cannot override fixed house mappings", () => {
    const map = new Map([["Branch North", "grounds_contract" as const], ["Snow", "chemical_contract" as const]]);
    expect(monthlyCategory(source({ component: "Branch North" }), map)).toBe("grounds_contract");
    expect(monthlyCategory(source({ component: "Snow" }), map)).toBe("snow_contract");
  });
  it("keeps fees with snow terms and grounds fees in MA", () => {
    expect(monthlyPrefix(source({ line: "snow", isFee: true }), "fees_surcharges")).toBe("SN");
    expect(monthlyPrefix(source({ isFee: true }), "fees_surcharges")).toBe("MA");
    expect(monthlyPrefix(source(), "snow_contract")).toBe("SN");
  });
  it("classifies all exceptions and never generates unsigned or already-billed payments", () => {
    const rows = [source({ paymentId: "unlinked", qboCustomerId: null }), source({ paymentId: "review", needsReview: true, reviewNote: "Check PO" }),
      source({ paymentId: "unknown", component: "Pond" }), source({ paymentId: "sent", status: "sent" }), source({ paymentId: "billed" })];
    const p = classifyMonthlyRows(rows, new Map(), new Map([["billed", "MA-1047"]]));
    expect(p.groups).toEqual([]);
    expect(p.exceptions.map(e => e.reasons[0]).sort()).toEqual(["already_billed", "category_missing", "customer_unlinked", "needs_review", "unsigned"]);
    expect(p.exceptions.find(e => e.paymentId === "billed")?.invoiceNumber).toBe("MA-1047");
  });
  it("retains every blocking reason and excludes T&M snow from generation", () => {
    const p = classifyMonthlyRows([source({ qboCustomerId: null, needsReview: true, component: "Pond" }),
      source({ paymentId: "tm", line: "snow", snowPricing: "time_and_materials" })], new Map(), new Map());
    expect(p.exceptions[0].reasons).toEqual(["customer_unlinked", "needs_review", "category_missing"]);
    expect(p.groups).toHaveLength(0);
  });
  it("groups only by parent customer and prefix, with exact integer sums and multiple POs in memo", () => {
    const p = classifyMonthlyRows([source({ paymentId: "b", po: "P2" }), source({ paymentId: "a", po: "P1" }),
      source({ paymentId: "s", component: "Snow" })], new Map(), new Map());
    expect(p.groups).toHaveLength(2);
    expect(p.groups.find(g => g.prefix === "MA")).toMatchObject({ customerId: "parent", amountCents: 24690, poNumber: null, memo: "Purchase orders:\nP1\nP2" });
  });
  it("rejects overflow instead of rounding or truncating", () => {
    expect(() => classifyMonthlyRows([source({ amountCents: 2147483647 }), source({ paymentId: "other" })], new Map(), new Map())).toThrow(RangeError);
  });
  it("hides only sole already-billed exclusions claimed by this same run", () => {
    const p = classifyMonthlyRows([
      source({ paymentId: "same" }), source({ paymentId: "other-month" }), source({ paymentId: "non-run" }),
      source({ paymentId: "review", needsReview: true }),
    ], new Map(), new Map([["same", "MA-1"], ["other-month", "MA-2"], ["non-run", "PR-3"], ["review", "MA-4"]]),
    new Map(), new Set(["same", "review"]));
    expect(p.groups).toHaveLength(0);
    expect(p.exceptions.map(e => e.paymentId).sort()).toEqual(["non-run", "other-month", "review"]);
    expect(p.exceptions.find(e => e.paymentId === "review")?.reasons).toEqual(["already_billed", "needs_review"]);
  });
});

describe("monthly run database workflow", () => {
  it("previews exactly one month and keeps Revenue output unchanged", async () => {
    const before = summarizeBillingMonth(await loadContractRevenueRows(db, companyId, month, month));
    const run = await previewMonthlyRun(companyId, month);
    expect(run.groups).toHaveLength(3);
    expect(run.exceptions.filter(e => e.reasons.includes("category_missing"))).toHaveLength(2);
    expect(run.groups.flatMap(g => g.lines).some(l => l.amountCents === 999)).toBe(false);
    expect(summarizeBillingMonth(await loadContractRevenueRows(db, companyId, month, month))).toEqual(before);
  });
  it("bulk classifies parent branches once per company without branch allocation", async () => {
    await saveComponentCategories(companyId, { components: ["Branch North", "Branch South"], category: "grounds_contract" });
    const run = await previewMonthlyRun(companyId, month);
    const group = run.groups.find(g => g.customerId === parent)!;
    expect(group.lines).toHaveLength(3);
    expect(group.amountCents).toBe(16015);
    expect(group.poNumber).toBeNull(); expect(group.memo).toContain("PO-P1"); expect(group.memo).toContain("PO-P2");
    expect(run.groups.filter(g => g.customerId === parent)).toHaveLength(1);
    expect((await db.select().from(invoiceComponentCategories).where(eq(invoiceComponentCategories.companyId, other)))).toEqual([]);
  });
  it("concurrently creates three exact source-backed drafts without duplicates", async () => {
    const results = await Promise.all([createMonthlyRun(companyId, null, { month }), createMonthlyRun(companyId, null, { month })]);
    expect(results.reduce((n, r) => n + r.created, 0)).toBe(3);
    expect(results.flatMap(r => r.errors)).toEqual([]);
    const run = await previewMonthlyRun(companyId, month);
    expect(run.groups).toHaveLength(0); expect(run.invoices).toHaveLength(3);
    const revenue = summarizeBillingMonth(await loadContractRevenueRows(db, companyId, month, month));
    expect(run.invoices.reduce((n, i) => n + i.subtotalCents, 0)).toBe(revenue.totals.amountCents);
    for (const i of run.invoices) {
      expect(i).toMatchObject({ kind: "monthly", periodMonth: month, txnDate: month, sourceSummary: "Contract · December 2032", status: "draft" });
      // RC4: monthly contract lines keep the component name.
      expect(i.lines.every(l => l.reportCategory === l.description.split(" — ")[0])).toBe(true);
      expect(i.lines.every(l => l.sourceType === "term_billing_month" && l.sourceId && l.quantity === "1.00" && l.unit === "month" && l.sourceLabel === "2032")).toBe(true);
      expect(i.lines.map(l => l.displayOrder)).toEqual(i.lines.map((_, n) => n));
      expect(i.title).toBe(`December 2032 ${i.invoicePrefix === "SN" ? "snow contract" : "contract billing"}`);
    }
    const s = run.invoices.find(i => i.customerId === snow)!;
    expect(s.invoicePrefix).toBe("SN"); expect(s.lines.map(l => l.category).sort()).toEqual(["fees_surcharges", "snow_contract"]);
    expect(run.invoices.find(i => i.customerId === landscape)?.poNumber).toBe("PO-L");
    expect(run.invoices.filter(i => i.customerId === parent).map(i => i.invoicePrefix)).toEqual(["MA"]);
    expect((await createMonthlyRun(companyId, null, { month })).created).toBe(0);
    expect((await previewMonthlyRun(companyId, month)).exceptions.every(e => e.reasons[0] === "already_billed")).toBe(true);
  });
  it("keeps source identity while editing a monthly draft using the existing editor", async () => {
    const i = (await previewMonthlyRun(companyId, month)).invoices.find(i => i.customerId === landscape)!;
    const line = i.lines[0];
    const updated = await patchInvoiceLine(companyId, null, i.id, line.id, { description: "Reviewed monthly charge", rateCents: 4000 });
    expect(updated.lines[0]).toMatchObject({ sourceId: line.sourceId, sourceType: "term_billing_month", amountCents: 4000 });
    await patchInvoiceLine(companyId, null, i.id, line.id, { description: line.description, rateCents: line.rateCents });
  });
  it("includes only explicitly added fuel in monthly payable totals and never creates a default", async () => {
    const before = await previewMonthlyRun(companyId, month);
    expect(before.invoices.every(i => i.fuelSurchargeCents === 0 && i.fuelSurchargeKind === null)).toBe(true);
    const invoice = before.invoices.find(i => i.customerId === landscape)!;
    await patchDraftInvoice(companyId, null, invoice.id, { fuelSurcharge: { kind: "amount", value: "17.25" } });
    const added = await previewMonthlyRun(companyId, month);
    expect(added.invoices.find(i => i.id === invoice.id)?.preTaxTotalCents).toBe(invoice.preTaxTotalCents + 1725);
    expect(added.invoices.reduce((sum, i) => sum + i.preTaxTotalCents, 0))
      .toBe(before.invoices.reduce((sum, i) => sum + i.preTaxTotalCents, 0) + 1725);
    await patchDraftInvoice(companyId, null, invoice.id, { fuelSurcharge: null });
  });
  it("surfaces review, unsigned and unlinked sources, then admits corrected owner facts", async () => {
    review = await term(await customer("IC7 review"), { needsReview: true, reviewNote: "Verify approved amount" });
    unlinked = await customer("IC7 unlinked", false);
    const ut = await term(unlinked);
    unsigned = await term(await customer("IC7 sent"), { status: "sent" });
    await payments(review, [{ component: "Contract", amountCents: 100 }]);
    await payments(ut, [{ component: "Contract", amountCents: 200 }]);
    await payments(unsigned, [{ component: "Contract", amountCents: 300 }]);
    await term(await customer("IC7 storm"), { line: "snow", snowPricing: "time_and_materials", billingType: "time_and_materials" });
    let run = await previewMonthlyRun(companyId, month);
    expect(run.snowTmCount).toBe(1);
    expect(run.exceptions.find(e => e.termId === review)).toMatchObject({ reviewNote: "Verify approved amount", reasons: ["needs_review"] });
    expect(run.exceptions.find(e => e.termId === unsigned)?.reasons).toEqual(["unsigned"]);
    const ownerApp = (role: string, tags: string[] = []) => {
      const app = express(); app.use(express.json());
      app.use((req, _res, next) => {
        req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
        req.user = { id: actor, activeCompanyId: companyId, activeRole: role, accessRole: role, activeTags: tags } as Express.User;
        next();
      });
      registerContractCenterRoutes(app); return app;
    };
    const billingApp = ownerApp("field", ["billing"]);
    expect((await request(billingApp).patch(`/api/contract-center/terms/${review}`)
      .set("X-Company-Id", other).send({ needsReview: false })).status).toBe(409);
    expect((await request(billingApp).patch(`/api/contract-center/terms/${review}`)
      .set("X-Company-Id", companyId).send({ needsReview: false, po: "unauthorized" })).status).toBe(403);
    expect((await request(billingApp).patch(`/api/contract-center/terms/${review}`)
      .set("X-Company-Id", companyId).send({ needsReview: false })).status).toBe(200);
    // Customer link remains written by its existing owner.
    await db.update(customers).set({ qboCustomerId: randomUUID() }).where(eq(customers.id, unlinked));
    run = await previewMonthlyRun(companyId, month);
    expect(run.groups).toHaveLength(2);
    expect((await createMonthlyRun(companyId, null, { month })).created).toBe(2);
  });
  it("appends newly reviewed lines to the same editable parent draft without replacing edits", async () => {
    const before = (await previewMonthlyRun(companyId, month)).invoices.find(i => i.customerId === parent)!;
    await patchDraftInvoice(companyId, null, before.id, { title: "Owner reviewed title", memo: "Keep this note" });
    const [pt] = await db.select().from(agreements).where(eq(agreements.customerId, parent));
    const [t] = await db.select().from(agreementTerms).where(eq(agreementTerms.agreementId, pt.id));
    await payments(t.id, [{ component: "Late branch", amountCents: 100 }]);
    await saveComponentCategories(companyId, { components: ["Late branch"], category: "grounds_contract" });
    const outcome = await createMonthlyRun(companyId, null, { month });
    expect(outcome.errors).toEqual([]); expect(outcome.created).toBe(0);
    const after = (await previewMonthlyRun(companyId, month)).invoices.find(i => i.customerId === parent)!;
    expect(after.id).toBe(before.id); expect(after.lines).toHaveLength(4);
    expect(after.title).toBe("Owner reviewed title"); expect(after.memo).toContain("Keep this note");
  });
  it("releases source identity only on cancellation and can recreate safely", async () => {
    const i = (await previewMonthlyRun(companyId, month)).invoices.find(i => i.customerId === snow)!;
    await cancelDraftInvoice(companyId, null, i.id, "Sandbox test cancellation");
    expect((await previewMonthlyRun(companyId, month)).groups.find(g => g.customerId === snow)?.lines).toHaveLength(2);
    expect((await createMonthlyRun(companyId, null, { month })).created).toBe(1);
  });
  it("reminds only after the Colorado 15th and stops when next-month drafts exist", async () => {
    expect(await monthlyRunReminder(companyId, "2032-11-14")).toEqual({ month, show: false });
    expect(await monthlyRunReminder(companyId, "2032-11-15")).toEqual({ month, show: false });
    expect(await monthlyRunReminder(companyId, "2032-12-15")).toEqual({ month: "2033-01-01", show: true });
    expect(await monthlyRunReminder(other, "2032-11-15")).toEqual({ month, show: true });
  });
  it("rejects malformed month/category requests, preserves company boundary and fixed mappings", async () => {
    await expect(previewMonthlyRun(companyId, "2032-13-01")).rejects.toThrow();
    await expect(createMonthlyRun(companyId, null, { month: "2032-12-02" })).rejects.toThrow();
    await expect(saveComponentCategories(companyId, { components: ["X"], category: "plants" })).rejects.toThrow();
    await saveComponentCategories(companyId, { components: ["Snow"], category: "grounds_contract" });
    expect((await db.select().from(invoiceComponentCategories).where(and(eq(invoiceComponentCategories.companyId, companyId),
      eq(invoiceComponentCategories.component, "Snow"))))).toEqual([]);
    expect((await previewMonthlyRun(other, month)).invoices).toEqual([]);
  });
  it("provisions ten permanent bindings but leaves estimate umbrellas at six", async () => {
    await provisionUmbrellas(other); await provisionUmbrellas(other);
    const bindings = await db.select().from(qboUmbrellaItems).where(eq(qboUmbrellaItems.companyId, other));
    expect(bindings).toHaveLength(10); expect(UMBRELLA_KEYS).toHaveLength(6); expect(CONTRACT_ITEM_KEYS).toHaveLength(4);
    expect(bindings.find(b => b.key === "snow_services")?.label).toBe("Snow - Per Event");
  });
  it("retains the live source index as a final guard against competing writers", async () => {
    const [line] = await db.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.live, true))).limit(1);
    await expect(db.insert(invoiceLines).values({ companyId, invoiceId: line.invoiceId, category: line.category,
      description: "Competing source claim", quantity: "1", unit: "month", rateCents: 1, amountCents: 1,
      sourceType: "term_billing_month", sourceId: line.sourceId })).rejects.toThrow();
  });
  it("reruns the migration and proves new keys on a migration-built PostgreSQL schema", async () => {
    const migration = await readFile(new URL("../../../../.migration-backup/migrations/0101_invoice_monthly_billing.sql", import.meta.url), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA ic7_migration_proof; SET LOCAL search_path TO ic7_migration_proof;
        CREATE TABLE companies(id varchar PRIMARY KEY);
        INSERT INTO companies VALUES ('proof');
        CREATE TABLE qbo_umbrella_items(id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
          key text NOT NULL CHECK(key IN ('plants')), label text, description text, sort_order int, UNIQUE(company_id,key));`);
      await client.query(migration); await client.query(migration); await client.query(migration);
      const rows = await client.query("SELECT key FROM qbo_umbrella_items ORDER BY key");
      expect(rows.rows.map(r => r.key)).toEqual([...CONTRACT_ITEM_KEYS].sort());
      const checks = await client.query("SELECT conname FROM pg_constraint WHERE conrelid='qbo_umbrella_items'::regclass AND contype='c'");
      expect(checks.rows.map(r => r.conname)).toEqual(["qbo_umbrella_items_key_v2_check"]);
      await client.query("INSERT INTO invoice_component_categories(company_id,component,category) VALUES ('proof','Branch','grounds_contract')");
    } finally {
      await client.query("ROLLBACK"); client.release();
    }
  });
});
