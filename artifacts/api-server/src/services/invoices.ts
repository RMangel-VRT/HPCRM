import { and, asc, eq, sql, inArray, isNull } from "drizzle-orm";
import { invoices, invoiceLines, invoicePhotos, invoiceNumberSequences, invoiceEvents, invoiceSends, customers, users, type Invoice } from "@workspace/db";
import { createInvoiceSchema, patchInvoiceSchema, createInvoiceLineSchema, patchInvoiceLineSchema,
  reorderInvoiceLinesSchema, cancelInvoiceSchema, categoryAllowedOnPrefix, type CreateInvoiceInput, type PatchInvoiceInput,
  type CreateInvoiceLineInput, type PatchInvoiceLineInput, isInvoiceCatalogLineBody, parseCreateInvoiceCatalogLine,
  replaceInvoiceLineSchema, type InvoiceStatus, type InvoiceCategory, type MonthlyRunGroup } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { normalizeQuantity } from "./estimateMath";
import { reportCategoryLabel } from "@workspace/db/revenue-grid";
import { invoiceLineAmount, computeInvoiceTotals } from "./invoiceMath";
import { invoiceSurchargeSetting } from "./invoiceSurcharge";
import { discountColumns, versionDiscounts } from "@workspace/db/estimate-math";
import { loadEstimateRateContext, resolveEstimateRate, isLaborRelevant } from "./estimateRates";
import { invoicePayload } from "./invoiceReads";
import { assertInvoiceNotClaimed, assertNoOpenRevision, assertInvoiceNotClaimedForRevision, invoiceOperationLock } from "./invoicePushGuard";
import { lockVisitCompany } from "../lib/visitLocks";
import { invoiceJobIds } from "./invoiceJobSources";
import { estimateCatalogReference, matchesEstimateCatalogReference, type CreateEstimateLineInput, type ReplaceEstimateLineInput } from "@workspace/db/estimate-contracts";
import { snapshotEstimateLine } from "./estimateSnapshots";
import { saveCustomCatalogItem, conflictingQuickItem } from "./estimateCatalogSaves";
import { EstimateError, postgresCode } from "./estimateErrors";
export { pushReadiness } from "./invoiceMath";

