import { and, eq, asc, isNull, sql, or, inArray } from "drizzle-orm";
import { tickets, ticketTypes, ticketTypeStatuses, ticketTypeFields, ticketFieldValues, ticketLinks, ticketStatusHistory, ticketNotifications, ticketWorkLines, campaignItems, users,
  estimates, estimateVersions, estimateLines, estimateSections, invoices, invoiceLines, invoiceNumberSequences, invoiceEvents,
  postingType, type PostingKey, type EstimateVersion, type Ticket, type TicketWorkLine } from "@workspace/db";
import { formatInvoiceNumber, type WaitingInvoiceJobDto, type InvoiceCategory } from "@workspace/db/invoice-contracts";
import { basisPointsToPercentString } from "@workspace/db/estimate-math";
import { db, type AppTransaction } from "../db";
import { lockVisitCompany, lockVisitTickets } from "../lib/visitLocks";
import { assertSchedulingGate } from "../lib/schedulingTransition";
import { isInvoiceEligibleType } from "../lib/rfbInvoiceAutoCreate";
import { findSeededStatus, isSeededTicketType } from "../shared/ticketCapabilities";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { isInvoiceCenterEnabled } from "./invoiceFeature";
import { acceptedJobEstimate, invoiceJobIds, jobInvoiceLinks } from "./invoiceJobSources";
import { invoiceOperationLock } from "./invoicePushGuard";
import { mutateDraft } from "./invoices";
import { buildProgressBillInTx } from "./projectBilling";
import { readInvoice } from "./invoiceReads";
import { calculateExtendedCents } from "./estimateMath";
import { invoiceLineAmount } from "./invoiceMath";
import { loadEstimateRateContext, resolveFromRows } from "./estimateRates";
import { reportCategoryLabel } from "@workspace/db/revenue-grid";
import { workLineReportCategories } from "./workLineReportCategories";
import { activePostingKeySet } from "./qboItems";
import { companyToday } from "../lib/companyDay";

const DEFAULT_WORK_LABOR_RATE_KEY = "rate_general_labor";

export function formatRecordedWorkMemo(workCompletedDate: Date | null, summary: string | null): string | null {
  const parts: string[] = [];
  if (workCompletedDate) {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Denver",
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(workCompletedDate);
    parts.push(`Work completed ${formatted}.`);
  }
  const trimmed = summary?.trim();
  if (trimmed) parts.push(trimmed);
  return parts.length ? parts.join("\n\n") : null;
}

function normalizeDecimal2(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{1,10}(?:\.\d{1,2})?$/.test(trimmed)) return trimmed;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return "0.00";
  return num.toFixed(2);
}

/** Posting category for a draft line that has neither an accepted estimate nor recorded work. */
function defaultJobLineCategory(
  ticketType: Parameters<typeof isSeededTicketType>[0],
  activeKeys: ReadonlySet<PostingKey>,
): InvoiceCategory {
  if (isSeededTicketType(ticketType, "project") || isSeededTicketType(ticketType, "estimate_request")) return "landscape_labor";
  return activeKeys.has("maintenance_labor") ? "maintenance_labor" : "landscape_labor";
}

