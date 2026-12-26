import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { companies, customers, users, settings, tickets, ticketTypes, ticketTypeStatuses, ticketWorkLines,
  estimates, estimateVersions, estimateSections, estimateLines, estimateQuickItems, estimateServiceCategories,
  hardscapeCatalogItems, irrigationCatalogItems, plantCatalogItems, rateCardItems, invoices, invoiceLines,
  agreements, agreementTerms, termBillingMonths, pool as schemaPool } from "@workspace/db";
import type { InvoiceCategory, CreateInvoiceCatalogLineInput } from "@workspace/db/invoice-contracts";
import { POSTING_KEYS, POSTING_KEY_META } from "@workspace/db/revenue-grid";
import { db, pool } from "../db";
import { lockVisitCompany } from "../lib/visitLocks";
import { createLine, duplicateEstimateLine, replaceEstimateLine } from "./estimates";
import { transitionEstimate } from "./estimateLifecycle";
import { createDraftFromJob } from "./invoiceFeeders";
import { createMonthlyRun } from "./invoiceMonthly";
import { createDraftInvoice, createInvoiceLine, duplicateInvoiceLine, patchDraftInvoice, replaceInvoiceLine,
  reviseInvoice, setInvoiceStatus } from "./invoices";
import { readInvoice } from "./invoiceReads";
import { buildInvoiceQboBody, dollarsCents } from "./invoiceQboBody";
import { projectLedger } from "./projectBilling";
import { revenueByTradeReport } from "./revenueByTradeReport";

const companyId = `rc4-${randomUUID()}`, actor = randomUUID(), rateKey = `rc4-${randomUUID()}`;
let customerId: string, typeId: string, ready: string;
const ids = {} as Record<"plant" | "hardscape" | "irrigation" | "category" | "service" | "equipment" | "fee", string>;

beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, slug: companyId, name: "RC4 disposable" });
  await db.insert(users).values({ id: actor, name: "RC4 Fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "RC4 disposable", featureFlags: '{"invoiceCenter":true}' });
  customerId = (await db.insert(customers).values({ companyId, name: "RC4 property", street: "1 Test", city: "Test", state: "CO", zip: "00000" }).returning())[0].id;
  typeId = (await db.insert(ticketTypes).values({ companyId, name: "Task", typeKey: "task", category: "quick_task" }).returning())[0].id;
  ready = (await db.insert(ticketTypeStatuses).values({ ticketTypeId: typeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 }).returning())[0].id;
  await db.insert(rateCardItems).values({ companyId, rateKey, label: "Crew lead", line: "landscape", category: "Labor", unit: "hour", priceCents: 5000 });
  ids.plant = (await db.insert(plantCatalogItems).values({ companyId, productCode: randomUUID(), varietyKey: "rc4", rawDescription: "Shrub", commonName: "Shrub", category: "shrub", sizeLabel: "5 gal", salePrice: "10.00" }).returning())[0].id;
  ids.hardscape = (await db.insert(hardscapeCatalogItems).values({ companyId, category: "Boulders", name: "Rock", unit: "EA", retailPriceCents: 100 }).returning())[0].id;
  ids.irrigation = (await db.insert(irrigationCatalogItems).values({ companyId, category: "Valves", name: "Valve", externalSku: randomUUID(), unit: "EA", retailPriceCents: 200 }).returning())[0].id;
  ids.category = (await db.insert(estimateServiceCategories).values({ companyId, name: "Turf care", defaultUnit: "FLAT", defaultUmbrellaKey: "landscape_labor" }).returning())[0].id;
  const quick = async (kind: "service" | "equipment" | "fee", label: string) => (await db.insert(estimateQuickItems).values({
    companyId, kind, label, defaultUnit: "EA", defaultRateCents: 300, umbrellaKey: kind === "fee" ? "fees_surcharges" : "landscape_labor",
    serviceCategoryId: kind === "service" ? ids.category : null }).returning())[0].id;
  ids.service = await quick("service", "Aerate");
  ids.equipment = await quick("equipment", "Skid steer");
  ids.fee = await quick("fee", "Dump fee");
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

const catalogInputs = () => [
  [{ lineType: "plant", plantCatalogItemId: ids.plant }, "Plants"],
  [{ lineType: "hardscape", hardscapeCatalogItemId: ids.hardscape }, "Boulders"],
  [{ lineType: "irrigation", irrigationCatalogItemId: ids.irrigation }, "Valves"],
  [{ lineType: "labor", rateKey }, "Crew lead"],
  [{ lineType: "service", quickItemId: ids.service }, "Turf care"],
  [{ lineType: "equipment", quickItemId: ids.equipment }, "Equipment"],
  [{ lineType: "fee", quickItemId: ids.fee }, "Dump fee"],
  [{ lineType: "custom", name: "Chip", unit: "EA", unitPriceCents: 100, umbrellaKey: "irrigation_materials", reportCategory: "Parts" }, "Parts"],
  [{ lineType: "custom", name: "No chip", unit: "EA", unitPriceCents: 100, umbrellaKey: "landscape_materials" }, "Landscape Materials"],
  [{ lineType: "fee", name: "Free fee", unit: "EA", unitPriceCents: 100, umbrellaKey: "fees_surcharges" }, "Fees & Surcharges"],
] as const;

async function draftEstimate() {
  const [estimate] = await db.insert(estimates).values({ companyId, customerId, estimateNumber: `EST-${randomUUID()}`, title: "RC4" }).returning();
  const [version] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 1 }).returning();
  const [section] = await db.insert(estimateSections).values({ companyId, versionId: version.id, name: "Front", sortOrder: 0 }).returning();
  await db.update(estimates).set({ currentVersionId: version.id }).where(eq(estimates.id, estimate.id));
  return { estimate, version, section };
}
const linesOf = (versionId: string) => db.select().from(estimateLines)
  .where(and(eq(estimateLines.companyId, companyId), eq(estimateLines.versionId, versionId))).orderBy(asc(estimateLines.sortOrder));

