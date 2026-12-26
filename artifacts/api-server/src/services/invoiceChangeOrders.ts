import { and, eq, inArray, isNull, asc, sql } from "drizzle-orm";
import { estimates, estimateVersions, estimateSections, estimateLines, invoices, invoiceLines, invoiceEvents,
  invoiceNumberSequences, customers, type Invoice } from "@workspace/db";
import { formatInvoiceNumber, type InvoiceChangeOrderDto, type InvoiceSourceLinkDto, type InvoiceCategory } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { lockVisitCompany, lockVisitTickets } from "../lib/visitLocks";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { invoiceOperationLock } from "./invoicePushGuard";
import { mutateDraft } from "./invoices";
import { readInvoice, currentInvoiceRow } from "./invoiceReads";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { isInvoiceCenterEnabled } from "./invoiceFeature";
import { changeOrderDifference, changeOrderLines, increasedDiscount } from "./invoiceChangeOrderMath";

type Reader = AppTransaction | typeof db;
export const invoiceSourceLink = (i: Invoice): InvoiceSourceLinkDto => ({
  id: i.id, number: formatInvoiceNumber(i.invoicePrefix, i.invoiceSeq), status: i.status, preTaxTotalCents: i.preTaxTotalCents, fuelSurchargeCents: i.fuelSurchargeCents,
});
export async function estimateInvoiceAccounting(tx: Reader, companyId: string, estimateId: string) {
  const estimate = requireInvoice((await tx.select().from(estimates).where(and(
    eq(estimates.companyId, companyId), eq(estimates.id, estimateId))))[0]);
  const versions = await tx.select().from(estimateVersions).where(and(
    eq(estimateVersions.companyId, companyId), eq(estimateVersions.estimateId, estimateId)));
  const accepted = !estimate.voidedAt ? versions.find(v => v.status === "accepted") : undefined;
  const sourced = await tx.select({ invoice: invoices, versionId: estimateLines.versionId }).from(estimateLines)
    .innerJoin(invoiceLines, and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.sourceType, "estimate_line"),
      eq(invoiceLines.sourceId, estimateLines.id)))
    .innerJoin(invoices, and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceLines.invoiceId)))
    .where(and(eq(estimateLines.companyId, companyId), inArray(estimateLines.versionId, versions.map(v => v.id))));
  // Event provenance keeps an all-discount/empty supplemental linked while the reviewer adds lines.
  const snapshots = await tx.select({ invoice: invoices, detail: invoiceEvents.detail }).from(invoiceEvents)
    .innerJoin(invoices, and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceEvents.invoiceId)))
    .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.kind, "job_source_created"),
      sql`${invoiceEvents.detail}->'acceptedEstimate'->>'id' = ${estimateId}`));
  const rows = [...new Map([...sourced, ...snapshots].map(r => [r.invoice.id, r.invoice])).values()];
  // IC9 owns the current revision projection, including cancelled/void history.
  // Keep all source rows above for history, but bill only IC9's current rows.
  const live = rows.length ? await tx.select().from(invoices).where(and(
    eq(invoices.companyId, companyId), inArray(invoices.id, rows.map(i => i.id)),
    currentInvoiceRow(), inArray(invoices.status, ["draft", "issued"]))) : [];
  const total = accepted ? accepted.frozenTotalCents ?? accepted.frozenSubtotalCents : null;
  const difference = total == null ? null : changeOrderDifference(total, live);
  const earlier = new Set(versions.filter(v => v.acceptedAt && accepted && v.versionNumber < accepted.versionNumber).map(v => v.id));
  const originals = [...new Map(sourced.filter(r => r.invoice.status === "issued" && earlier.has(r.versionId))
    .map(r => [r.invoice.id, r.invoice])).values()].sort((a, b) => a.invoiceSeq - b.invoiceSeq || a.id.localeCompare(b.id));
  const revisable = originals.find(i => i.paymentState === "unpaid" && i.qboInvoiceId
    && !rows.some(n => n.supersedesInvoiceId === i.id && n.status === "draft"));
  const hasProgress = live.some(i => i.billingStage != null);
  const changeOrder: InvoiceChangeOrderDto | null = !hasProgress && accepted && originals.length && difference != null ? {
    estimateId, estimateNumber: estimate.estimateNumber, versionId: accepted.id, version: accepted.versionNumber,
    differenceCents: difference, originals: originals.map(invoiceSourceLink),
    reviseInvoice: revisable ? { id: revisable.id, number: formatInvoiceNumber(revisable.invoicePrefix, revisable.invoiceSeq) } : null,
  } : null;
  return { estimate, accepted, rows, live, total, difference, changeOrder };
}
export async function listInvoiceChangeOrders(companyId: string) {
  return db.transaction(async tx => {
    const candidates = await tx.select({ id: estimates.id }).from(estimates)
      .innerJoin(estimateVersions, and(eq(estimateVersions.companyId, companyId), eq(estimateVersions.estimateId, estimates.id),
        eq(estimateVersions.status, "accepted")))
      .where(and(eq(estimates.companyId, companyId), isNull(estimates.voidedAt)));
    const output: InvoiceChangeOrderDto[] = [];
    for (const c of candidates) {
      const { changeOrder } = await estimateInvoiceAccounting(tx, companyId, c.id);
      if (changeOrder && changeOrder.differenceCents !== 0) output.push(changeOrder);
    }
    return output;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function createSupplementalInvoice(companyId: string, actorId: string, estimateId: string, versionId: string) {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const id = await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await invoiceOperationLock(tx, companyId);
    const estimate = requireInvoice((await tx.select().from(estimates).where(and(
      eq(estimates.companyId, companyId), eq(estimates.id, estimateId))).for("update"))[0]);
    const accounting = await estimateInvoiceAccounting(tx, companyId, estimateId);
    const { accepted, live, changeOrder } = accounting;
    if (!accepted || accepted.id !== versionId) throw new InvoiceError(409, "ACCEPTED_VERSION_CHANGED");
    const [existing] = await tx.select({ invoice: invoices }).from(invoiceEvents)
      .innerJoin(invoices, and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceEvents.invoiceId),
        inArray(invoices.status, ["draft", "issued"])))
      .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.kind, "supplement_created"),
        sql`${invoiceEvents.detail}->>'versionId' = ${versionId}`));
    if (existing) return accounting.live
      .find(i => i.invoicePrefix === existing.invoice.invoicePrefix && i.invoiceSeq === existing.invoice.invoiceSeq)?.id ?? existing.invoice.id;
    if (!changeOrder || changeOrder.differenceCents <= 0) throw new InvoiceError(409, "NO_POSITIVE_CHANGE_ORDER");
    if (estimate.ticketId) await lockVisitTickets(tx, companyId, [estimate.ticketId]);
    requireInvoice((await tx.select({ id: customers.id }).from(customers).where(and(
      eq(customers.companyId, companyId), eq(customers.id, estimate.customerId))).for("share"))[0]);
    // Use billed snapshots for quantity/rate/unit/section; the immutable estimate
    // source supplies the original line name, unaffected by "(added)" or cosmetic edits.
    const billed = live.length ? await tx.select({ line: invoiceLines, name: estimateLines.name }).from(invoiceLines)
      .innerJoin(estimateLines, and(eq(estimateLines.companyId, companyId), eq(estimateLines.id, invoiceLines.sourceId)))
      .where(and(eq(invoiceLines.companyId, companyId), inArray(invoiceLines.invoiceId, live.map(i => i.id)),
        eq(invoiceLines.sourceType, "estimate_line"))) : [];
    const current = await tx.select({ line: estimateLines, section: estimateSections }).from(estimateLines)
      .innerJoin(estimateSections, and(eq(estimateSections.companyId, companyId), eq(estimateSections.id, estimateLines.sectionId)))
      .where(and(eq(estimateLines.companyId, companyId), eq(estimateLines.versionId, accepted.id)))
      .orderBy(asc(estimateSections.sortOrder), asc(estimateSections.id), asc(estimateLines.sortOrder), asc(estimateLines.id));
    const delta = changeOrderLines(current.map(({ line, section }) => ({ id: line.id, sectionName: section.name,
      name: line.name, unit: line.unit, quantity: line.quantity, rateCents: line.unitPriceCents, amountCents: line.extendedCents })),
    billed.map(({ line, name }) => ({ ...line, name, sectionName: line.sectionLabel ?? "" })));
    const labor = increasedDiscount(accepted.frozenLaborDiscountCents, live.map(i => i.laborDiscountCents));
    const total = increasedDiscount(accepted.frozenTotalDiscountCents, live.map(i => i.totalDiscountCents));
    const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: "PR", nextValue: 1001 })
      .onConflictDoUpdate({ target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
        set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` } }).returning();
    const [invoice] = await tx.insert(invoices).values({ companyId, customerId: estimate.customerId, invoicePrefix: "PR",
      invoiceSeq: counter.nextValue, kind: "standalone", title: `${estimate.title} — change order`, createdById: actorId,
      supplementsInvoiceId: changeOrder.originals[0].id, poNumber: accepted.poNumber,
      memo: `Supplemental to ${changeOrder.originals.map(i => i.number).join(", ")} · per accepted estimate ${estimate.estimateNumber} version ${accepted.versionNumber} (accepted ${accepted.acceptedOn ?? (accepted.acceptedAt ? companyToday(accepted.acceptedAt) : "unknown")})`,
      sourceSummary: `Change order · ${estimate.estimateNumber} v${accepted.versionNumber}`,
      laborDiscountKind: labor ? "amount" : null, laborDiscountValue: labor || null,
      laborDiscountLabel: labor ? accepted.laborDiscountLabel || "Labor discount" : null,
      totalDiscountKind: total ? "amount" : null, totalDiscountValue: total || null,
      totalDiscountLabel: total ? accepted.totalDiscountLabel || "Discount" : null,
    }).returning();
    await mutateDraft(companyId, invoice.id, async ({ tx }) => {
      if (delta.length) await tx.insert(invoiceLines).values(delta.map((d, displayOrder) => {
        const line = current.find(r => r.line.id === d.id)!.line;
        return { companyId, invoiceId: invoice.id, displayOrder, sectionLabel: d.sectionName,
          category: line.umbrellaKey as InvoiceCategory, reportCategory: line.reportCategory, description: line.name + (line.detail ? ` — ${line.detail}` : "") + (d.added ? " (added)" : ""),
          quantity: d.quantity, unit: line.unit, rateCents: line.unitPriceCents, amountCents: d.amountCents,
          rateKey: line.rateKey, termId: line.termId, rateSource: "estimate" as const, sourceType: "estimate_line" as const,
          sourceId: line.id, sourceLabel: `${estimate.estimateNumber} v${accepted.versionNumber}`, addedById: actorId };
      }));
      await tx.insert(invoiceEvents).values([
        { companyId, invoiceId: invoice.id, revision: 0, actorId, kind: "supplement_created",
          detail: { estimateId, versionId, originalIds: changeOrder.originals.map(i => i.id),
            // Invoice-owned provenance, not another estimate-owned difference.
            // Later accepted versions must never enter this supplement's baseline.
            baselineFamilies: live.map(i => ({ prefix: i.invoicePrefix, seq: i.invoiceSeq })) } },
        { companyId, invoiceId: invoice.id, revision: 0, actorId, kind: "job_source_created",
          detail: { ticketId: estimate.ticketId, acceptedEstimate: { id: estimate.id, number: estimate.estimateNumber,
            version: accepted.versionNumber, totalCents: changeOrder.differenceCents } } },
      ]);
    }, tx);
    // Reuse the one job-state writer, including an empty supplemental awaiting review.
    await invoiceSourceSync(tx, invoice, "supplement", actorId);
    return invoice.id;
  });
  return readInvoice(companyId, id);
}