export async function buildRecordedWorkInvoiceLines(
  tx: AppTransaction | typeof db,
  companyId: string,
  job: Pick<Ticket, "id" | "customerId" | "workLaborHours" | "workLaborRateKey">,
  workLines: readonly TicketWorkLine[],
  actorId: string | null,
) {
  const result: Array<typeof invoiceLines.$inferInsert> = [];
  let displayOrder = 0;
  const activeKeys = await activePostingKeySet(companyId, tx);

  if (job.workLaborHours != null && Number(job.workLaborHours) > 0) {
    const rateKey = job.workLaborRateKey?.trim() || DEFAULT_WORK_LABOR_RATE_KEY;
    const rateCtx = job.customerId
      ? await loadEstimateRateContext(companyId, job.customerId, tx)
      : { card: [], terms: [], rates: [] };
    const cardMatch = rateCtx.card.find(r => r.rateKey === rateKey);
    const resolved = resolveFromRows(cardMatch, rateCtx.terms, rateCtx.rates, rateKey);
    const isUnset = resolved.source === "unset" || resolved.rateCents == null;
    const rateCents = isUnset ? null : resolved.rateCents;
    const category: InvoiceCategory = cardMatch?.line === "irrigation"
      ? "irrigation_labor"
      : activeKeys.has("maintenance_labor") ? "maintenance_labor" : "landscape_labor";
    const laborQty = normalizeDecimal2(String(job.workLaborHours));
    result.push({
      companyId,
      invoiceId: "",
      displayOrder: displayOrder++,
      category,
      reportCategory: reportCategoryLabel(category, resolved.label),
      description: resolved.label,
      quantity: laborQty,
      unit: "HR",
      rateCents,
      amountCents: invoiceLineAmount(laborQty, rateCents),
      rateKey,
      termId: isUnset ? null : (resolved.termId ?? null),
      rateSource: isUnset || resolved.source === "unset" ? null : resolved.source,
      resolvedRateCents: rateCents,
      lineType: "labor",
      sourceType: "ticket",
      sourceId: job.id,
      sourceLabel: "Recorded work",
      addedById: actorId,
    });
  }

  const catalogCategory = await workLineReportCategories(tx, companyId, workLines);
  for (const wl of workLines) {
    const qty = normalizeDecimal2(String(wl.quantity));
    let category = wl.category as InvoiceCategory;
    if (wl.lineType === "equipment") {
      const isEquipKey = postingType(wl.category as PostingKey) === "equipment";
      if (isEquipKey && activeKeys.has(wl.category as PostingKey)) {
        category = wl.category as InvoiceCategory;
      } else if (!isEquipKey && activeKeys.has("maintenance_equipment")) {
        category = "maintenance_equipment";
      }
    }
    result.push({
      companyId,
      invoiceId: "",
      displayOrder: displayOrder++,
      category,
      reportCategory: reportCategoryLabel(category, catalogCategory(wl)),
      description: wl.name + (wl.detail ? ` — ${wl.detail}` : ""),
      detail: wl.detail ?? null,
      quantity: qty,
      unit: wl.unit,
      rateCents: wl.unitPriceCents,
      amountCents: invoiceLineAmount(qty, wl.unitPriceCents),
      rateSource: wl.priceSource === "catalog" ? "catalog" : "manual",
      lineType: wl.lineType,
      sourceType: "ticket_work_line",
      sourceId: wl.id,
      sourceLabel: "Recorded work",
      addedById: actorId,
    });
  }

  return result;
}

export function frozenInvoiceDiscount(version: EstimateVersion, kind: "labor" | "total") {
  // Old pre-discount versions never acquire a discount from live settings.
  const amount = kind === "labor" ? version.frozenLaborDiscountCents : version.frozenTotalDiscountCents;
  const setting = kind === "labor" ? version.laborDiscountKind : version.totalDiscountKind;
  const value = kind === "labor" ? version.laborDiscountValue : version.totalDiscountValue;
  const label = (kind === "labor" ? version.laborDiscountLabel : version.totalDiscountLabel) || (kind === "labor" ? "Labor discount" : "Discount");
  return { kind: amount && amount > 0 ? "amount" as const : null, value: amount && amount > 0 ? amount : null,
    label: amount && amount > 0 ? `${label}${setting === "percent" && value != null ? ` (${basisPointsToPercentString(value)}%)` : ""}` : null };
}

/** Returns target legacy Invoice ticket IDs linked from `ticketId` that have not been moved to the Invoice Center. */
export async function findUnmovedLegacyInvoiceTargets(
  tx: AppTransaction | typeof db,
  companyId: string,
  ticketId: string,
  allowLegacyTicketId?: string,
): Promise<string[]> {
  const links = await tx
    .select({ targetTicketId: ticketLinks.targetTicketId })
    .from(ticketLinks)
    .where(and(eq(ticketLinks.sourceTicketId, ticketId), eq(ticketLinks.linkType, "invoice_for")));
  const targetIds = [...new Set(links.map(l => l.targetTicketId))].filter(id => id !== allowLegacyTicketId);
  if (!targetIds.length) return [];
  const movedEvents = await tx
    .select({ legacyTicketId: sql<string>`${invoiceEvents.detail}->>'legacyTicketId'` })
    .from(invoiceEvents)
    .where(and(
      eq(invoiceEvents.companyId, companyId),
      eq(invoiceEvents.kind, "legacy_ticket_moved"),
      inArray(sql`${invoiceEvents.detail}->>'legacyTicketId'`, targetIds),
    ));
  const movedSet = new Set(movedEvents.map(e => e.legacyTicketId).filter(Boolean));
  return targetIds.filter(id => !movedSet.has(id));
}