async function issue(id: string, txnDate: string, extra: Partial<typeof invoices.$inferInsert> = {}) {
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, id, "issued");
    await tx.update(invoices).set({ txnDate, qboInvoiceId: `qbo-${id}`, qboState: "reconciled", ...extra }).where(eq(invoices.id, id));
  });
}
const fresh = (title = "RC4") => createDraftInvoice(companyId, actor, { customerId, prefix: "PR", kind: "standalone", title });
const manual = (id: string, category: InvoiceCategory, rateCents: number) =>
  createInvoiceLine(companyId, actor, id, { category, description: category, unit: "EA", quantity: "1", rateCents });

describe("RC4 report categories", { timeout: 60_000 }, () => {
  it("freezes the source category on every estimate path; swap takes the new value and price reset keeps it", async () => {
    const { estimate, version, section } = await draftEstimate();
    for (const [input] of catalogInputs())
      await createLine(companyId, estimate.id, version.id, { ...input, sectionId: section.id, quantity: "1" });
    const lines = await linesOf(version.id);
    expect(lines.map(l => l.reportCategory)).toEqual(catalogInputs().map(([, expected]) => expected));

    const hard = lines[1];
    await db.update(hardscapeCatalogItems).set({ category: "Renamed", retailPriceCents: 150 }).where(eq(hardscapeCatalogItems.id, ids.hardscape));
    await replaceEstimateLine(companyId, estimate.id, version.id, hard.id,
      { lineType: "hardscape", hardscapeCatalogItemId: ids.hardscape, keepPrice: false, priceOnly: true });
    expect((await linesOf(version.id)).find(l => l.id === hard.id)).toMatchObject({ reportCategory: "Boulders", unitPriceCents: 150 });
    await replaceEstimateLine(companyId, estimate.id, version.id, hard.id, { lineType: "irrigation", irrigationCatalogItemId: ids.irrigation });
    expect((await linesOf(version.id)).find(l => l.id === hard.id)!.reportCategory).toBe("Valves");
    await db.update(hardscapeCatalogItems).set({ category: "Boulders", retailPriceCents: 100 }).where(eq(hardscapeCatalogItems.id, ids.hardscape));

    await duplicateEstimateLine(companyId, estimate.id, version.id, lines[0].id);
    expect((await linesOf(version.id)).filter(l => l.reportCategory === "Plants")).toHaveLength(2);
    const before = (await linesOf(version.id)).map(l => l.reportCategory).sort();
    await transitionEstimate(companyId, actor, estimate.id, version.id, "send", { method: "other" });
    const revised = await transitionEstimate(companyId, actor, estimate.id, version.id, "revise", {});
    expect((await linesOf(revised.version.id)).map(l => l.reportCategory).sort()).toEqual(before);
  });

  it("freezes it on invoice lines: catalog, manual, rate, duplicate, swap, reset and revision", async () => {
    const d = await fresh();
    for (const [input] of catalogInputs())
      await createInvoiceLine(companyId, actor, d.id, { ...input, quantity: "1" } as unknown as CreateInvoiceCatalogLineInput["line"]);
    await createInvoiceLine(companyId, actor, d.id, { rateKey, quantity: "1" });
    await manual(d.id, "plants", 100);
    let detail = await readInvoice(companyId, d.id);
    expect(detail.lines.map(l => l.reportCategory)).toEqual([...catalogInputs().map(([, expected]) => expected), "Crew lead", "Plants"]);

    const hard = detail.lines[1];
    await db.update(hardscapeCatalogItems).set({ category: "Renamed" }).where(eq(hardscapeCatalogItems.id, ids.hardscape));
    detail = await replaceInvoiceLine(companyId, actor, d.id, hard.id,
      { lineType: "hardscape", hardscapeCatalogItemId: ids.hardscape, keepPrice: false, priceOnly: true });
    expect(detail.lines.find(l => l.id === hard.id)!.reportCategory).toBe("Boulders");
    detail = await replaceInvoiceLine(companyId, actor, d.id, hard.id, { lineType: "irrigation", irrigationCatalogItemId: ids.irrigation });
    expect(detail.lines.find(l => l.id === hard.id)!.reportCategory).toBe("Valves");
    await db.update(hardscapeCatalogItems).set({ category: "Boulders" }).where(eq(hardscapeCatalogItems.id, ids.hardscape));

    detail = await duplicateInvoiceLine(companyId, actor, d.id, detail.lines[0].id);
    expect(detail.lines.slice(0, 2).map(l => l.reportCategory)).toEqual(["Plants", "Plants"]);
    const before = detail.lines.map(l => l.reportCategory);
    await issue(d.id, "2040-01-05");
    const revision = await reviseInvoice(companyId, actor, d.id);
    expect(revision.lines.map(l => l.reportCategory)).toEqual(before);
  });

  it("saves it on monthly contract lines: new draft, open draft, and the added-charges invoice", async () => {
    const month = "2039-03-01";
    const contractCustomer = (await db.insert(customers).values({ companyId, name: "RC4 contract", street: "1 Test", city: "Test", state: "CO",
      zip: "00000", qboCustomerId: randomUUID() }).returning())[0].id;
    const agreement = (await db.insert(agreements).values({ companyId, customerId: contractCustomer }).returning())[0];
    const term = (await db.insert(agreementTerms).values({ companyId, agreementId: agreement.id, line: "landscape", form: "ours",
      seasonLabel: "2039", startDate: "2039-01-01", endDate: "2039-12-31", billingType: "equal_monthly", status: "signed" }).returning())[0];
    const pay = (component: string, isFee = false) => db.insert(termBillingMonths)
      .values({ companyId, termId: term.id, month, amountCents: 1000, component, isFee });
    const run = () => createMonthlyRun(companyId, actor, { month });
    const saved = () => db.select({ invoiceId: invoices.id, title: invoices.title, category: invoiceLines.reportCategory })
      .from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .where(and(eq(invoices.companyId, companyId), eq(invoices.customerId, contractCustomer)))
      .orderBy(asc(invoices.invoiceSeq), asc(invoiceLines.displayOrder));

    await pay("Contract");
    expect(await run()).toMatchObject({ created: 1, errors: [] });
    const [first] = await saved();
    expect(first.category).toBe("Contract");

    await pay("Late fee", true);
    expect(await run()).toMatchObject({ created: 0, errors: [] });
    expect((await saved()).map(l => [l.invoiceId, l.category])).toEqual([[first.invoiceId, "Contract"], [first.invoiceId, "Late fee"]]);

    await issue(first.invoiceId, month);
    await pay("Second late fee", true);
    expect(await run()).toMatchObject({ created: 1, errors: [] });
    const added = (await saved()).filter(l => l.invoiceId !== first.invoiceId);
    expect(added).toMatchObject([{ category: "Second late fee", title: "March 2039 contract billing (added charges)" }]);
  });

  it("still saves estimate and invoice lines from code that does not set it", async () => {
    const { version, section } = await draftEstimate();
    const [estimateLine] = await db.insert(estimateLines).values({ companyId, versionId: version.id, sectionId: section.id, lineType: "custom",
      priceSource: "manual", name: "Unset", unit: "EA", quantity: "1", unitPriceCents: 1, extendedCents: 1, umbrellaKey: "plants", sortOrder: 0 }).returning();
    expect(estimateLine.reportCategory).toBeNull();
    const d = await fresh("Unset");
    const [invoiceLine] = await db.insert(invoiceLines).values({ companyId, invoiceId: d.id, displayOrder: 0, category: "plants",
      description: "Unset", quantity: "1", unit: "EA", rateCents: 1, amountCents: 1, sourceType: "manual" }).returning();
    expect(invoiceLine.reportCategory).toBeNull();
  });

  it("covers recorded work, quoted jobs and accepted-estimate feeds, and the ledger falls back to key labels", async () => {
    const job = async (extra: Partial<typeof tickets.$inferInsert> = {}) => (await db.insert(tickets).values({ companyId, customerId,
      ticketTypeId: typeId, currentStatusId: ready, title: "Work", workType: "extra_work", billingBehavior: "invoice_required",
      createdById: actor, ...extra }).returning())[0];
    const worked = await job({ workLaborHours: "2", workLaborRateKey: rateKey });
    await db.insert(ticketWorkLines).values([
      ["hardscape", ids.hardscape], ["irrigation", ids.irrigation], ["plant", ids.plant], ["service", ids.service],
      ["equipment", ids.equipment], ["fee", ids.fee], ["custom", null],
    ].map(([lineType, catalogRef], sortOrder) => ({ companyId, ticketId: worked.id, lineType: lineType as "custom", catalogRef,
      name: "Item", quantity: "1", unit: "EA", unitPriceCents: 100, category: "landscape_materials" as const,
      priceSource: (lineType === "custom" ? "custom" : "catalog") as "custom", sortOrder })));
    expect((await createDraftFromJob(companyId, worked.id, actor)).lines.map(l => l.reportCategory))
      .toEqual(["Crew lead", "Boulders", "Valves", "Plants", "Turf care", "Equipment", "Dump fee", "Landscape Materials"]);

    const quoted = await createDraftFromJob(companyId, (await job({ quotedPriceCents: 500 })).id, actor);
    expect(quoted.lines[0].reportCategory).toBe(POSTING_KEY_META[quoted.lines[0].category].label);

    const project = await job();
    const [estimate] = await db.insert(estimates).values({ companyId, customerId, ticketId: project.id, estimateNumber: `EST-${randomUUID()}`, title: "Accepted" }).returning();
    const [version] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 1, status: "accepted",
      acceptedAt: new Date(), frozenSubtotalCents: 2000, frozenTotalCents: 2000 }).returning();
    const [section] = await db.insert(estimateSections).values({ companyId, versionId: version.id, name: "Front" }).returning();
    await db.insert(estimateLines).values([["Boulders", 0], [null, 1]].map(([reportCategory, sortOrder]) => ({ companyId, versionId: version.id,
      sectionId: section.id, lineType: "custom" as const, priceSource: "manual" as const, name: "L", unit: "EA", quantity: "1",
      unitPriceCents: 1000, extendedCents: 1000, umbrellaKey: "landscape_materials" as const,
      reportCategory: reportCategory as string | null, sortOrder: sortOrder as number })));
    const fed = await createDraftFromJob(companyId, project.id, actor);
    // Copies keep the stored value, including a legacy NULL.
    expect(fed.lines.map(l => l.reportCategory)).toEqual(["Boulders", null]);
    const ledger = await projectLedger(db, companyId, estimate.id);
    expect(ledger.lines.map(l => [l.category, l.reportCategory]))
      .toEqual([["landscape_materials", "Boulders"], ["landscape_materials", "Landscape Materials"]]);
  });
});

