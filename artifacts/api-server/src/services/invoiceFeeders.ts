import { and, eq, asc, isNull, sql, or, inArray } from "drizzle-orm";
import { tickets, ticketTypes, ticketTypeStatuses, ticketLinks, campaignItems, users,
  estimates, estimateVersions, estimateLines, estimateSections, invoices, invoiceLines, invoiceNumberSequences, invoiceEvents,
  type EstimateVersion } from "@workspace/db";
import { type WaitingInvoiceJobDto, type InvoiceCategory } from "@workspace/db/invoice-contracts";
import { basisPointsToPercentString } from "@workspace/db/estimate-math";
import { db, type AppTransaction } from "../db";
import { lockVisitCompany, lockVisitTickets } from "../lib/visitLocks";
import { isInvoiceEligibleType } from "../lib/rfbInvoiceAutoCreate";
import { isSeededTicketType } from "../shared/ticketCapabilities";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { isInvoiceCenterEnabled } from "./invoiceFeature";
import { acceptedJobEstimate, jobInvoiceLinks } from "./invoiceJobSources";
import { mutateDraft } from "./invoices";
import { readInvoice } from "./invoiceReads";
import { calculateExtendedCents } from "./estimateMath";
import { companyToday } from "../lib/companyDay";

export function frozenInvoiceDiscount(version: EstimateVersion, kind: "labor" | "total") {
  // Old pre-discount versions never acquire a discount from live settings.
  const amount = kind === "labor" ? version.frozenLaborDiscountCents : version.frozenTotalDiscountCents;
  const setting = kind === "labor" ? version.laborDiscountKind : version.totalDiscountKind;
  const value = kind === "labor" ? version.laborDiscountValue : version.totalDiscountValue;
  const label = (kind === "labor" ? version.laborDiscountLabel : version.totalDiscountLabel) || (kind === "labor" ? "Labor discount" : "Discount");
  return { kind: amount && amount > 0 ? "amount" as const : null, value: amount && amount > 0 ? amount : null,
    label: amount && amount > 0 ? `${label}${setting === "percent" && value != null ? ` (${basisPointsToPercentString(value)}%)` : ""}` : null };
}
/** Exact accepted snapshots, never a recalculation using today's catalog/rates. */
export async function createDraftFromJob(companyId: string, ticketId: string, actorId: string | null) {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const id = await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await lockVisitTickets(tx, companyId, [ticketId]);
    const job = requireInvoice((await tx.select().from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.id, ticketId))))[0]);
    const [type] = await tx.select().from(ticketTypes).where(and(eq(ticketTypes.companyId, companyId), eq(ticketTypes.id, job.ticketTypeId)));
    if (isSeededTicketType(type, "invoice") || !(job.billingBehavior === "invoice_required" || isInvoiceEligibleType(type)))
      throw new InvoiceError(422, "JOB_NOT_BILLABLE");
    const previous = (await jobInvoiceLinks(tx, companyId, ticketId)).find(i => i.status === "draft" || i.status === "issued");
    if (previous) return previous.id;
    const legacy = await tx.select().from(ticketLinks).where(and(eq(ticketLinks.sourceTicketId, ticketId), eq(ticketLinks.linkType, "invoice_for")));
    if (legacy.length) throw new InvoiceError(409, "LEGACY_INVOICE_EXISTS");
    const [status] = await tx.select().from(ticketTypeStatuses).where(and(eq(ticketTypeStatuses.id, job.currentStatusId), eq(ticketTypeStatuses.ticketTypeId, job.ticketTypeId)));
    if (status?.statusKey !== "ready_for_billing" && !((status?.statusKey === "invoicing" || (status?.statusKey == null && status?.name === "Invoicing")) && isInvoiceEligibleType(type))
      && !(status?.statusKey == null && ["Ready for Billing", "Ready to invoice"].includes(status?.name ?? "")))
      throw new InvoiceError(409, "JOB_NOT_READY");
    if (!job.customerId) throw new InvoiceError(422, "CUSTOMER_NOT_FOUND");
    // Lock the estimate owner before inspecting accepted versions, including when
    // a newer revision is a draft. CurrentVersionId is not acceptance.
    await tx.select({ id: estimates.id }).from(estimates).where(and(eq(estimates.companyId, companyId),
      eq(estimates.ticketId, ticketId), isNull(estimates.voidedAt))).for("update");
    const accepted = await acceptedJobEstimate(tx, companyId, ticketId);
    const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: "PR", nextValue: 1001 })
      .onConflictDoUpdate({ target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
        set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` } }).returning();
    const version = accepted?.version;
    const labor = version ? frozenInvoiceDiscount(version, "labor") : null;
    const total = version ? frozenInvoiceDiscount(version, "total") : null;
    const [invoice] = await tx.insert(invoices).values({ companyId, customerId: job.customerId, invoicePrefix: "PR",
      invoiceSeq: counter.nextValue, kind: "standalone", title: job.title, createdById: actorId,
      sourceSummary: accepted ? `Estimate ${accepted.estimate.estimateNumber} v${version!.versionNumber}` : `Task · ${job.title}`,
      poNumber: version?.poNumber,
      memo: accepted ? `Per accepted estimate ${accepted.estimate.estimateNumber}, version ${version!.versionNumber} (accepted ${version!.acceptedOn ?? (version!.acceptedAt ? companyToday(version!.acceptedAt) : "unknown")})` : null,
      laborDiscountKind: labor?.kind, laborDiscountValue: labor?.value, laborDiscountLabel: labor?.label,
      totalDiscountKind: total?.kind, totalDiscountValue: total?.value, totalDiscountLabel: total?.label,
    }).returning();
    await mutateDraft(companyId, invoice.id, async ({ tx }) => {
      if (accepted) {
        const rows = await tx.select({ line: estimateLines, section: estimateSections }).from(estimateLines)
          .innerJoin(estimateSections, and(eq(estimateSections.id, estimateLines.sectionId), eq(estimateSections.companyId, companyId)))
          .where(and(eq(estimateLines.companyId, companyId), eq(estimateLines.versionId, version!.id)))
          .orderBy(asc(estimateSections.sortOrder), asc(estimateSections.id), asc(estimateLines.sortOrder), asc(estimateLines.id));
        if (rows.length) await tx.insert(invoiceLines).values(rows.map(({ line, section }, displayOrder) => ({
          companyId, invoiceId: invoice.id, displayOrder, sectionLabel: section.name,
          category: line.umbrellaKey as InvoiceCategory, description: line.name + (line.detail ? ` — ${line.detail}` : ""),
          quantity: line.quantity, unit: line.unit, rateCents: line.unitPriceCents, amountCents: line.extendedCents,
          rateKey: line.rateKey, termId: line.termId, rateSource: "estimate" as const, sourceType: "estimate_line" as const,
          sourceId: line.id, sourceLabel: `${accepted.estimate.estimateNumber} v${version!.versionNumber}`, addedById: actorId,
        })));
      } else {
        const [campaign] = await tx.select().from(campaignItems).where(and(eq(campaignItems.companyId, companyId), eq(campaignItems.ticketId, ticketId)));
        const [quoter] = job.quotedById ? await tx.select({ name: users.name }).from(users).where(eq(users.id, job.quotedById)) : [];
        // Campaign decimal dollars use the same exact decimal extension as prices.
        const campaignCents = campaign?.estimatedAmount != null ? calculateExtendedCents(campaign.estimatedAmount, 100) : null;
        const rate = job.quotedPriceCents ?? campaignCents;
        await tx.insert(invoiceLines).values({ companyId, invoiceId: invoice.id, category: "landscape_labor",
          description: job.title, quantity: rate == null ? null : "1", unit: "lot", rateCents: rate, amountCents: rate,
          rateSource: rate == null ? null : "quoted", sourceType: "ticket", sourceId: ticketId, addedById: actorId,
          sourceLabel: job.quotedPriceCents != null
            ? `Quoted by ${quoter?.name.trim().split(/\s+/)[0] || "Unknown"} · ${job.quotedAt ? companyToday(job.quotedAt) : "unknown"}`
            : campaignCents != null ? "Campaign estimate" : "Source job",
        });
      }
      const expected = version ? version.frozenTotalCents ?? version.frozenSubtotalCents : null;
      if (version && expected == null) throw new InvoiceError(409, "ESTIMATE_TOTAL_UNAVAILABLE");
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: invoice.id, revision: invoice.revision, actorId,
        kind: "job_source_created", detail: { ticketId, ...(accepted ? { acceptedEstimate: { id: accepted.estimate.id,
          number: accepted.estimate.estimateNumber, version: version!.versionNumber, totalCents: expected } } : {}) } });
    }, tx);
    return invoice.id;
  });
  return readInvoice(companyId, id);
}
export async function waitingInvoiceJobs(companyId: string): Promise<WaitingInvoiceJobDto[]> {
  const rows = await db.select({ job: tickets, type: ticketTypes, status: ticketTypeStatuses, customerName: sql<string>`coalesce(c.name,'')` })
    .from(tickets).innerJoin(ticketTypes, and(eq(ticketTypes.id, tickets.ticketTypeId), eq(ticketTypes.companyId, companyId)))
    .innerJoin(ticketTypeStatuses, eq(ticketTypeStatuses.id, tickets.currentStatusId))
    .leftJoin(sql`customers c`, sql`c.id = ${tickets.customerId} AND c.company_id = ${companyId}`)
    .where(and(eq(tickets.companyId, companyId), or(inArray(ticketTypeStatuses.statusKey, ["ready_for_billing", "invoicing"]),
      and(isNull(ticketTypeStatuses.statusKey), inArray(ticketTypeStatuses.name, ["Ready for Billing", "Ready to invoice", "Invoicing"])))));
  const output: WaitingInvoiceJobDto[] = [];
  for (const { job, type, status, customerName } of rows) {
    if (isSeededTicketType(type, "invoice") || !(job.billingBehavior === "invoice_required" || isInvoiceEligibleType(type))) continue;
    if ((status.statusKey === "invoicing" || (status.statusKey == null && status.name === "Invoicing")) && !isInvoiceEligibleType(type)) continue;
    const legacy = await db.select({ id: ticketLinks.id }).from(ticketLinks).where(and(eq(ticketLinks.sourceTicketId, job.id), eq(ticketLinks.linkType, "invoice_for"))).limit(1);
    if (legacy.length || (await jobInvoiceLinks(db, companyId, job.id)).some(i => ["draft", "issued"].includes(i.status))) continue;
    output.push({ id: job.id, title: job.title, customerName, typeName: type.name });
  }
  return output;
}