function parseCurrencyFieldToCents(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
  if (cents <= 0n || cents > 2_147_483_647n) return null;
  return Number(cents);
}

/** Creates or returns the live PR invoice draft for a job inside a caller transaction. */
export async function createDraftFromJobInTx(
  tx: AppTransaction,
  companyId: string,
  ticketId: string,
  actorId: string | null,
  opts?: { locksHeld?: boolean; allowLegacyTicketId?: string },
): Promise<string> {
  if (!opts?.locksHeld) {
    await lockVisitCompany(tx, companyId);
    await invoiceOperationLock(tx, companyId);
    await tx.select({ id: estimates.id }).from(estimates).where(and(eq(estimates.companyId, companyId),
      eq(estimates.ticketId, ticketId), isNull(estimates.voidedAt))).for("update");
    await lockVisitTickets(tx, companyId, [ticketId]);
  }
  const job = requireInvoice((await tx.select().from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.id, ticketId))))[0]);
  const [type] = await tx.select().from(ticketTypes).where(and(eq(ticketTypes.companyId, companyId), eq(ticketTypes.id, job.ticketTypeId)));
  if (isSeededTicketType(type, "invoice") || job.billingBehavior === "no_invoice"
    || !(job.billingBehavior === "invoice_required" || isInvoiceEligibleType(type)))
    throw new InvoiceError(422, "JOB_NOT_BILLABLE");
  const allLinks = await jobInvoiceLinks(tx, companyId, ticketId);
  const liveLinks = allLinks.filter(i => i.status === "draft" || i.status === "issued");
  if (liveLinks.some(i => i.billingStage != null)) {
    const acceptedForProgress = await acceptedJobEstimate(tx, companyId, ticketId);
    if (acceptedForProgress) {
      return buildProgressBillInTx(tx, companyId, actorId, acceptedForProgress.estimate.id, { kind: "remaining" }, { locksHeld: true });
    }
  }
  const previous = liveLinks[0];
  if (previous) return previous.id;
  const unmovedLegacy = await findUnmovedLegacyInvoiceTargets(tx, companyId, ticketId, opts?.allowLegacyTicketId);
  if (unmovedLegacy.length) throw new InvoiceError(409, "LEGACY_INVOICE_EXISTS");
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
  const workLines = accepted ? [] : await tx.select().from(ticketWorkLines)
    .where(and(eq(ticketWorkLines.companyId, companyId), eq(ticketWorkLines.ticketId, ticketId)))
    .orderBy(asc(ticketWorkLines.sortOrder), asc(ticketWorkLines.id));
  const hasRecordedWork = !accepted && ((job.workLaborHours != null && Number(job.workLaborHours) > 0) || workLines.length > 0);
  const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: "PR", nextValue: 1001 })
    .onConflictDoUpdate({ target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
      set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` } }).returning();
  const version = accepted?.version;
  const labor = version ? frozenInvoiceDiscount(version, "labor") : null;
  const total = version ? frozenInvoiceDiscount(version, "total") : null;
  const memo = accepted
    ? `Per accepted estimate ${accepted.estimate.estimateNumber}, version ${version!.versionNumber} (accepted ${version!.acceptedOn ?? (version!.acceptedAt ? companyToday(version!.acceptedAt) : "unknown")})`
    : hasRecordedWork
      ? formatRecordedWorkMemo(job.workCompletedDate, job.workSummaryForCustomer)
      : null;
  const [invoice] = await tx.insert(invoices).values({ companyId, customerId: job.customerId, invoicePrefix: "PR",
    invoiceSeq: counter.nextValue, kind: "standalone", title: job.title, createdById: actorId,
    sourceSummary: accepted ? `Estimate ${accepted.estimate.estimateNumber} v${version!.versionNumber}` : `Task · ${job.title}`,
    poNumber: version?.poNumber,
    memo,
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
        category: line.umbrellaKey as InvoiceCategory, reportCategory: line.reportCategory, description: line.name + (line.detail ? ` — ${line.detail}` : ""),
        quantity: line.quantity, unit: line.unit, rateCents: line.unitPriceCents, amountCents: line.extendedCents,
        rateKey: line.rateKey, termId: line.termId, rateSource: "estimate" as const, sourceType: "estimate_line" as const,
        sourceId: line.id, sourceLabel: `${accepted.estimate.estimateNumber} v${version!.versionNumber}`, addedById: actorId,
      })));
    } else if (hasRecordedWork) {
      const builtLines = await buildRecordedWorkInvoiceLines(tx, companyId, job, workLines, actorId);
      if (builtLines.length) {
        await tx.insert(invoiceLines).values(builtLines.map(l => ({ ...l, invoiceId: invoice.id })));
      }
    } else {
      const [campaign] = await tx.select().from(campaignItems).where(and(eq(campaignItems.companyId, companyId), eq(campaignItems.ticketId, ticketId)));
      const [quoter] = job.quotedById ? await tx.select({ name: users.name }).from(users).where(eq(users.id, job.quotedById)) : [];
      // Campaign decimal dollars use the same exact decimal extension as prices.
      const campaignCents = campaign?.estimatedAmount != null ? calculateExtendedCents(campaign.estimatedAmount, 100) : null;
      const rate = job.quotedPriceCents ?? campaignCents;
      const category = defaultJobLineCategory(type, await activePostingKeySet(companyId, tx));
      await tx.insert(invoiceLines).values({ companyId, invoiceId: invoice.id, category, reportCategory: reportCategoryLabel(category),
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
      kind: "job_source_created", detail: {
        ticketId,
        ...(hasRecordedWork ? { builtFromRecordedWork: true } : {}),
        ...(accepted ? { acceptedEstimate: { id: accepted.estimate.id,
          number: accepted.estimate.estimateNumber, version: version!.versionNumber, totalCents: expected } } : {}),
      } });
  }, tx);
  return invoice.id;
}

/** Exact accepted snapshots, never a recalculation using today's catalog/rates. */
export async function createDraftFromJob(companyId: string, ticketId: string, actorId: string | null) {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const id = await db.transaction(tx => createDraftFromJobInTx(tx, companyId, ticketId, actorId));
  return readInvoice(companyId, id);
}

/** Replaces only ticket-sourced lines (ticket, ticket_work_line) on a draft with the latest recorded work.
 * Manual lines, discounts, and fuel surcharge remain untouched. */
export async function rebuildInvoiceFromWork(companyId: string, actorId: string | null, invoiceId: string) {
  return mutateDraft(companyId, invoiceId, async ({ tx, invoice }) => {
    const jobIds = await invoiceJobIds(tx, companyId, invoiceId);
    if (!jobIds.length) throw new InvoiceError(409, "TICKET_SOURCE_REQUIRED");
    const ticketId = jobIds[0];
    const accepted = await acceptedJobEstimate(tx, companyId, ticketId);
    if (accepted) throw new InvoiceError(409, "ACCEPTED_ESTIMATE_LOCKED");
    const job = requireInvoice((await tx.select().from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.id, ticketId))))[0]);
    const workLines = await tx.select().from(ticketWorkLines)
      .where(and(eq(ticketWorkLines.companyId, companyId), eq(ticketWorkLines.ticketId, ticketId)))
      .orderBy(asc(ticketWorkLines.sortOrder), asc(ticketWorkLines.id));
    const builtLines = await buildRecordedWorkInvoiceLines(tx, companyId, job, workLines, actorId);
    // Remove only lines sourced from this ticket.
    await tx.delete(invoiceLines).where(and(
      eq(invoiceLines.companyId, companyId),
      eq(invoiceLines.invoiceId, invoiceId),
      inArray(invoiceLines.sourceType, ["ticket", "ticket_work_line"]),
    ));
    // Shift remaining manual/other lines after the rebuilt ticket-sourced lines.
    const remaining = await tx.select({ id: invoiceLines.id }).from(invoiceLines)
      .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)))
      .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.createdAt), asc(invoiceLines.id));
    if (remaining.length) {
      const offset = builtLines.length;
      const cases = sql.join(remaining.map((r, i) => sql`WHEN ${r.id} THEN ${offset + i}::integer`), sql` `);
      await tx.update(invoiceLines)
        .set({ displayOrder: sql`CASE ${invoiceLines.id} ${cases} END`, updatedAt: new Date() })
        .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)));
    }
    if (builtLines.length) {
      await tx.insert(invoiceLines).values(builtLines.map(l => ({ ...l, invoiceId })));
    }
    await tx.insert(invoiceEvents).values({
      companyId,
      invoiceId,
      revision: invoice.revision,
      actorId,
      kind: "work_lines_rebuilt",
      detail: { ticketId, lineCount: builtLines.length },
    });
  });
}
export async function waitingInvoiceJobs(companyId: string): Promise<WaitingInvoiceJobDto[]> {
  const rows = await db.select({ job: tickets, type: ticketTypes, customerName: sql<string>`coalesce(c.name,'')` })
    .from(tickets).innerJoin(ticketTypes, and(eq(ticketTypes.id, tickets.ticketTypeId), eq(ticketTypes.companyId, companyId)))
    .innerJoin(ticketTypeStatuses, eq(ticketTypeStatuses.id, tickets.currentStatusId))
    .leftJoin(sql`customers c`, sql`c.id = ${tickets.customerId} AND c.company_id = ${companyId}`)
    .where(and(eq(tickets.companyId, companyId), or(eq(ticketTypeStatuses.statusKey, "ready_for_billing"),
      and(isNull(ticketTypeStatuses.statusKey), inArray(ticketTypeStatuses.name, ["Ready for Billing", "Ready to invoice"])))));
  const output: WaitingInvoiceJobDto[] = [];
  for (const { job, type, customerName } of rows) {
    if (isSeededTicketType(type, "invoice") || job.billingBehavior === "no_invoice"
      || !(job.billingBehavior === "invoice_required" || isInvoiceEligibleType(type))) continue;
    const unmovedLegacy = await findUnmovedLegacyInvoiceTargets(db, companyId, job.id);
    if (unmovedLegacy.length || (await jobInvoiceLinks(db, companyId, job.id)).some(i => ["draft", "issued"].includes(i.status))) continue;
    output.push({ id: job.id, title: job.title, customerName, typeName: type.name });
  }
  return output;
}

/** Atomically moves an open legacy Invoice-type ticket into the Invoice Center as a PR draft. */
export async function moveLegacyInvoiceTicket(
  companyId: string,
  actorId: string,
  legacyTicketId: string,
) {
  if (!await isInvoiceCenterEnabled(companyId)) {
    throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  }
  const outcome = await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    const parentLinks = await tx
      .select({ sourceTicketId: ticketLinks.sourceTicketId })
      .from(ticketLinks)
      .innerJoin(tickets, and(eq(tickets.id, ticketLinks.sourceTicketId), eq(tickets.companyId, companyId)))
      .where(and(eq(ticketLinks.targetTicketId, legacyTicketId), eq(ticketLinks.linkType, "invoice_for")));
    const parentTicketIdFromLink = parentLinks[0]?.sourceTicketId ?? null;
    const lockIds = parentTicketIdFromLink ? [legacyTicketId, parentTicketIdFromLink] : [legacyTicketId];
    const lockedTickets = await lockVisitTickets(tx, companyId, lockIds);
    const legacyTicket = lockedTickets.find(t => t.id === legacyTicketId);
    if (!legacyTicket) throw new InvoiceError(404, "TICKET_NOT_FOUND");

    const [legacyType] = await tx
      .select()
      .from(ticketTypes)
      .where(and(eq(ticketTypes.id, legacyTicket.ticketTypeId), eq(ticketTypes.companyId, companyId)));
    if (!isSeededTicketType(legacyType, "invoice")) {
      throw new InvoiceError(422, "NOT_LEGACY_INVOICE_TICKET");
    }

    const legacyStatuses = await tx
      .select()
      .from(ticketTypeStatuses)
      .where(eq(ticketTypeStatuses.ticketTypeId, legacyTicket.ticketTypeId));
    const currentLegacyStatus = legacyStatuses.find(s => s.id === legacyTicket.currentStatusId);
    if (currentLegacyStatus?.isFinal === "true" || legacyTicket.completedAt != null) {
      throw new InvoiceError(409, "LEGACY_INVOICE_ALREADY_FINAL");
    }
    const invoicedStatus = findSeededStatus(legacyStatuses, "invoiced")
      ?? legacyStatuses.find(s => s.isFinal === "true");
    if (!invoicedStatus) {
      throw new InvoiceError(409, "INVOICED_STATUS_MISSING");
    }

    const parentTicket = parentTicketIdFromLink
      ? lockedTickets.find(t => t.id === parentTicketIdFromLink) ?? null
      : null;

    let invoiceId: string;
    if (parentTicket) {
      const existingLive = (await jobInvoiceLinks(tx, companyId, parentTicket.id))
        .find(i => i.status === "draft" || i.status === "issued");
      if (existingLive) {
        throw new InvoiceError(409, "PARENT_HAS_LIVE_INVOICE");
      }

      const [parentType] = await tx
        .select()
        .from(ticketTypes)
        .where(and(eq(ticketTypes.id, parentTicket.ticketTypeId), eq(ticketTypes.companyId, companyId)));
      const parentStatuses = await tx
        .select()
        .from(ticketTypeStatuses)
        .where(eq(ticketTypeStatuses.ticketTypeId, parentTicket.ticketTypeId));
      const parentCurrentStatus = parentStatuses.find(s => s.id === parentTicket.currentStatusId);
      const parentReadyStatus = findSeededStatus(parentStatuses, "ready_for_billing")
        ?? parentStatuses.find(s => ["Ready for Billing", "Ready to invoice"].includes(s.name));
      const parentAlreadyReady = parentCurrentStatus?.statusKey === "ready_for_billing"
        || (parentCurrentStatus?.statusKey == null && ["Ready for Billing", "Ready to invoice"].includes(parentCurrentStatus?.name ?? ""))
        || ((parentCurrentStatus?.statusKey === "invoicing" || (parentCurrentStatus?.statusKey == null && parentCurrentStatus?.name === "Invoicing"))
          && isInvoiceEligibleType(parentType) && parentCurrentStatus?.isFinal !== "true");

      if (!parentAlreadyReady && parentReadyStatus && parentCurrentStatus?.isFinal !== "true") {
        await assertSchedulingGate(tx, parentTicket, parentType, parentStatuses, parentReadyStatus.id);
        const moveParentAt = new Date();
        await tx
          .update(tickets)
          .set({ currentStatusId: parentReadyStatus.id, updatedAt: moveParentAt })
          .where(and(eq(tickets.id, parentTicket.id), eq(tickets.companyId, companyId)));
        await tx.insert(ticketStatusHistory).values({
          ticketId: parentTicket.id,
          fromStatusId: parentTicket.currentStatusId,
          toStatusId: parentReadyStatus.id,
          changedById: actorId,
          notes: "Moved to Ready to invoice: legacy invoice moved to Invoice Center",
          createdAt: moveParentAt,
        });
      }

      invoiceId = await createDraftFromJobInTx(tx, companyId, parentTicket.id, actorId, {
        locksHeld: true,
        allowLegacyTicketId: legacyTicket.id,
      });
    } else {
      if (!legacyTicket.customerId) throw new InvoiceError(422, "CUSTOMER_NOT_FOUND");
      const legacyFields = await tx
        .select()
        .from(ticketTypeFields)
        .where(eq(ticketTypeFields.ticketTypeId, legacyTicket.ticketTypeId));
      const amountField = legacyFields.find(f => f.fieldKey === "invoice_amount")
        ?? legacyFields.find(f => f.fieldLabel.trim().toLowerCase() === "invoice amount");
      let amountCents: number | null = null;
      if (amountField) {
        const [fv] = await tx
          .select({ value: ticketFieldValues.value })
          .from(ticketFieldValues)
          .where(and(eq(ticketFieldValues.ticketId, legacyTicket.id), eq(ticketFieldValues.fieldId, amountField.id)));
        amountCents = parseCurrencyFieldToCents(fv?.value);
      }

      const [counter] = await tx.insert(invoiceNumberSequences).values({ companyId, prefix: "PR", nextValue: 1001 })
        .onConflictDoUpdate({
          target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
          set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` },
        }).returning();
      const [created] = await tx.insert(invoices).values({
        companyId,
        customerId: legacyTicket.customerId,
        invoicePrefix: "PR",
        invoiceSeq: counter.nextValue,
        kind: "standalone",
        title: legacyTicket.title,
        createdById: actorId,
        sourceSummary: `Legacy invoice · ${legacyTicket.title}`,
        memo: legacyTicket.description?.trim() ? legacyTicket.description.trim() : null,
      }).returning();
      const category = defaultJobLineCategory(legacyType, await activePostingKeySet(companyId, tx));
      await mutateDraft(companyId, created.id, async ({ tx: draftTx }) => {
        await draftTx.insert(invoiceLines).values({
          companyId,
          invoiceId: created.id,
          displayOrder: 0,
          category,
          reportCategory: reportCategoryLabel(category),
          description: legacyTicket.title,
          quantity: amountCents == null ? null : "1",
          unit: "lot",
          rateCents: amountCents,
          amountCents,
          rateSource: amountCents == null ? null : "manual",
          sourceType: "manual",
          sourceId: null,
          addedById: actorId,
        });
      }, tx);
      invoiceId = created.id;
    }

    const [createdInv] = await tx
      .select({
        id: invoices.id,
        invoicePrefix: invoices.invoicePrefix,
        invoiceSeq: invoices.invoiceSeq,
        revision: invoices.revision,
      })
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
    const prNumber = formatInvoiceNumber(createdInv.invoicePrefix, createdInv.invoiceSeq);

    const now = new Date();
    await tx
      .update(tickets)
      .set({
        currentStatusId: invoicedStatus.id,
        completedAt: now,
        invoiceNumber: prNumber,
        updatedAt: now,
      })
      .where(and(eq(tickets.id, legacyTicket.id), eq(tickets.companyId, companyId)));

    const legacyFieldsForNumber = await tx
      .select()
      .from(ticketTypeFields)
      .where(eq(ticketTypeFields.ticketTypeId, legacyTicket.ticketTypeId));
    const invoiceNumberField = legacyFieldsForNumber.find(f => f.fieldKey === "invoice_number")
      ?? legacyFieldsForNumber.find(f => f.fieldKey === "qb_invoice_number")
      ?? legacyFieldsForNumber.find(f => f.fieldLabel.trim().toLowerCase() === "invoice number");
    if (invoiceNumberField) {
      await tx
        .insert(ticketFieldValues)
        .values({
          ticketId: legacyTicket.id,
          fieldId: invoiceNumberField.id,
          value: prNumber,
          capturedById: actorId,
        })
        .onConflictDoUpdate({
          target: [ticketFieldValues.ticketId, ticketFieldValues.fieldId],
          set: { value: prNumber, capturedById: actorId, capturedAt: now },
        });
    }

    await tx.insert(ticketStatusHistory).values({
      ticketId: legacyTicket.id,
      fromStatusId: legacyTicket.currentStatusId,
      toStatusId: invoicedStatus.id,
      changedById: actorId,
      notes: `Moved to Invoice Center as ${prNumber}`,
      createdAt: now,
    });

    await tx
      .update(ticketNotifications)
      .set({ isRead: true })
      .where(and(
        eq(ticketNotifications.ticketId, legacyTicket.id),
        eq(ticketNotifications.isRead, false),
        inArray(ticketNotifications.type, ["overdue", "due_today", "due_tomorrow"]),
      ));

    await tx.insert(invoiceEvents).values({
      companyId,
      invoiceId: createdInv.id,
      revision: createdInv.revision,
      actorId,
      kind: "legacy_ticket_moved",
      detail: {
        legacyTicketId: legacyTicket.id,
        parentTicketId: parentTicket?.id ?? null,
      },
    });

    return {
      invoiceId: createdInv.id,
      invoiceNumber: prNumber,
      legacyTicketId: legacyTicket.id,
      parentTicketId: parentTicket?.id ?? null,
    };
  });

  const invoice = await readInvoice(companyId, outcome.invoiceId);
  return {
    invoice,
    invoiceNumber: outcome.invoiceNumber,
    legacyTicketId: outcome.legacyTicketId,
    parentTicketId: outcome.parentTicketId,
  };
}
