import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { companies, customers, invoices, invoiceLines, settings, agreements, agreementTerms, termRates, rateCardItems,
  invoiceQboPushes, invoiceSends, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, patchInvoiceLine, patchDraftInvoice, deleteInvoiceLine, reorderInvoiceLines } from "./invoices";
import { listInvoices, readInvoice } from "./invoiceReads";
import { previewEstimateRates } from "./estimateRates";
import { renderInvoicePdf } from "./invoicePdf";
import { closeDocumentBrowser } from "./documents/browser";
import { postgresCode } from "./estimateErrors";

const companyId = `ic2-${randomUUID()}`;
let customerId: string, termId: string;
const key = `labor-${randomUUID()}`, fallbackKey = `fallback-${randomUUID()}`, textKey = `text-${randomUUID()}`;
const fresh = () => createDraftInvoice(companyId, null, { customerId, prefix: "PR", kind: "standalone", title: "IC2 proof" });
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, name: "IC2 disposable", slug: companyId });
  [customerId] = (await db.insert(customers).values({ companyId, name: "IC2 property", street: "123 Test Lane", city: "Test", state: "CO", zip: "00000" }).returning()).map(r => r.id);
  await db.insert(settings).values({ companyId, companyName: "IC2 disposable", featureFlags: '{"invoiceCenter":true}' });
  const [agreement] = await db.insert(agreements).values({ companyId, customerId }).returning();
  const [old, current] = await db.insert(agreementTerms).values([
    { companyId, agreementId: agreement.id, line: "landscape", seasonLabel: "Older", startDate: "2020-01-01", endDate: "2099-12-31", billingType: "time_and_materials", status: "active" },
    { companyId, agreementId: agreement.id, line: "landscape", seasonLabel: "Current", startDate: "2021-01-01", endDate: "2099-12-31", billingType: "time_and_materials", status: "active" },
  ]).returning();
  termId = current.id;
  await db.insert(rateCardItems).values([key, fallbackKey, textKey].map(rateKey => ({
    companyId, rateKey, label: "General labor", line: "landscape" as const, category: "Labor", unit: "hour", priceCents: rateKey === textKey ? null : 10000,
    priceText: rateKey === textKey ? "Quote on inspection" : null,
  })));
  await db.insert(termRates).values([
    { companyId, termId, rateKey: key, line: "landscape", category: "Labor", label: "Contract labor", unit: "hour", priceCents: 8500 },
    { companyId, termId: old.id, rateKey: fallbackKey, line: "landscape", category: "Labor", label: "Must not revive", unit: "hour", priceCents: 1 },
  ]);
});
afterAll(async () => {
  await closeDocumentBrowser();
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await Promise.all([pool.end(), schemaPool.end()]);
});
describe("IC2 rates, money and document integration", () => {
  it("previews governing-contract-first and card fallback without reviving older rates", async () => {
    const rates = await previewEstimateRates(companyId, customerId);
    expect(rates.items.find(r => r.rateKey === key)).toMatchObject({ rateCents: 8500, source: "contract", termId });
    expect(rates.items.find(r => r.rateKey === fallbackKey)).toMatchObject({ rateCents: 10000, source: "rate_card" });
    expect(rates.governingContexts).toContainEqual({ line: "landscape", termId, seasonLabel: "Current" });
  });
  it("snapshots contract rate, term, unit and default description; edits and resets preserve captured provenance", async () => {
    const d = await fresh();
    const added = await createInvoiceLine(companyId, null, d.id, { rateKey: key });
    const line = added.lines[0];
    expect(line).toMatchObject({ rateKey: key, termId, rateSource: "contract", resolvedRateCents: 8500, rateCents: 8500,
      unit: "hour", description: "Contract labor", category: "landscape_labor", amountCents: null });
    await db.update(termRates).set({ priceCents: 9000 }).where(eq(termRates.termId, termId));
    const changed = await patchInvoiceLine(companyId, null, d.id, line.id, { rateCents: 9500, quantity: "2.5" });
    expect(changed.lines[0]).toMatchObject({ resolvedRateCents: 8500, termId, rateCents: 9500, amountCents: 23750 });
    expect(changed.pushReadiness.warnings).toContainEqual({ code: "RATE_DIFFERS_FROM_CONTRACT", lineIds: [line.id] });
    const reset = await patchInvoiceLine(companyId, null, d.id, line.id, { rateCents: line.resolvedRateCents });
    expect(reset.preTaxTotalCents).toBe(21250); expect(reset.pushReadiness.warnings).toEqual([{ code: "NO_BILLING_EMAIL" }]);
    expect(reset.lines[0].resolvedRateCents).toBe(8500);
  });
  it("keeps text-only rates unpriced, rejects unknown keys and enforces source prefix", async () => {
    const d = await fresh();
    const added = await createInvoiceLine(companyId, null, d.id, { rateKey: textKey });
    expect(added.lines[0]).toMatchObject({ rateCents: null, resolvedRateCents: null, rateSource: "rate_card", amountCents: null });
    await expect(createInvoiceLine(companyId, null, d.id, { rateKey: randomUUID() })).rejects.toMatchObject({ status: 404, error: "RATE_NOT_FOUND" });
    const ma = await createDraftInvoice(companyId, null, { customerId, prefix: "MA", kind: "standalone", title: "Maintenance" });
    await expect(createInvoiceLine(companyId, null, ma.id, { rateKey: key })).rejects.toMatchObject({ status: 409, error: "PREFIX_CATEGORY_MISMATCH" });
    expect((await readInvoice(companyId, ma.id)).lines).toEqual([]);
  });
  it("enforces nonnegative money and the complete allowed provenance source set in PostgreSQL", async () => {
    const d = await fresh();
    const added = await createInvoiceLine(companyId, null, d.id, { category: "plants", description: "Proof", unit: "each" });
    for (const update of [{ resolvedRateCents: -1 }, { rateSource: "manual" }, { rateSource: "invalid" }]) {
      let code: string | undefined;
      try { await db.update(invoiceLines).set(update as never).where(eq(invoiceLines.id, added.lines[0].id)); }
      catch (error) { code = postgresCode(error); }
      expect(code).toBe("23514");
    }
    for (const rateSource of ["contract", "rate_card", "quoted", "estimate"] as const)
      await db.update(invoiceLines).set({ rateSource }).where(eq(invoiceLines.id, added.lines[0].id));
    for (const update of [{ laborDiscountCents: -1 }, { totalDiscountCents: -1 }, { preTaxTotalCents: -1 }]) {
      let code: string | undefined;
      try { await db.update(invoices).set(update).where(eq(invoices.id, d.id)); }
      catch (error) { code = postgresCode(error); }
      expect(code).toBe("23514");
    }
  });
  it("recomputes discounts after header, add, edit, reorder and delete; list counts are batched projections", async () => {
    const d = await fresh();
    let detail = await patchDraftInvoice(companyId, null, d.id, { laborDiscount: { kind: "percent", value: "10" }, totalDiscount: { kind: "amount", value: "5" } });
    expect(detail.pushReadiness.warnings).toContainEqual({ code: "LABOR_DISCOUNT_NO_LABOR_LINES" });
    detail = await createInvoiceLine(companyId, null, d.id, { category: "landscape_labor", description: "Labor", unit: "hour", quantity: "1", rateCents: 10000 });
    expect(detail).toMatchObject({ subtotalCents: 10000, laborDiscountCents: 1000, totalDiscountCents: 500, preTaxTotalCents: 8500 });
    const laborId = detail.lines[0].id;
    detail = await createInvoiceLine(companyId, null, d.id, { category: "plants", description: "Material", unit: "each" });
    const materialId = detail.lines[1].id;
    expect((await listInvoices(companyId, {})).find(r => r.id === d.id)).toMatchObject({ lineCount: 2, unpricedCount: 1, preTaxTotalCents: 8500 });
    detail = await patchInvoiceLine(companyId, null, d.id, materialId, { quantity: "2", rateCents: 1000 });
    expect(detail).toMatchObject({ subtotalCents: 12000, preTaxTotalCents: 10500 });
    expect((await reorderInvoiceLines(companyId, null, d.id, [materialId, laborId])).preTaxTotalCents).toBe(10500);
    expect((await patchDraftInvoice(companyId, null, d.id, { memo: "Header save" })).preTaxTotalCents).toBe(10500);
    detail = await deleteInvoiceLine(companyId, null, d.id, laborId);
    expect(detail).toMatchObject({ subtotalCents: 2000, laborDiscountCents: 0, totalDiscountCents: 500, preTaxTotalCents: 1500 });
    detail = await patchDraftInvoice(companyId, null, d.id, { laborDiscount: null, totalDiscount: null });
    expect(detail).toMatchObject({ laborDiscountKind: null, totalDiscountKind: null, preTaxTotalCents: 2000 });
    expect(detail.pushReadiness.warnings).toEqual([{ code: "NO_BILLING_EMAIL" }]);
  });
  it("renders discounted PDF with escaped named rows, pre-tax figures and work-location fallback without writes", async () => {
    const d = await fresh();
    await createInvoiceLine(companyId, null, d.id, { category: "landscape_labor", description: "Labor", unit: "hour", quantity: "2", rateCents: 10000 });
    const detail = await patchDraftInvoice(companyId, null, d.id, {
      laborDiscount: { kind: "percent", value: "10", label: "Winter <script>" },
      totalDiscount: { kind: "amount", value: "5" }, workLocationLabel: "West gate", workLocationDescription: "Use gravel entrance",
    });
    const result = await renderInvoicePdf(companyId, d.id);
    const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: result.buffer }).toString();
    for (const phrase of ["Winter <script> (10%)", "Discount", "175.00", "West gate", "Use gravel entrance"]) expect(text).toContain(phrase);
    expect(await readInvoice(companyId, d.id)).toEqual(detail);
    expect(await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.companyId, companyId))).toEqual([]);
    expect(await db.select().from(invoiceSends).where(eq(invoiceSends.companyId, companyId))).toEqual([]);
  }, 45000);
});