const invoiceWhere = (companyId: string, id: string) => and(eq(invoices.companyId, companyId), eq(invoices.id, id));
const linesWhere = (companyId: string, id: string) => and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, id));
async function customerLock(tx: AppTransaction, companyId: string, id: string) {
  return requireInvoice((await tx.select().from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, id))).for("share"))[0]);
}
async function event(tx: AppTransaction, invoice: Invoice, actorId: string | null, kind: string, detail?: unknown) {
  await tx.insert(invoiceEvents).values({ companyId: invoice.companyId, invoiceId: invoice.id,
    revision: invoice.revision, actorId, kind, detail });
}
export async function createDraftInvoice(companyId: string, userId: string | null, raw: CreateInvoiceInput) {
  const input = createInvoiceSchema.parse(raw);
  return db.transaction(async tx => {
    const customer = await customerLock(tx, companyId, input.customerId);
    // next_value is the most recently allocated value, despite its historical
    // spec name: INSERT returns 1001; subsequent allocations increment once.
    const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: input.prefix, nextValue: 1001 })
      .onConflictDoUpdate({ target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
        set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` } }).returning();
    const [invoice] = await tx.insert(invoices).values({
      companyId, customerId: customer.id, invoicePrefix: input.prefix, invoiceSeq: counter.nextValue,
      kind: input.kind, title: input.title, memo: input.memo, poNumber: input.poNumber, txnDate: input.txnDate,
      sourceSummary: "Manual", createdById: userId,
    }).returning();
    await event(tx, invoice, userId, "created");
    return invoicePayload(tx, companyId, invoice);
  });
}
type Context = { tx: AppTransaction; invoice: Invoice };
/** Every existing draft mutation locks the company-qualified invoice FIRST. */
export async function mutateDraft(companyId: string, id: string, work: (ctx: Context) => Promise<void>, transaction?: AppTransaction) {
  const mutate = async (tx: AppTransaction) => {
    const invoice = requireInvoice((await tx.select().from(invoices).where(invoiceWhere(companyId, id)).for("update"))[0]);
    if (invoice.status !== "draft") throw new InvoiceError(409, "INVOICE_NOT_DRAFT");
    await assertInvoiceNotClaimed(tx, companyId, id);
    await work({ tx, invoice });
    const lines = await tx.select().from(invoiceLines).where(linesWhere(companyId, id));
    const [current] = await tx.select().from(invoices).where(invoiceWhere(companyId, id));
    const { subtotalCents, laborDiscountCents, totalDiscountCents, fuelSurchargeCents, preTaxTotalCents } = computeInvoiceTotals(lines, versionDiscounts(current), invoiceSurchargeSetting(current));
    const [updated] = await tx.update(invoices).set({ subtotalCents, laborDiscountCents, totalDiscountCents, fuelSurchargeCents, preTaxTotalCents, updatedAt: new Date() }).where(invoiceWhere(companyId, id)).returning();
    return invoicePayload(tx, companyId, updated);
  };
  return transaction ? mutate(transaction) : db.transaction(mutate);
}

/** Internal source insertion shares draft recomputation/lifecycle owners.
 * Caller holds the Contract Center company gate and customer/month run lock. */
export async function materializeMonthlyDraft(tx: AppTransaction, companyId: string, userId: string | null,
  month: string, period: string, group: MonthlyRunGroup) {
  await customerLock(tx, companyId, group.customerId);
  const sameRun = and(eq(invoices.companyId, companyId),
    eq(invoices.customerId, group.customerId), eq(invoices.invoicePrefix, group.prefix),
    eq(invoices.kind, "monthly"), eq(invoices.periodMonth, month));
  // Only an ordinary draft takes more lines: never an issued invoice or a revision draft.
  let [invoice] = await tx.select().from(invoices).where(and(sameRun, eq(invoices.status, "draft"),
    isNull(invoices.supersedesInvoiceId))).orderBy(invoices.invoiceSeq).limit(1).for("update");
  const existing = !!invoice;
  if (!invoice) {
    const [sent] = await tx.select({ id: invoices.id }).from(invoices).where(and(sameRun, eq(invoices.status, "issued"))).limit(1);
    const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: group.prefix, nextValue: 1001 })
      .onConflictDoUpdate({ target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
        set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` } }).returning();
    [invoice] = await tx.insert(invoices).values({ companyId, customerId: group.customerId, invoicePrefix: group.prefix,
      invoiceSeq: counter.nextValue, kind: "monthly", periodMonth: month, txnDate: month,
      title: `${period} ${group.prefix === "SN" ? "snow contract" : "contract billing"}${sent ? " (added charges)" : ""}`,
      poNumber: group.poNumber, memo: group.memo, sourceSummary: `Contract · ${period}`, createdById: userId }).returning();
    await event(tx, invoice, userId, "created", { source: "monthly", month });
  }
  await mutateDraft(companyId, invoice.id, async ({ tx, invoice }) => {
    const [last] = await tx.select({ order: sql<number>`coalesce(max(${invoiceLines.displayOrder}), -1)` })
      .from(invoiceLines).where(linesWhere(companyId, invoice.id));
    await tx.insert(invoiceLines).values(group.lines.map((line, i) => ({
      companyId, invoiceId: invoice.id, displayOrder: last.order + i + 1, category: line.category,
      reportCategory: reportCategoryLabel(line.category, line.component),
      description: `${line.component} — ${period}`, quantity: "1", unit: "month", rateCents: line.amountCents,
      amountCents: invoiceLineAmount("1", line.amountCents), sourceType: "term_billing_month" as const,
      sourceId: line.paymentId, sourceLabel: line.seasonLabel, termId: line.termId, addedById: userId,
    })));
    if (existing && (group.poNumber || group.memo)) {
      const additions = group.memo ?? `PO: ${group.poNumber}`;
      if (!invoice.memo?.includes(additions)) await tx.update(invoices)
        .set({ memo: [invoice.memo, additions].filter(Boolean).join("\n") }).where(invoiceWhere(companyId, invoice.id));
    }
    await event(tx, invoice, userId, "monthly_sources_added", { month, sourceIds: group.lines.map(l => l.paymentId),
      contractNames: [...new Set(group.lines.map(l => `${l.seasonLabel} · ${l.form}`))],
      contracts: [...new Map(group.lines.map(l => [l.termId, { termId: l.termId, seasonLabel: l.seasonLabel, form: l.form, billingType: l.billingType }])).values()] });
  }, tx);
  return { id: invoice.id, created: !existing };
}
export async function patchDraftInvoice(companyId: string, userId: string | null, id: string, raw: PatchInvoiceInput) {
  const input = patchInvoiceSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    if (invoice.supersedesInvoiceId && ((input.customerId !== undefined && input.customerId !== invoice.customerId)
      || (input.txnDate !== undefined && input.txnDate !== invoice.txnDate)))
      throw new InvoiceError(409, "REVISION_IDENTITY_LOCKED");
    if ((input.workLocationLabel !== undefined || input.workLocationDescription !== undefined)
      && (await invoiceJobIds(tx, companyId, id)).length) throw new InvoiceError(409, "LOCATION_FROM_JOB");
    if (input.customerId !== undefined && input.customerId !== invoice.customerId) {
      if ((await tx.select({ id: invoiceLines.id }).from(invoiceLines).where(linesWhere(companyId, id)).limit(1)).length)
        throw new InvoiceError(409, "CUSTOMER_CHANGE_REQUIRES_EMPTY_INVOICE");
      await customerLock(tx, companyId, input.customerId);
    }
    const { laborDiscount, totalDiscount, fuelSurcharge, ...header } = input;
    const labor = discountColumns(laborDiscount), total = discountColumns(totalDiscount);
    const fuel = discountColumns(fuelSurcharge);
    await tx.update(invoices).set({ ...header,
      laborDiscountKind: labor.kind, laborDiscountValue: labor.value, laborDiscountLabel: labor.label,
      totalDiscountKind: total.kind, totalDiscountValue: total.value, totalDiscountLabel: total.label,
      fuelSurchargeKind: fuel.kind, fuelSurchargeValue: fuel.value, fuelSurchargeLabel: fuel.label,
    }).where(invoiceWhere(companyId, id));
    await event(tx, invoice, userId, "header_updated", { fields: Object.keys(input) });
  });
}
function checkCategory(invoice: Invoice, category: InvoiceCategory) {
  if (!categoryAllowedOnPrefix(invoice.invoicePrefix, category)) throw new InvoiceError(409, "PREFIX_CATEGORY_MISMATCH");
}
async function lineFor(tx: AppTransaction, companyId: string, id: string, lineId: string) {
  const line = requireInvoice((await tx.select().from(invoiceLines)
    .where(and(linesWhere(companyId, id), eq(invoiceLines.id, lineId))))[0]);
  if (!["manual", "term_billing_month", "ticket", "estimate_line", "snow_billing_line"].includes(line.sourceType)) throw new InvoiceError(409, "MANUAL_LINE_REQUIRED");
  return line;
}
type InvoiceLine = typeof invoiceLines.$inferSelect;
async function addedByLabel(tx: AppTransaction, userId: string | null) {
  const [actor] = userId ? await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)) : [];
  return `Added by ${actor?.name.trim().split(/\s+/)[0] || "Unknown"}`;
}
async function nextDisplayOrder(tx: AppTransaction, companyId: string, id: string) {
  const [last] = await tx.select({ order: sql<number>`coalesce(max(${invoiceLines.displayOrder}), -1)` }).from(invoiceLines).where(linesWhere(companyId, id));
  return last.order + 1;
}
/** Sectioned invoices default new lines to "Additional work"; category-grouped invoices never carry a label. */
async function newLineSection(tx: AppTransaction, companyId: string, id: string, requested: string | null | undefined) {
  const sectioned = await tx.select({ label: invoiceLines.sectionLabel }).from(invoiceLines).where(linesWhere(companyId, id));
  const labels = sectioned.flatMap(l => l.label ? [l.label] : []);
  const sectionLabel = labels.length ? requested ?? "Additional work" : null;
  if (labels.length && sectionLabel !== "Additional work" && !labels.includes(sectionLabel!)) throw new InvoiceError(400, "INVALID_SECTION");
  return sectionLabel;
}
/** IC12 lock rule, the same as estimate lines: catalog identity fields stay with the catalog. NULL lineType is a free line. */
function catalogLocked(line: InvoiceLine) {
  if (!line.lineType) return false;
  return !!estimateCatalogReference({ ...line, lineType: line.lineType }) || line.rateSource === "quick_list"
    || !["service", "equipment", "fee", "custom"].includes(line.lineType);
}
function sameCatalogReference(line: InvoiceLine, reference: Parameters<typeof matchesEstimateCatalogReference>[1]) {
  return !!line.lineType && matchesEstimateCatalogReference({ ...line, lineType: line.lineType }, reference);
}
type EstimateSnapshot = Awaited<ReturnType<typeof snapshotEstimateLine>>;
/** Writes the resolved estimate snapshot onto invoice line columns. */
function snapshotColumns(snapshot: EstimateSnapshot, lineType: NonNullable<InvoiceLine["lineType"]>) {
  return {
    lineType, description: snapshot.name, detail: snapshot.detail ?? null, unit: snapshot.unit,
    rateCents: snapshot.unitPriceCents, resolvedRateCents: snapshot.unitPriceCents, unitCostCents: snapshot.unitCostCents ?? null,
    category: snapshot.umbrellaKey as InvoiceCategory, rateSource: snapshot.priceSource,
    plantCatalogItemId: snapshot.plantCatalogItemId ?? null, hardscapeCatalogItemId: snapshot.hardscapeCatalogItemId ?? null,
    irrigationCatalogItemId: snapshot.irrigationCatalogItemId ?? null, quickItemId: snapshot.quickItemId ?? null,
    rateKey: snapshot.rateKey ?? null, termId: snapshot.termId ?? null,
    reportCategory: snapshot.reportCategory,
  };
}
const FIXED_TYPE_CATEGORIES: Partial<Record<NonNullable<InvoiceLine["lineType"]>, InvoiceCategory[]>> = {
  plant: ["plants"], labor: ["landscape_labor", "irrigation_labor"],
};
async function createCatalogInvoiceLine(companyId: string, userId: string | null, id: string, raw: unknown) {
  const { sectionLabel: requested, line: input, invoiceCategory } = parseCreateInvoiceCatalogLine(raw);
  try {
    return await mutateDraft(companyId, id, async ({ tx, invoice }) => {
      // Custom lines are checked before any catalog save; snapshots are checked on their resolved category.
      if (input.lineType === "custom") checkCategory(invoice, invoiceCategory ?? input.umbrellaKey);
      // Types whose category is fixed are refused before any catalog lookup (MA/SN accept no plants or labor).
      const fixed = FIXED_TYPE_CATEGORIES[input.lineType];
      if (fixed && !fixed.some(c => categoryAllowedOnPrefix(invoice.invoicePrefix, c))) throw new InvoiceError(409, "PREFIX_CATEGORY_MISMATCH");
      const reference = input.lineType === "custom" && input.saveToCatalog ? await saveCustomCatalogItem(tx, companyId, input) : input;
      const snapshot = await snapshotEstimateLine(tx, companyId, invoice.customerId, reference);
      const columns = { ...snapshotColumns(snapshot, reference.lineType), ...(invoiceCategory ? { category: invoiceCategory } : {}) };
      checkCategory(invoice, columns.category);
      // An invoice-only category replaces the snapshot's stand-in umbrella, including its fallback label.
      if (input.lineType === "custom" && !input.reportCategory) columns.reportCategory = reportCategoryLabel(columns.category);
      const quantity = normalizeQuantity(input.quantity);
      const sectionLabel = await newLineSection(tx, companyId, id, requested);
      const [line] = await tx.insert(invoiceLines).values({ ...columns, companyId, invoiceId: id, sectionLabel, quantity,
        amountCents: invoiceLineAmount(quantity, columns.rateCents), displayOrder: await nextDisplayOrder(tx, companyId, id),
        sourceType: "manual", sourceId: null, sourceLabel: await addedByLabel(tx, userId), addedById: userId,
      }).returning();
      await event(tx, invoice, userId, "line_added", { lineId: line.id, lineType: reference.lineType });
    });
  } catch (error) {
    if (input.lineType === "custom" && input.saveToCatalog && input.saveToCatalog.catalog !== "hardscape" && postgresCode(error) === "23505") {
      const existing = await conflictingQuickItem(companyId, input.name);
      if (existing) throw new EstimateError(409, "CATALOG_ITEM_EXISTS", { existing });
    }
    throw error;
  }
}
/** Accepts the original rateKey/manual shapes (IC7, IC8, tests) and, since IC12, the estimate create shapes. */
export async function createInvoiceLine(companyId: string, userId: string | null, id: string, raw: CreateInvoiceLineInput | Record<string, unknown>) {
  if (isInvoiceCatalogLineBody(raw)) return createCatalogInvoiceLine(companyId, userId, id, raw);
  const input = createInvoiceLineSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    let category = input.category!, description = input.description ?? "", unit = input.unit ?? "hour";
    let rateCents = input.rateCents ?? null;
    let rateLabel: string | null = null;
    let provenance: { rateKey?: string; termId?: string | null; rateSource?: "contract" | "rate_card"; resolvedRateCents?: number | null } = {};
    if (input.rateKey) {
      const context = await loadEstimateRateContext(companyId, invoice.customerId, tx);
      const card = context.card.find(r => r.rateKey === input.rateKey && isLaborRelevant(r));
      if (!card) throw new InvoiceError(404, "RATE_NOT_FOUND");
      const resolved = await resolveEstimateRate(companyId, invoice.customerId, input.rateKey, context);
      category = card.line === "irrigation" ? "irrigation_labor" : "landscape_labor";
      rateCents = resolved.rateCents;
      unit = resolved.unit || card.unit || "hour";
      description ||= resolved.label;
      rateLabel = resolved.label;
      provenance = { rateKey: input.rateKey, termId: resolved.termId ?? null,
        rateSource: resolved.source === "contract" ? "contract" : "rate_card", resolvedRateCents: rateCents };
    }
    checkCategory(invoice, category);
    const quantity = input.quantity == null ? null : normalizeQuantity(input.quantity);
    const sectionLabel = await newLineSection(tx, companyId, id, input.sectionLabel);
    const [line] = await tx.insert(invoiceLines).values({ category, description, unit, ...provenance, companyId, invoiceId: id,
      reportCategory: reportCategoryLabel(category, rateLabel),
      sectionLabel,
      quantity, rateCents, amountCents: invoiceLineAmount(quantity, rateCents), displayOrder: await nextDisplayOrder(tx, companyId, id),
      sourceType: "manual", sourceId: null, sourceLabel: await addedByLabel(tx, userId), addedById: userId,
    }).returning();
    await event(tx, invoice, userId, "line_added", { lineId: line.id });
  });
}
export async function patchInvoiceLine(companyId: string, userId: string | null, id: string, lineId: string, raw: PatchInvoiceLineInput) {
  const input = patchInvoiceLineSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const line = await lineFor(tx, companyId, id, lineId);
    if (line.progressFraction != null && (input.quantity !== undefined || input.rateCents !== undefined))
      throw new InvoiceError(409, "PROGRESS_LINE_LOCKED");
    if (catalogLocked(line) && ["unit", "description", "category"].some(k => Object.hasOwn(input, k) && (input as Record<string, unknown>)[k] !== undefined))
      throw new InvoiceError(400, "FIELD_NOT_EDITABLE");
    checkCategory(invoice, input.category ?? line.category);
    const quantity = input.quantity === undefined ? line.quantity : input.quantity === null ? null : normalizeQuantity(input.quantity);
    const rateCents = input.rateCents === undefined ? line.rateCents : input.rateCents;
    if (input.sectionLabel !== undefined) {
      const rows = await tx.select({ label: invoiceLines.sectionLabel }).from(invoiceLines).where(linesWhere(companyId, id));
      const labels = rows.flatMap(l => l.label ? [l.label] : []);
      if (labels.length && (!input.sectionLabel || input.sectionLabel !== "Additional work" && !labels.includes(input.sectionLabel)))
        throw new InvoiceError(400, "INVALID_SECTION");
      if (!labels.length && input.sectionLabel) throw new InvoiceError(400, "INVALID_SECTION");
    }
    // Cosmetic edits must never recalculate accepted extended cents.
    const pricingChanged = quantity !== line.quantity || rateCents !== line.rateCents;
    // As on estimates: an edited rate on an IC12 line is a manual price. Legacy lines keep their provenance.
    const rateSource = line.lineType && rateCents !== line.rateCents ? "manual" as const : line.rateSource;
    await tx.update(invoiceLines).set({ ...input, quantity, rateCents, rateSource,
      amountCents: pricingChanged ? invoiceLineAmount(quantity, rateCents) : line.amountCents, updatedAt: new Date() })
      .where(and(linesWhere(companyId, id), eq(invoiceLines.id, lineId)));
    await event(tx, invoice, userId, "line_updated", { lineId, fields: Object.keys(input) });
  });
}
/** Swap (keepPrice) and reset-to-price (priceOnly), following replaceEstimateLine. */
export async function replaceInvoiceLine(companyId: string, userId: string | null, id: string, lineId: string, raw: ReplaceEstimateLineInput) {
  const input = replaceInvoiceLineSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const line = await lineFor(tx, companyId, id, lineId);
    if (line.progressFraction != null) throw new InvoiceError(409, "PROGRESS_LINE_LOCKED");
    const { keepPrice, priceOnly, ...reference } = input;
    const sameReference = sameCatalogReference(line, reference);
    if (priceOnly && keepPrice !== false) throw new InvoiceError(400, "INVALID_REQUEST");
    if (priceOnly && !sameReference) throw new InvoiceError(409, "INVOICE_LINE_CHANGED");
    const resetOnly = keepPrice === false && sameReference;
    // Source-owned lines keep their identity; only their price can be refreshed.
    if (!resetOnly && (line.sourceType !== "manual")) throw new InvoiceError(409, "SOURCE_LINE_REQUIRED");
    const snapshot = await snapshotEstimateLine(tx, companyId, invoice.customerId,
      { ...reference, sectionId: "invoice", quantity: line.quantity ?? "1" } as CreateEstimateLineInput);
    const scope = and(linesWhere(companyId, id), eq(invoiceLines.id, lineId));
    if (resetOnly) {
      // Refresh rate provenance only: the product snapshot and customer edits (detail) stay.
      await tx.update(invoiceLines).set({ rateCents: snapshot.unitPriceCents, resolvedRateCents: snapshot.unitPriceCents,
        rateSource: snapshot.priceSource, termId: snapshot.termId ?? null,
        amountCents: invoiceLineAmount(line.quantity, snapshot.unitPriceCents), updatedAt: new Date() }).where(scope);
      await event(tx, invoice, userId, "line_updated", { lineId, fields: ["rateCents"], reset: true });
      return;
    }
    const columns = snapshotColumns(snapshot, reference.lineType);
    checkCategory(invoice, columns.category);
    const manual = keepPrice && line.rateSource === "manual";
    const rateCents = manual ? line.rateCents : columns.rateCents;
    await tx.update(invoiceLines).set({ ...columns, rateCents, rateSource: manual ? "manual" : columns.rateSource,
      amountCents: invoiceLineAmount(line.quantity, rateCents), updatedAt: new Date() }).where(scope);
    await event(tx, invoice, userId, "line_replaced", { lineId, lineType: reference.lineType });
  });
}
/** The copy goes right after the original and is always a manual line with no source id. */
export async function duplicateInvoiceLine(companyId: string, userId: string | null, id: string, lineId: string) {
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const line = await lineFor(tx, companyId, id, lineId);
    const rows = await tx.select({ id: invoiceLines.id }).from(invoiceLines).where(linesWhere(companyId, id))
      .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.createdAt), asc(invoiceLines.id));
    // Resequence every row: tied legacy positions otherwise make "after" ambiguous.
    const next = rows.findIndex(r => r.id === lineId) + 1;
    const cases = sql.join(rows.map((r, i) => sql`WHEN ${r.id} THEN ${i < next ? i : i + 1}::integer`), sql` `);
    await tx.update(invoiceLines).set({ displayOrder: sql`CASE ${invoiceLines.id} ${cases} END`, updatedAt: new Date() }).where(linesWhere(companyId, id));
    const { id: _id, createdAt: _c, updatedAt: _u, ...copy } = line;
    const [added] = await tx.insert(invoiceLines).values({ ...copy, displayOrder: next, live: true,
      progressFraction: null, progressDoneToDate: null, progressLaborDiscountCents: null, progressTotalDiscountCents: null,
      sourceType: "manual", sourceId: null, sourceLabel: await addedByLabel(tx, userId), addedById: userId }).returning();
    await event(tx, invoice, userId, "line_added", { lineId: added.id, duplicateOf: lineId });
  });
}
export async function deleteInvoiceLine(companyId: string, userId: string | null, id: string, lineId: string) {
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const line = await lineFor(tx, companyId, id, lineId);
    const isRemovableProgressLine = line.sourceType === "estimate_line" && line.progressFraction != null && !invoice.supersedesInvoiceId;
    if (line.sourceType === "ticket" || (line.sourceType === "estimate_line" && !isRemovableProgressLine)
      || (invoice.supersedesInvoiceId && line.sourceType !== "manual")) throw new InvoiceError(409, "SOURCE_LINE_REQUIRED");
    await tx.delete(invoiceLines).where(and(linesWhere(companyId, id), eq(invoiceLines.id, lineId)));
    await event(tx, invoice, userId, "line_removed", { lineId });
  });
}
export async function reorderInvoiceLines(companyId: string, userId: string | null, id: string, rawIds: string[]) {
  const { lineIds } = reorderInvoiceLinesSchema.parse({ lineIds: rawIds });
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const rows = await tx.select({ id: invoiceLines.id }).from(invoiceLines).where(linesWhere(companyId, id));
    const members = new Set(rows.map(r => r.id));
    if (members.size !== lineIds.length || new Set(lineIds).size !== lineIds.length || lineIds.some(l => !members.has(l)))
      throw new InvoiceError(409, "INVALID_LINE_ORDER");
    if (lineIds.length) {
      const cases = sql.join(lineIds.map((lineId, order) => sql`WHEN ${lineId} THEN ${order}::integer`), sql` `);
      await tx.update(invoiceLines).set({ displayOrder: sql`CASE ${invoiceLines.id} ${cases} END`, updatedAt: new Date() }).where(linesWhere(companyId, id));
    }
    await event(tx, invoice, userId, "lines_reordered", { lineIds });
  });
}
/** THE ONLY existing-row status/live writer. Nothing else may write status or
 * live. Internal only (no HTTP endpoint); IC3/IC9 must call inside their transaction.
 * It acquires the invoice lock first, even when called outside mutateDraft. */
