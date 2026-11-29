import { and, eq, sql, inArray } from "drizzle-orm";
import { invoices, invoiceLines, invoiceNumberSequences, invoiceEvents, invoiceSends, customers, users, type Invoice } from "@workspace/db";
import { createInvoiceSchema, patchInvoiceSchema, createInvoiceLineSchema, patchInvoiceLineSchema,
  reorderInvoiceLinesSchema, cancelInvoiceSchema, categoryAllowedOnPrefix, type CreateInvoiceInput, type PatchInvoiceInput,
  type CreateInvoiceLineInput, type PatchInvoiceLineInput, type InvoiceStatus, type InvoiceCategory, type MonthlyRunGroup } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { normalizeQuantity } from "./estimateMath";
import { invoiceLineAmount, computeInvoiceTotals } from "./invoiceMath";
import { discountColumns, versionDiscounts } from "@workspace/db/estimate-math";
import { loadEstimateRateContext, resolveEstimateRate, isLaborRelevant } from "./estimateRates";
import { invoicePayload } from "./invoiceReads";
import { assertInvoiceNotClaimed, assertNoOpenRevision, assertInvoiceNotClaimedForRevision, invoiceOperationLock } from "./invoicePushGuard";
import { lockVisitCompany } from "../lib/visitLocks";
import { invoiceJobIds } from "./invoiceJobSources";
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
    const { subtotalCents, laborDiscountCents, totalDiscountCents, preTaxTotalCents } = computeInvoiceTotals(lines, versionDiscounts(current));
    const [updated] = await tx.update(invoices).set({ subtotalCents, laborDiscountCents, totalDiscountCents, preTaxTotalCents, updatedAt: new Date() }).where(invoiceWhere(companyId, id)).returning();
    return invoicePayload(tx, companyId, updated);
  };
  return transaction ? mutate(transaction) : db.transaction(mutate);
}

/** Internal source insertion shares draft recomputation/lifecycle owners.
 * Caller holds the Contract Center company gate and customer/month run lock. */