describe("RC4 Revenue by trade", { timeout: 60_000 }, () => {
  /** QuickBooks body amounts per trade:type, using the posting key as the item id. */
  async function qboAmounts(invoiceIds: string[]) {
    const items = Object.fromEntries(POSTING_KEYS.map(k => [k, k]));
    const cells: Record<string, number> = {};
    let discount = 0;
    for (const id of invoiceIds) for (const line of buildInvoiceQboBody(await readInvoice(companyId, id), "c", items, "2041-03-01").Line as any[]) {
      if (line.DetailType === "DiscountLineDetail") { discount += dollarsCents(line.Amount); continue; }
      const { trade, type } = POSTING_KEY_META[line.SalesItemLineDetail.ItemRef.value as InvoiceCategory];
      const cents = Math.round(line.Amount * 100);
      cells[`${trade}:${type}`] = (cells[`${trade}:${type}`] ?? 0) + cents;
    }
    return { cells, discount };
  }
  const reportAmounts = async (month: string) => {
    const report = await revenueByTradeReport(companyId, month);
    for (const cell of report.cells) expect(cell.lines.reduce((n, l) => n + l.amountCents, 0)).toBe(cell.amountCents);
    return { report, cells: Object.fromEntries(report.cells.map(c => [`${c.trade}:${c.type}`, c.amountCents])), discount: report.discountCents };
  };

  it("matches the QuickBooks body with labor discount, total discount and fuel surcharge", async () => {
    const issued: string[] = [];
    for (const [n, discounts] of [
      { laborDiscount: { kind: "percent" as const, value: "10" } },
      { totalDiscount: { kind: "amount" as const, value: "7.77" } },
      { fuelSurcharge: { kind: "percent" as const, value: "3" } },
      { laborDiscount: { kind: "amount" as const, value: "33.33" }, totalDiscount: { kind: "percent" as const, value: "5" },
        fuelSurcharge: { kind: "amount" as const, value: "12" } },
    ].entries()) {
      const d = await fresh(`Parity ${n}`);
      await manual(d.id, "landscape_labor", 10001);
      await manual(d.id, "irrigation_labor", 3333);
      await manual(d.id, "landscape_labor", 77);
      await manual(d.id, "plants", 5000);
      await manual(d.id, "landscape_materials", 111);
      await patchDraftInvoice(companyId, actor, d.id, discounts);
      await issue(d.id, "2041-03-31");
      issued.push(d.id);
    }
    const draft = await fresh("Still draft"); await manual(draft.id, "plants", 999);
    await db.update(invoices).set({ txnDate: "2041-03-10" }).where(eq(invoices.id, draft.id));
    const voided = await fresh("Voided"); await manual(voided.id, "plants", 999);
    await issue(voided.id, "2041-03-10", { status: "void" });
    const nextMonth = await fresh("April"); await manual(nextMonth.id, "plants", 999);
    await issue(nextMonth.id, "2041-04-01");

    const expected = await qboAmounts(issued);
    const { report, cells, discount } = await reportAmounts("2041-03");
    expect(cells).toEqual(expected.cells);
    expect(discount).toBe(expected.discount);
    expect(cells["fees:fee"]).toBeGreaterThan(1200);
    expect(report).toMatchObject({ invoiceCount: 4, notInQuickBooksCount: 0, differsInQuickBooksCount: 0 });

    await db.update(invoices).set({ qboState: "error" }).where(eq(invoices.id, issued[0]));
    await db.update(invoices).set({ qboState: "drift" }).where(eq(invoices.id, issued[1]));
    expect((await revenueByTradeReport(companyId, "2041-03")).notInQuickBooksCount).toBe(1);
    expect((await revenueByTradeReport(companyId, "2041-03")).differsInQuickBooksCount).toBe(1);
  });

  it("counts a revised invoice once, at its current revision, and labels legacy lines", async () => {
    const d = await createDraftInvoice(companyId, actor, { customerId, prefix: "SN", kind: "standalone", title: "Revised" });
    await manual(d.id, "snow_services", 1000);
    await issue(d.id, "2041-07-02");
    await db.update(invoiceLines).set({ reportCategory: null }).where(eq(invoiceLines.invoiceId, d.id));
    const revision = await reviseInvoice(companyId, actor, d.id);
    await manual(revision.id, "snow_services", 500);
    let { report, cells } = await reportAmounts("2041-07");
    expect(report.invoiceCount).toBe(1);
    expect(cells).toEqual({ "snow:labor": 1000 });
    expect(report.cells[0].lines[0].reportCategory).toBe("Snow - Per Event");

    await db.transaction(async tx => { await lockVisitCompany(tx, companyId); await setInvoiceStatus(tx, companyId, d.id, "superseded"); });
    await issue(revision.id, "2041-07-02");
    ({ report, cells } = await reportAmounts("2041-07"));
    expect(report.invoiceCount).toBe(1);
    expect(cells).toEqual({ "snow:labor": 1500 });
  });
});