export async function setInvoiceStatus(tx: AppTransaction, companyId: string, id: string, status: InvoiceStatus, liveOverride?: boolean) {
  // Runtime validation protects future internal callers too.
  const allowed: InvoiceStatus[] = ["draft", "issued", "void", "cancelled", "superseded"];
  if (!allowed.includes(status)) throw new InvoiceError(400, "INVALID_STATUS");
  requireInvoice((await tx.select({ id: invoices.id }).from(invoices).where(invoiceWhere(companyId, id)).for("update"))[0]);
  await tx.update(invoices).set({ status, updatedAt: new Date() }).where(invoiceWhere(companyId, id));
  if (liveOverride !== undefined && status !== "issued") throw new InvoiceError(400, "INVALID_STATUS");
  await tx.update(invoiceLines).set({ live: liveOverride ?? (status === "draft" || status === "issued"), updatedAt: new Date() }).where(linesWhere(companyId, id));
}
export async function cancelDraftInvoice(companyId: string, userId: string | null, id: string, reason: string) {
  const input = cancelInvoiceSchema.parse({ reason });
  return db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await invoiceOperationLock(tx, companyId);
    return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    await setInvoiceStatus(tx, companyId, id, "cancelled");
    await tx.update(invoices).set({ cancelledAt: new Date(), cancelReason: input.reason }).where(invoiceWhere(companyId, id));
    if (invoice.supersedesInvoiceId) {
      const old = requireInvoice((await tx.select().from(invoices).where(invoiceWhere(companyId, invoice.supersedesInvoiceId)).for("update"))[0]);
      if (old.status !== "issued") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
      await setInvoiceStatus(tx, companyId, old.id, "issued", true);
      await event(tx, old, userId, "revision_cancelled", { revisionId: id, reason: input.reason });
    }
    await event(tx, invoice, userId, invoice.supersedesInvoiceId ? "revision_cancelled" : "cancelled", { reason: input.reason });
    }, tx);
  });
}