export async function materializeMonthlyDraft(tx: AppTransaction, companyId: string, userId: string | null,
  month: string, period: string, group: MonthlyRunGroup) {
  await customerLock(tx, companyId, group.customerId);
  let [invoice] = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId),
    eq(invoices.customerId, group.customerId), eq(invoices.invoicePrefix, group.prefix),
    eq(invoices.kind, "monthly"), eq(invoices.periodMonth, month),
    sql`${invoices.status} IN ('draft','issued')`)).for("update");
  if (invoice && invoice.status !== "draft") throw new InvoiceError(409, "MONTHLY_ALREADY_ISSUED");
  const existing = !!invoice;
  if (!invoice) {
    const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: group.prefix, nextValue: 1001 })
      .onConflictDoUpdate({ target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
        set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` } }).returning();
    [invoice] = await tx.insert(invoices).values({ companyId, customerId: group.customerId, invoicePrefix: group.prefix,
      invoiceSeq: counter.nextValue, kind: "monthly", periodMonth: month, txnDate: month,
      title: `${period} ${group.prefix === "SN" ? "snow contract" : "contract billing"}`,
      poNumber: group.poNumber, memo: group.memo, sourceSummary: `Contract · ${period}`, createdById: userId }).returning();
    await event(tx, invoice, userId, "created", { source: "monthly", month });
  }
  await mutateDraft(companyId, invoice.id, async ({ tx, invoice }) => {
    const [last] = await tx.select({ order: sql<number>`coalesce(max(${invoiceLines.displayOrder}), -1)` })
      .from(invoiceLines).where(linesWhere(companyId, invoice.id));
    await tx.insert(invoiceLines).values(group.lines.map((line, i) => ({
      companyId, invoiceId: invoice.id, displayOrder: last.order + i + 1, category: line.category,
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
    const { laborDiscount, totalDiscount, ...header } = input;
    const labor = discountColumns(laborDiscount), total = discountColumns(totalDiscount);
    await tx.update(invoices).set({ ...header,
      laborDiscountKind: labor.kind, laborDiscountValue: labor.value, laborDiscountLabel: labor.label,
      totalDiscountKind: total.kind, totalDiscountValue: total.value, totalDiscountLabel: total.label,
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
  if (!["manual", "term_billing_month", "ticket", "estimate_line"].includes(line.sourceType)) throw new InvoiceError(409, "MANUAL_LINE_REQUIRED");
  return line;
}
export async function createInvoiceLine(companyId: string, userId: string | null, id: string, raw: CreateInvoiceLineInput) {
  const input = createInvoiceLineSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    let category = input.category!, description = input.description ?? "", unit = input.unit ?? "hour";
    let rateCents = input.rateCents ?? null;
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
      provenance = { rateKey: input.rateKey, termId: resolved.termId ?? null,
        rateSource: resolved.source === "contract" ? "contract" : "rate_card", resolvedRateCents: rateCents };
    }
    checkCategory(invoice, category);
    const [actor] = userId ? await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)) : [];
    const [last] = await tx.select({ order: sql<number>`coalesce(max(${invoiceLines.displayOrder}), -1)` }).from(invoiceLines).where(linesWhere(companyId, id));
    const quantity = input.quantity == null ? null : normalizeQuantity(input.quantity);
    const sectioned = await tx.select({ label: invoiceLines.sectionLabel }).from(invoiceLines).where(linesWhere(companyId, id));
    const labels = sectioned.flatMap(l => l.label ? [l.label] : []);
    const sectionLabel = labels.length ? input.sectionLabel ?? "Additional work" : null;
    if (labels.length && sectionLabel !== "Additional work" && !labels.includes(sectionLabel!)) throw new InvoiceError(400, "INVALID_SECTION");
    const [line] = await tx.insert(invoiceLines).values({ category, description, unit, ...provenance, companyId, invoiceId: id,
      sectionLabel,
      quantity, rateCents, amountCents: invoiceLineAmount(quantity, rateCents), displayOrder: last.order + 1,
      sourceType: "manual", sourceId: null, sourceLabel: `Added by ${actor?.name.trim().split(/\s+/)[0] || "Unknown"}`, addedById: userId,
    }).returning();
    await event(tx, invoice, userId, "line_added", { lineId: line.id });
  });
}
export async function patchInvoiceLine(companyId: string, userId: string | null, id: string, lineId: string, raw: PatchInvoiceLineInput) {
  const input = patchInvoiceLineSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const line = await lineFor(tx, companyId, id, lineId);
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
    await tx.update(invoiceLines).set({ ...input, quantity, rateCents,
      amountCents: pricingChanged ? invoiceLineAmount(quantity, rateCents) : line.amountCents, updatedAt: new Date() })
      .where(and(linesWhere(companyId, id), eq(invoiceLines.id, lineId)));
    await event(tx, invoice, userId, "line_updated", { lineId, fields: Object.keys(input) });
  });
}
export async function deleteInvoiceLine(companyId: string, userId: string | null, id: string, lineId: string) {
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const line = await lineFor(tx, companyId, id, lineId);
    if (line.sourceType === "ticket" || line.sourceType === "estimate_line"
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
      pdfObjectKey: null, deliveryState: "not_sent", cancelledAt: null, cancelReason: null }).returning();
    await setInvoiceStatus(tx, companyId, old.id, "issued", false);
    const originals = await tx.select().from(invoiceLines).where(linesWhere(companyId, old.id));
    const lineIds: Record<string, string> = {};
    for (const line of originals) {
      const { id: oldId, createdAt: _c, updatedAt: _u, ...fields } = line;
      const [added] = await tx.insert(invoiceLines).values({ ...fields, invoiceId: draft.id, live: true }).returning();
      lineIds[oldId] = added.id;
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
