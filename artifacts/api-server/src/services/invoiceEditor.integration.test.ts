import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { companies, customers, invoices, invoiceLines, settings, agreements, agreementTerms, termRates, rateCardItems,
  invoiceQboPushes, invoiceSends, hardscapeCatalogItems, estimateQuickItems, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, patchInvoiceLine, patchDraftInvoice, deleteInvoiceLine, reorderInvoiceLines,
  replaceInvoiceLine, duplicateInvoiceLine } from "./invoices";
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
    for (const update of [{ resolvedRateCents: -1 }, { rateSource: "invalid" }]) {
      let code: string | undefined;
      try { await db.update(invoiceLines).set(update as never).where(eq(invoiceLines.id, added.lines[0].id)); }
      catch (error) { code = postgresCode(error); }
      expect(code).toBe("23514");
    }
    // IC12 (migration 0110) adds the estimate price sources manual, catalog and quick_list.
    for (const rateSource of ["contract", "rate_card", "quoted", "estimate", "manual", "catalog", "quick_list"] as const)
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

describe("IC12 estimate line shapes on invoices", () => {
  const hard = async (name: string, retailPriceCents: number) => (await db.insert(hardscapeCatalogItems).values({
    companyId, category: "Stone", name, sku: `HS-${randomUUID()}`, unit: "SF", retailPriceCents, umbrellaKey: "landscape_materials" }).returning())[0];
  const ma = () => createDraftInvoice(companyId, null, { customerId, prefix: "MA", kind: "standalone", title: "IC12 maintenance" });
  it("labor by rateKey takes the governing contract rate, else the rate card, with provenance", async () => {
    const d = await fresh();
    const contract = (await createInvoiceLine(companyId, null, d.id, { lineType: "labor", rateKey: key, quantity: "1" })).lines[0];
    expect(contract).toMatchObject({ lineType: "labor", rateKey: key, rateSource: "contract", termId, category: "landscape_labor", quantity: "1.00" });
    expect(contract.rateCents).toBe(contract.resolvedRateCents);
    const card = (await createInvoiceLine(companyId, null, d.id, { lineType: "labor", rateKey: fallbackKey, quantity: "2" })).lines[1];
    expect(card).toMatchObject({ rateSource: "rate_card", termId: null, rateCents: 10000, amountCents: 20000 });
  });
  it("catalog and custom creates resolve category and detail; saved customs reference the new catalog row", async () => {
    const d = await fresh(), item = await hard(`Paver ${randomUUID()}`, 1200);
    const hs = (await createInvoiceLine(companyId, null, d.id, { lineType: "hardscape", hardscapeCatalogItemId: item.id, quantity: "10" })).lines[0];
    expect(hs).toMatchObject({ lineType: "hardscape", hardscapeCatalogItemId: item.id, category: "landscape_materials", rateSource: "catalog",
      unit: "SF", rateCents: 1200, amountCents: 12000, sourceType: "manual" });
    expect(hs.detail).toContain("Stone");
    const name = `Rip rap ${randomUUID()}`;
    const custom = (await createInvoiceLine(companyId, null, d.id, { lineType: "custom", quantity: "3", name, detail: "6in", unit: "CU. YD",
      unitPriceCents: 6000, umbrellaKey: "landscape_materials", saveToCatalog: { catalog: "hardscape" } })).lines[1];
    const [saved] = await db.select().from(hardscapeCatalogItems).where(eq(hardscapeCatalogItems.name, name));
    expect(custom).toMatchObject({ lineType: "hardscape", hardscapeCatalogItemId: saved.id, description: name, amountCents: 18000, category: "landscape_materials" });
    const fee = (await db.insert(estimateQuickItems).values({ companyId, kind: "fee", label: `Disposal ${randomUUID()}`, defaultUnit: "EA",
      defaultRateCents: 4500, umbrellaKey: "fees_surcharges" }).returning())[0];
    const f = (await createInvoiceLine(companyId, null, d.id, { lineType: "fee", quickItemId: fee.id, quantity: "1" })).lines[2];
    expect(f).toMatchObject({ lineType: "fee", category: "fees_surcharges", rateSource: "quick_list", rateCents: 4500 });
    // MA/SN accept fees only; a forced plant, labor or out-of-category custom gets the category error and writes nothing.
    const m = await ma();
    expect((await createInvoiceLine(companyId, null, m.id, { lineType: "fee", quickItemId: fee.id, quantity: "1" })).lines).toHaveLength(1);
    for (const body of [{ lineType: "plant", plantCatalogItemId: randomUUID(), quantity: "1" }, { lineType: "labor", rateKey: key, quantity: "1" },
      { lineType: "hardscape", hardscapeCatalogItemId: item.id, quantity: "1" },
      { lineType: "custom", quantity: "1", name: "x", unit: "EA", unitPriceCents: 1, umbrellaKey: "landscape_materials" }])
      await expect(createInvoiceLine(companyId, null, m.id, body)).rejects.toMatchObject({ status: 409, error: "PREFIX_CATEGORY_MISMATCH" });
    expect((await readInvoice(companyId, m.id)).lines).toHaveLength(1);
  });
  it("MA/SN Custom lines post to their own contract categories and are never saved to a catalog", async () => {
    const m = await ma();
    const body = { lineType: "custom", quantity: "2", name: "Extra weed spray", detail: "Beds", unit: "EA", unitPriceCents: 4000, umbrellaKey: "chemical_contract" };
    const line = (await createInvoiceLine(companyId, null, m.id, body)).lines[0];
    expect(line).toMatchObject({ lineType: "custom", category: "chemical_contract", description: "Extra weed spray", detail: "Beds",
      rateCents: 4000, amountCents: 8000, rateSource: "manual", quickItemId: null, hardscapeCatalogItemId: null });
    await expect(createInvoiceLine(companyId, null, m.id, { ...body, saveToCatalog: { catalog: "fee" } })).rejects.toBeInstanceOf(Error);
    const sn = await createDraftInvoice(companyId, null, { customerId, prefix: "SN", kind: "standalone", title: "IC12 snow" });
    expect((await createInvoiceLine(companyId, null, sn.id, { ...body, umbrellaKey: "snow_services" })).lines[0].category).toBe("snow_services");
    // Each prefix keeps its own categories: an SN category on MA and an MA category on PR are refused.
    await expect(createInvoiceLine(companyId, null, m.id, { ...body, umbrellaKey: "snow_contract" })).rejects.toMatchObject({ status: 409, error: "PREFIX_CATEGORY_MISMATCH" });
    await expect(createInvoiceLine(companyId, null, (await fresh()).id, body)).rejects.toMatchObject({ status: 409, error: "PREFIX_CATEGORY_MISMATCH" });
    expect((await readInvoice(companyId, m.id)).lines).toHaveLength(1);
  });
  it("reset refreshes only the price and keeps edited detail; swap keeps a manual price; duplicate copies after the original", async () => {
    const d = await fresh(), a1 = await hard(`A ${randomUUID()}`, 1200), a2 = await hard(`B ${randomUUID()}`, 2000);
    const id = (await createInvoiceLine(companyId, null, d.id, { lineType: "hardscape", hardscapeCatalogItemId: a1.id, quantity: "10" })).lines[0].id;
    await createInvoiceLine(companyId, null, d.id, { lineType: "fee", quickItemId: (await db.insert(estimateQuickItems).values({ companyId, kind: "fee",
      label: `Tail ${randomUUID()}`, defaultUnit: "EA", defaultRateCents: 100, umbrellaKey: "fees_surcharges" }).returning())[0].id, quantity: "1" });
    await expect(patchInvoiceLine(companyId, null, d.id, id, { description: "Renamed" })).rejects.toMatchObject({ status: 400, error: "FIELD_NOT_EDITABLE" });
    const edited = await patchInvoiceLine(companyId, null, d.id, id, { detail: "Edited by office", rateCents: 1500 });
    expect(edited.lines[0]).toMatchObject({ rateSource: "manual", amountCents: 15000 });
    await db.update(hardscapeCatalogItems).set({ retailPriceCents: 1300 }).where(eq(hardscapeCatalogItems.id, a1.id));
    const reset = await replaceInvoiceLine(companyId, null, d.id, id, { lineType: "hardscape", hardscapeCatalogItemId: a1.id, keepPrice: false, priceOnly: true });
    expect(reset.lines[0]).toMatchObject({ rateCents: 1300, amountCents: 13000, rateSource: "catalog", detail: "Edited by office" });
    await patchInvoiceLine(companyId, null, d.id, id, { rateCents: 1600 });
    const swapped = await replaceInvoiceLine(companyId, null, d.id, id, { lineType: "hardscape", hardscapeCatalogItemId: a2.id, keepPrice: true });
    expect(swapped.lines[0]).toMatchObject({ hardscapeCatalogItemId: a2.id, description: a2.name, rateCents: 1600, rateSource: "manual", amountCents: 16000 });
    await expect(replaceInvoiceLine(companyId, null, d.id, id, { lineType: "hardscape", hardscapeCatalogItemId: a1.id, keepPrice: false, priceOnly: true }))
      .rejects.toMatchObject({ status: 409, error: "INVOICE_LINE_CHANGED" });
    const dup = await duplicateInvoiceLine(companyId, null, d.id, id);
    expect(dup.lines.map(l => l.displayOrder)).toEqual([0, 1, 2]);
    expect(dup.lines[1]).toMatchObject({ hardscapeCatalogItemId: a2.id, rateCents: 1600, sourceType: "manual", sourceId: null });
    expect(dup.lines[1].id).not.toBe(id);
    expect(dup.lines[2].lineType).toBe("fee");
    expect(dup.subtotalCents).toBe(16000 * 2 + 100);
  });
});