/** A new revision never allocates a number or mutates the issued composition. */
export async function reviseInvoice(companyId: string, userId: string, id: string) {
  return db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await invoiceOperationLock(tx, companyId);
    const old = requireInvoice((await tx.select().from(invoices).where(invoiceWhere(companyId, id)).for("update"))[0]);
    if (old.status !== "issued" || !old.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    if (old.paymentState === "paid") throw new InvoiceError(409, "INVOICE_PAID");
    if (!["unpaid", "partial"].includes(old.paymentState)) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    await assertNoOpenRevision(tx, companyId, id);
    await assertInvoiceNotClaimedForRevision(tx, companyId, id);
    const [sending] = await tx.select({ id: invoiceSends.id }).from(invoiceSends).where(and(
      eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, id), inArray(invoiceSends.status, ["pending", "uncertain"]))).limit(1);
    if (sending) throw new InvoiceError(409, "INVOICE_EMAIL_IN_PROGRESS");
    const [max] = await tx.select({ revision: sql<number>`max(${invoices.revision})` }).from(invoices).where(and(
      eq(invoices.companyId, companyId), eq(invoices.invoicePrefix, old.invoicePrefix), eq(invoices.invoiceSeq, old.invoiceSeq)));
    const { id: _id, createdAt: _created, updatedAt: _updated, ...copy } = old;
    const location = old.workLocationSnapshot as { name?: string; address?: string } | null;
    const [draft] = await tx.insert(invoices).values({ ...copy, revision: max.revision + 1, status: "draft",
      supersedesInvoiceId: old.id, createdById: userId, issuedAt: null, issuedById: null,
      workLocationLabel: location?.name ?? old.workLocationLabel,
      workLocationDescription: location?.address ?? old.workLocationDescription,
      pdfObjectKey: null, deliveryState: "not_sent", cancelledAt: null, cancelReason: null,
      // RC2: a revision posts its existing keys to the items the invoice first used.
      qboItemMap: old.qboItemMap }).returning();
    await setInvoiceStatus(tx, companyId, old.id, "issued", false);
    const originals = await tx.select().from(invoiceLines).where(linesWhere(companyId, old.id));
    const lineIds: Record<string, string> = {};
    for (const line of originals) {
      const { id: oldId, createdAt: _c, updatedAt: _u, ...fields } = line;
      const [added] = await tx.insert(invoiceLines).values({ ...fields, invoiceId: draft.id, live: true }).returning();
      lineIds[oldId] = added.id;
    }
    // IC18: copy photo links onto the new revision draft (one source of truth; no object duplication).
    const originalPhotos = await tx.select().from(invoicePhotos)
      .where(and(eq(invoicePhotos.companyId, companyId), eq(invoicePhotos.invoiceId, old.id)))
      .orderBy(asc(invoicePhotos.sortOrder), asc(invoicePhotos.createdAt), asc(invoicePhotos.id));
    for (const photo of originalPhotos) {
      const { id: _pid, createdAt: _pc, ...photoFields } = photo;
      await tx.insert(invoicePhotos).values({ ...photoFields, invoiceId: draft.id });
    }
    // Preserve source-owner snapshots/acknowledgements used by IC7/IC8 readers.
    const provenance = await tx.select().from(invoiceEvents).where(and(eq(invoiceEvents.companyId, companyId),
       eq(invoiceEvents.invoiceId, old.id), inArray(invoiceEvents.kind, ["monthly_sources_added", "job_source_created", "estimate_total_acknowledged", "supplement_created"])));
    for (const e of provenance) await event(tx, draft, e.actorId, e.kind, e.detail);
    const detail = { predecessorId: old.id, revisionId: draft.id, lineIds, partialPayment: old.paymentState === "partial" };
    await event(tx, old, userId, "revision_started", detail);
    await event(tx, draft, userId, "revision_started", detail);
    return mutateDraft(companyId, draft.id, async () => {}, tx);
  });
}
