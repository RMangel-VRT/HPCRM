import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  crews,
  customers,
  estimateLines,
  estimates,
  estimateSections,
  estimateVersions,
  invoiceEvents,
  invoiceLines,
  invoiceNumberSequences,
  invoices,
  projectLineProgress,
  projectProgressUpdates,
  tickets,
  ticketTypeStatuses,
  users,
  visits,
  type EstimateVersion,
  type Invoice,
} from "@workspace/db";
import {
  formatInvoiceNumber,
  progressBillInputSchema,
  progressDepositInputSchema,
  type InvoiceBillingStage,
  type InvoiceCategory,
  type ProgressBillInput,
  type ProgressDepositInput,
  type ProjectInProgressItemDto,
  type ProjectLedgerCellDto,
  type ProjectLedgerDto,
  type ProjectLedgerExtraLineDto,
  type ProjectLedgerInvoiceDto,
  type ProjectLedgerLineDto,
  type ProjectCountsDto,
  type ProjectListDto,
  type ProjectListItemDto,
  type ProjectListTotalsDto,
  type ProjectProgressDto,
  type ProjectProgressHistoryEntryDto,
  type ProjectStep,
  type RecordProjectProgressInput,
  recordProjectProgressInputSchema,
} from "@workspace/db/invoice-contracts";
import { versionDiscountShares, versionDiscounts, type VersionDiscounts } from "@workspace/db/estimate-math";
import { db, type AppTransaction } from "../db";
import { addCalendarDays, companyToday } from "../lib/companyDay";
import { lockVisitCompany, lockVisitTickets } from "../lib/visitLocks";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { isInvoiceCenterEnabled } from "./invoiceFeature";
import { frozenInvoiceDiscount } from "./invoiceFeeders";
import { acceptedJobEstimate } from "./invoiceJobSources";
import { invoiceOperationLock } from "./invoicePushGuard";
import { currentInvoiceRow, readInvoice } from "./invoiceReads";
import { mutateDraft } from "./invoices";

type Reader = AppTransaction | typeof db;

const CLOSED_STATUS_KEYS = new Set(["cancelled", "canceled", "closed_lost", "lost"]);
const CLOSED_STATUS_NAMES = new Set(["done", "cancelled", "canceled", "lost", "closed lost"]);

function effectiveVersionDiscounts(version: EstimateVersion): VersionDiscounts {
  const base = versionDiscounts(version);
  return {
    labor: base.labor ?? ((version.frozenLaborDiscountCents ?? 0) > 0
      ? { kind: "amount", value: version.frozenLaborDiscountCents! } : null),
    total: base.total ?? ((version.frozenTotalDiscountCents ?? 0) > 0
      ? { kind: "amount", value: version.frozenTotalDiscountCents! } : null),
  };
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function formatFraction6(value: number): string {
  const clamped = Math.max(0.000001, Math.min(1, value));
  return clamped.toFixed(6);
}

function formatDoneToDate6(value: number): string {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped.toFixed(6);
}

function resolveForwardLineId(
  sourceId: string,
  forwardMap: Map<string, string>,
  acceptedLineIds: Set<string>,
): { targetId: string; removed: boolean } {
  let cur = sourceId;
  const seen = new Set<string>();
  while (!acceptedLineIds.has(cur) && forwardMap.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    cur = forwardMap.get(cur)!;
  }
  return { targetId: cur, removed: !acceptedLineIds.has(cur) };
}

/** Read-only project ledger for an accepted estimate. Never writes. */
export async function projectLedger(
  tx: Reader,
  companyId: string,
  estimateId: string,
  opts?: { today?: string },
): Promise<ProjectLedgerDto> {
  const estimate = requireInvoice(
    (await tx.select().from(estimates).where(and(eq(estimates.companyId, companyId), eq(estimates.id, estimateId))))[0],
  );
  const versions = await tx
    .select()
    .from(estimateVersions)
    .where(and(eq(estimateVersions.companyId, companyId), eq(estimateVersions.estimateId, estimateId)))
    .orderBy(asc(estimateVersions.versionNumber), asc(estimateVersions.id));

  const accepted = !estimate.voidedAt ? versions.find(v => v.status === "accepted") : undefined;
  if (!accepted) throw new InvoiceError(404, "NO_ACCEPTED_ESTIMATE");

  const versionIds = versions.map(v => v.id);
  const allEstimateLineRows = versionIds.length
    ? await tx
      .select({
        id: estimateLines.id,
        versionId: estimateLines.versionId,
        sectionId: estimateLines.sectionId,
        sectionName: estimateSections.name,
        sectionOrder: estimateSections.sortOrder,
        name: estimateLines.name,
        unit: estimateLines.unit,
        quantity: estimateLines.quantity,
        unitPriceCents: estimateLines.unitPriceCents,
        extendedCents: estimateLines.extendedCents,
        lineType: estimateLines.lineType,
        sortOrder: estimateLines.sortOrder,
      })
      .from(estimateLines)
      .innerJoin(
        estimateSections,
        and(eq(estimateSections.id, estimateLines.sectionId), eq(estimateSections.companyId, companyId)),
      )
      .where(and(eq(estimateLines.companyId, companyId), inArray(estimateLines.versionId, versionIds)))
      .orderBy(
        asc(estimateSections.sortOrder),
        asc(estimateSections.id),
        asc(estimateLines.sortOrder),
        asc(estimateLines.id),
      )
    : [];

  const allEstimateLineById = new Map(allEstimateLineRows.map(r => [r.id, r]));
  const acceptedRows = allEstimateLineRows.filter(r => r.versionId === accepted.id);
  const acceptedLineIds = new Set(acceptedRows.map(r => r.id));

  // Build forward revision map across all versions (old line id → new line id).
  const forwardMap = new Map<string, string>();
  for (const v of versions) {
    const lineMap = v.revisionIdMap?.lines;
    if (!lineMap) continue;
    for (const [oldId, newId] of Object.entries(lineMap)) {
      if (oldId && newId) forwardMap.set(oldId, newId);
    }
  }

  // Discover all invoices tied to this estimate (same discovery as estimateInvoiceAccounting + progress_estimate_id).
  const allEstLineIds = allEstimateLineRows.map(r => r.id);
  const sourced = allEstLineIds.length
    ? await tx
      .select({ invoiceId: invoiceLines.invoiceId })
      .from(invoiceLines)
      .where(and(
        eq(invoiceLines.companyId, companyId),
        eq(invoiceLines.sourceType, "estimate_line"),
        inArray(invoiceLines.sourceId, allEstLineIds),
      ))
    : [];
  const snapshots = await tx
    .select({ invoiceId: invoiceEvents.invoiceId })
    .from(invoiceEvents)
    .where(and(
      eq(invoiceEvents.companyId, companyId),
      eq(invoiceEvents.kind, "job_source_created"),
      sql`${invoiceEvents.detail}->'acceptedEstimate'->>'id' = ${estimateId}`,
    ));
  const tagged = await tx
    .select({ invoiceId: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.progressEstimateId, estimateId)));

  const candidateIds = [...new Set([
    ...sourced.map(r => r.invoiceId),
    ...snapshots.map(r => r.invoiceId),
    ...tagged.map(r => r.invoiceId),
  ])];

  const liveInvoices: Invoice[] = candidateIds.length
    ? await tx
      .select()
      .from(invoices)
      .where(and(
        eq(invoices.companyId, companyId),
        inArray(invoices.id, candidateIds),
        currentInvoiceRow(),
        inArray(invoices.status, ["draft", "issued"]),
      ))
      .orderBy(asc(invoices.invoiceSeq), asc(invoices.revision), asc(invoices.id))
    : [];

  const liveInvoiceIds = liveInvoices.map(i => i.id);
  const liveInvoiceById = new Map(liveInvoices.map(i => [i.id, i]));
  const liveLines = liveInvoiceIds.length
    ? await tx
      .select()
      .from(invoiceLines)
      .where(and(
        eq(invoiceLines.companyId, companyId),
        inArray(invoiceLines.invoiceId, liveInvoiceIds),
        eq(invoiceLines.live, true),
      ))
      .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.createdAt), asc(invoiceLines.id))
    : [];

  // Compute exact per-line discount shares for the accepted version.
  const shares = versionDiscountShares(acceptedRows, effectiveVersionDiscounts(accepted));
  const acceptedLineDtos: ProjectLedgerLineDto[] = acceptedRows.map((row, idx) => ({
    id: row.id,
    sectionId: row.sectionId,
    section: row.sectionName,
    name: row.name,
    unit: row.unit,
    quantity: row.quantity,
    rateCents: row.unitPriceCents,
    amountCents: row.extendedCents,
    lineType: row.lineType,
    laborDiscountShareCents: shares.laborShares[idx] ?? 0,
    totalDiscountShareCents: shares.totalShares[idx] ?? 0,
    billedCents: 0,
    draftCents: 0,
    leftCents: row.extendedCents,
    doneToDate: 0,
    removed: false,
    overBilled: false,
    cells: {},
    completeToDate: 0,
    valueCompleteCents: 0,
  }));
  const lineDtoById = new Map(acceptedLineDtos.map(l => [l.id, l]));
  // Per accepted line: every live estimate-sourced invoice line, so progress history can
  // read billed done-to-date as it stood when each progress record was made.
  const billedEntriesByLine = new Map<string, BilledEntry[]>();
  const removedLineDtos = new Map<string, ProjectLedgerLineDto>();
  const extras: ProjectLedgerExtraLineDto[] = [];

  // Track per-invoice estimate gross and per-line discount sums.
  const invEstimateGross = new Map<string, number>();
  const invLineLaborDisc = new Map<string, number>();
  const invLineTotalDisc = new Map<string, number>();
  const invHasStoredLineDisc = new Map<string, boolean>();
  for (const inv of liveInvoices) {
    invEstimateGross.set(inv.id, 0);
    invLineLaborDisc.set(inv.id, 0);
    invLineTotalDisc.set(inv.id, 0);
    invHasStoredLineDisc.set(inv.id, false);
  }

  for (const line of liveLines) {
    const inv = liveInvoiceById.get(line.invoiceId);
    if (!inv) continue;
    const isEstimateSourced = line.sourceType === "estimate_line" && line.sourceId != null && allEstimateLineById.has(line.sourceId);
    if (!isEstimateSourced) {
      extras.push({
        id: line.id,
        invoiceId: inv.id,
        invoiceNumber: formatInvoiceNumber(inv.invoicePrefix, inv.invoiceSeq),
        sectionLabel: line.sectionLabel ?? null,
        category: line.category,
        description: line.description,
        unit: line.unit,
        quantity: line.quantity,
        rateCents: line.rateCents,
        amountCents: line.amountCents ?? 0,
        label: "Extra (not on estimate)",
      });
      continue;
    }

    const amountCents = line.amountCents ?? 0;
    const laborDisc = line.progressLaborDiscountCents ?? 0;
    const totalDisc = line.progressTotalDiscountCents ?? 0;
    invEstimateGross.set(inv.id, (invEstimateGross.get(inv.id) ?? 0) + amountCents);
    invLineLaborDisc.set(inv.id, (invLineLaborDisc.get(inv.id) ?? 0) + laborDisc);
    invLineTotalDisc.set(inv.id, (invLineTotalDisc.get(inv.id) ?? 0) + totalDisc);
    if (line.progressLaborDiscountCents != null || line.progressTotalDiscountCents != null) {
      invHasStoredLineDisc.set(inv.id, true);
    }

    const { targetId, removed } = resolveForwardLineId(line.sourceId!, forwardMap, acceptedLineIds);
    let targetDto = lineDtoById.get(targetId);
    if (removed && !targetDto) {
      targetDto = removedLineDtos.get(targetId);
      if (!targetDto) {
        const hist = allEstimateLineById.get(line.sourceId!)!;
        targetDto = {
          id: targetId,
          sectionId: hist.sectionId,
          section: hist.sectionName,
          name: hist.name,
          unit: hist.unit,
          quantity: hist.quantity,
          rateCents: hist.unitPriceCents,
          amountCents: 0,
          lineType: hist.lineType,
          laborDiscountShareCents: 0,
          totalDiscountShareCents: 0,
          billedCents: 0,
          draftCents: 0,
          leftCents: 0,
          doneToDate: 1,
          removed: true,
          overBilled: false,
          cells: {},
          completeToDate: 1,
          valueCompleteCents: 0,
        };
        removedLineDtos.set(targetId, targetDto);
      }
    }
    if (!targetDto) continue;

    if (inv.status === "issued") targetDto.billedCents += amountCents;
    else targetDto.draftCents += amountCents;

    if (!removed) {
      const entries = billedEntriesByLine.get(targetId) ?? [];
      entries.push({
        at: line.createdAt,
        amountCents,
        doneToDate: line.progressDoneToDate != null ? Number(line.progressDoneToDate) : null,
        deposit: inv.billingStage === "deposit",
      });
      billedEntriesByLine.set(targetId, entries);
    }

    const fraction = line.progressFraction != null
      ? Number(line.progressFraction)
      : targetDto.amountCents > 0
        ? round6(amountCents / targetDto.amountCents)
        : null;
    const doneToDate = line.progressDoneToDate != null ? Number(line.progressDoneToDate) : null;

    // Accumulate cell (in case multiple historical lines map to the same target on one invoice).
    const existingCell: ProjectLedgerCellDto | undefined = targetDto.cells[inv.id];
    if (existingCell) {
      existingCell.amountCents += amountCents;
      existingCell.fraction = existingCell.fraction != null && fraction != null
        ? round6(existingCell.fraction + fraction)
        : existingCell.fraction ?? fraction;
      existingCell.doneToDate = doneToDate != null
        ? Math.max(existingCell.doneToDate ?? 0, doneToDate)
        : existingCell.doneToDate;
      existingCell.laborDiscountCents += laborDisc;
      existingCell.totalDiscountCents += totalDisc;
    } else {
      targetDto.cells[inv.id] = {
        invoiceId: inv.id,
        amountCents,
        fraction,
        doneToDate,
        laborDiscountCents: laborDisc,
        totalDiscountCents: totalDisc,
      };
    }

    // Track highest done-to-date across non-deposit live lines.
    if (inv.billingStage !== "deposit" && doneToDate != null) {
      targetDto.doneToDate = Math.max(targetDto.doneToDate, doneToDate);
    }
  }

  // Finalize per-line leftCents, doneToDate, and overBilled flags.
  const allLines: ProjectLedgerLineDto[] = [...acceptedLineDtos, ...removedLineDtos.values()];
  for (const row of allLines) {
    row.leftCents = row.amountCents - row.billedCents - row.draftCents;
    if (row.removed) {
      row.overBilled = (row.billedCents + row.draftCents) > 0;
      row.doneToDate = 1;
    } else {
      row.overBilled = (row.billedCents + row.draftCents) > row.amountCents;
      if (row.amountCents > 0 && row.billedCents + row.draftCents >= row.amountCents) {
        row.doneToDate = 1;
      }
    }
  }

  // Build per-invoice summaries and after-discount totals.
  let billedNetCents = 0;
  let draftNetCents = 0;
  let paidNetCents = 0;
  const invoiceDtos: ProjectLedgerInvoiceDto[] = liveInvoices.map(inv => {
    const gross = invEstimateGross.get(inv.id) ?? 0;
    const hasLineDisc = invHasStoredLineDisc.get(inv.id) ?? false;
    const estLaborDisc = hasLineDisc ? (invLineLaborDisc.get(inv.id) ?? 0) : inv.laborDiscountCents;
    const estTotalDisc = hasLineDisc ? (invLineTotalDisc.get(inv.id) ?? 0) : inv.totalDiscountCents;
    const estNet = Math.max(0, gross - estLaborDisc - estTotalDisc);

    if (inv.status === "issued") {
      billedNetCents += estNet;
      if (inv.paymentState === "paid") {
        paidNetCents += estNet;
      } else if (inv.paymentState === "partial" && inv.totalCents != null && inv.balanceCents != null) {
        paidNetCents += Math.max(0, Math.min(estNet, inv.totalCents - inv.balanceCents));
      }
    } else {
      draftNetCents += estNet;
    }

    return {
      id: inv.id,
      number: formatInvoiceNumber(inv.invoicePrefix, inv.invoiceSeq),
      title: inv.title,
      stage: inv.billingStage ?? "final",
      rawBillingStage: inv.billingStage ?? null,
      status: inv.status as "draft" | "issued",
      deliveryState: inv.deliveryState,
      paymentState: inv.paymentState,
      invoiceDate: inv.txnDate,
      paidAt: inv.paidAt ? inv.paidAt.toISOString() : null,
      pdfObjectKey: inv.pdfObjectKey ?? null,
      estimateGrossCents: gross,
      laborDiscountCents: inv.laborDiscountCents,
      totalDiscountCents: inv.totalDiscountCents,
      totalCents: inv.preTaxTotalCents,
      estimateNetCents: estNet,
    };
  });

  const grossCents = accepted.frozenSubtotalCents ?? shares.subtotalCents;
  const laborDiscountCents = accepted.frozenLaborDiscountCents ?? shares.laborDiscountCents;
  const totalDiscountCents = accepted.frozenTotalDiscountCents ?? shares.totalDiscountCents;
  const netCents = accepted.frozenTotalCents ?? accepted.frozenSubtotalCents ?? shares.totalCents;
  const leftToBillCents = netCents - billedNetCents - draftNetCents;

  const totals = {
    estimateNetCents: netCents,
    billedCents: billedNetCents,
    paidCents: paidNetCents,
    draftCents: draftNetCents,
    leftToBillCents,
  };
  const progress = await projectProgress(
    tx, companyId, estimate, acceptedLineDtos, forwardMap, acceptedLineIds, billedEntriesByLine, totals, opts?.today,
  );

  return {
    estimate: {
      estimateId: estimate.id,
      estimateNumber: estimate.estimateNumber,
      title: estimate.title,
      ticketId: estimate.ticketId,
      versionId: accepted.id,
      versionNumber: accepted.versionNumber,
      grossCents,
      laborDiscountCents,
      totalDiscountCents,
      netCents,
    },
    hasProgressInvoices: liveInvoices.some(i => i.billingStage != null),
    depositPaid: liveInvoices.some(i => i.status === "issued" && i.billingStage === "deposit" && i.paymentState === "paid"),
    invoices: invoiceDtos,
    lines: allLines,
    extras,
    totals,
    progress,
  };
}

const FINISHED_WORK_STATUS_KEYS = new Set(["work_completed", "ready_for_billing"]);

type BilledEntry = { at: Date; amountCents: number; doneToDate: number | null; deposit: boolean };

/** Billed done-to-date of a line counting only invoice lines that existed at `at` (same rules as the ledger). */
function billedDoneToDateAt(line: ProjectLedgerLineDto, entries: BilledEntry[] | undefined, at: Date): number {
  let done = 0;
  let billed = 0;
  for (const entry of entries ?? []) {
    if (entry.at.getTime() > at.getTime()) continue;
    billed += entry.amountCents;
    if (!entry.deposit && entry.doneToDate != null) done = Math.max(done, entry.doneToDate);
  }
  return line.amountCents > 0 && billed >= line.amountCents ? 1 : done;
}
const PROGRESS_HISTORY_LIMIT = 20;

/** PC1 "The numbers": step from the project figures, first match wins. */
export function projectStep(input: {
  valueCents: number;
  workCompleteCents: number;
  needsBillingCents: number;
  draftCents: number;
  paidCents: number;
  leftToBillCents: number;
  hasNextVisit: boolean;
}): ProjectStep {
  if (input.leftToBillCents <= 0 && input.draftCents === 0 && input.paidCents >= input.valueCents) return "closed";
  if (input.needsBillingCents > 0 || input.workCompleteCents >= input.valueCents) return "needs_billing";
  if (input.workCompleteCents > 0) return "in_progress";
  return input.hasNextVisit ? "scheduled" : "ready_to_schedule";
}

/**
 * Reads progress records, maps them forward to the accepted version and fills each
 * accepted line's completeToDate / valueCompleteCents. Read-only.
 */
async function projectProgress(
  tx: Reader,
  companyId: string,
  estimate: typeof estimates.$inferSelect,
  acceptedLines: ProjectLedgerLineDto[],
  forwardMap: Map<string, string>,
  acceptedLineIds: Set<string>,
  billedEntriesByLine: Map<string, BilledEntry[]>,
  totals: ProjectLedgerDto["totals"],
  today = companyToday(),
): Promise<ProjectProgressDto> {
  // Newest first: recorded_at DESC, then id DESC. The array index is the recency rank.
  const updates = await tx
    .select({
      id: projectProgressUpdates.id,
      source: projectProgressUpdates.source,
      note: projectProgressUpdates.note,
      recordedAt: projectProgressUpdates.recordedAt,
      byName: users.name,
      invoicePrefix: invoices.invoicePrefix,
      invoiceSeq: invoices.invoiceSeq,
    })
    .from(projectProgressUpdates)
    .leftJoin(users, eq(users.id, projectProgressUpdates.recordedById))
    .leftJoin(invoices, and(eq(invoices.id, projectProgressUpdates.invoiceId), eq(invoices.companyId, companyId)))
    .where(and(eq(projectProgressUpdates.companyId, companyId), eq(projectProgressUpdates.estimateId, estimate.id)))
    .orderBy(desc(projectProgressUpdates.recordedAt), desc(projectProgressUpdates.id));
  const rankByUpdateId = new Map(updates.map((u, rank) => [u.id, rank]));
  const lineRows = updates.length
    ? await tx
      .select({
        updateId: projectLineProgress.updateId,
        estimateLineId: projectLineProgress.estimateLineId,
        completeFraction: projectLineProgress.completeFraction,
      })
      .from(projectLineProgress)
      .where(and(
        eq(projectLineProgress.companyId, companyId),
        inArray(projectLineProgress.updateId, updates.map(u => u.id)),
      ))
    : [];

  // Per accepted line: recorded values sorted newest first.
  const recordsByLine = new Map<string, Array<{ rank: number; fraction: number }>>();
  for (const row of lineRows) {
    const { targetId, removed } = resolveForwardLineId(row.estimateLineId, forwardMap, acceptedLineIds);
    if (removed) continue;
    const list = recordsByLine.get(targetId) ?? [];
    list.push({ rank: rankByUpdateId.get(row.updateId)!, fraction: Number(row.completeFraction) });
    recordsByLine.set(targetId, list);
  }
  for (const list of recordsByLine.values()) list.sort((a, b) => a.rank - b.rank || b.fraction - a.fraction);

  // Projects that never use progressive billing: a finished job with no records is 100% complete.
  let finishedJob = false;
  if (!updates.length && estimate.ticketId) {
    const [status] = await tx
      .select({ statusKey: ticketTypeStatuses.statusKey, isFinal: ticketTypeStatuses.isFinal })
      .from(tickets)
      .innerJoin(ticketTypeStatuses, eq(ticketTypeStatuses.id, tickets.currentStatusId))
      .where(and(eq(tickets.companyId, companyId), eq(tickets.id, estimate.ticketId)));
    finishedJob = !!status && (FINISHED_WORK_STATUS_KEYS.has(status.statusKey ?? "") || status.isFinal === "true");
  }

  // minRank 0 is "now". For history, a line with no record yet falls back to the billed
  // done-to-date as it stood at that update, so later bills don't rewrite earlier entries.
  const completeAsOf = (line: ProjectLedgerLineDto, minRank: number, asOf?: Date): number => {
    const record = recordsByLine.get(line.id)?.find(r => r.rank >= minRank);
    if (record) return record.fraction;
    if (!updates.length && finishedJob) return 1;
    return asOf ? billedDoneToDateAt(line, billedEntriesByLine.get(line.id), asOf) : line.doneToDate;
  };
  const valueComplete = (line: ProjectLedgerLineDto, complete: number) =>
    Math.round((line.amountCents - line.laborDiscountShareCents - line.totalDiscountShareCents) * complete);

  let workCompleteCents = 0;
  for (const line of acceptedLines) {
    line.completeToDate = completeAsOf(line, 0);
    line.valueCompleteCents = valueComplete(line, line.completeToDate);
    workCompleteCents += line.valueCompleteCents;
  }

  const billedAndDraft = totals.billedCents + totals.draftCents;
  const needsBillingCents = Math.max(0, workCompleteCents - billedAndDraft);
  const billedAheadCents = Math.max(0, billedAndDraft - workCompleteCents);

  let nextVisit: ProjectProgressDto["nextVisit"] = null;
  if (estimate.ticketId) {
    const visitRows = await tx
      .select({ id: visits.id, visitDate: visits.visitDate, status: visits.status, crewName: crews.name })
      .from(visits)
      .leftJoin(crews, eq(crews.id, visits.crewId))
      .where(and(
        eq(visits.companyId, companyId),
        eq(visits.ticketId, estimate.ticketId),
        inArray(visits.status, ["planned", "in_progress"]),
      ))
      .orderBy(asc(visits.visitDate), asc(visits.id));
    const chosen = visitRows.find(v => v.visitDate >= today)
      ?? [...visitRows].reverse().find(v => v.status === "in_progress");
    if (chosen) {
      nextVisit = {
        visitId: chosen.id,
        date: chosen.visitDate,
        crewName: chosen.crewName ?? null,
        status: chosen.status as "planned" | "in_progress",
      };
    }
  }

  const invoiceNumberOf = (u: typeof updates[number]) =>
    u.invoicePrefix && u.invoiceSeq != null ? formatInvoiceNumber(u.invoicePrefix, u.invoiceSeq) : null;
  const history: ProjectProgressHistoryEntryDto[] = updates.slice(0, PROGRESS_HISTORY_LIMIT).map((u, rank) => ({
    id: u.id,
    at: u.recordedAt.toISOString(),
    byName: u.byName ?? null,
    source: u.source,
    invoiceNumber: invoiceNumberOf(u),
    note: u.note ?? null,
    workCompleteCents: acceptedLines.reduce(
      (sum, line) => sum + valueComplete(line, completeAsOf(line, rank, u.recordedAt)),
      0,
    ),
  }));
  const newest = updates[0];

  return {
    workCompleteCents,
    needsBillingCents,
    billedAheadCents,
    step: projectStep({
      valueCents: totals.estimateNetCents,
      workCompleteCents,
      needsBillingCents,
      draftCents: totals.draftCents,
      paidCents: totals.paidCents,
      leftToBillCents: totals.leftToBillCents,
      hasNextVisit: nextVisit != null,
    }),
    nextVisit,
    lastUpdate: newest ? {
      at: newest.recordedAt.toISOString(),
      byName: newest.byName ?? null,
      source: newest.source,
      invoiceNumber: invoiceNumberOf(newest),
    } : null,
    history,
  };
}

export async function readProjectLedger(companyId: string, estimateId: string): Promise<ProjectLedgerDto> {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  return db.transaction(
    tx => projectLedger(tx, companyId, estimateId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function readTicketProjectLedger(companyId: string, ticketId: string): Promise<ProjectLedgerDto> {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  return db.transaction(async tx => {
    requireInvoice(
      (await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.id, ticketId))))[0],
    );
    const accepted = await acceptedJobEstimate(tx, companyId, ticketId);
    if (!accepted) throw new InvoiceError(404, "NO_ACCEPTED_ESTIMATE");
    return projectLedger(tx, companyId, accepted.estimate.id);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export type ProgressBillAction =
  | { kind: "deposit"; percent: number }
  | { kind: "progress"; lines: ProgressBillInput["lines"] }
  | { kind: "remaining" };

/** Core transactional progress-bill builder. Caller may already hold the rules-file locks via opts.locksHeld. */
export async function buildProgressBillInTx(
  tx: AppTransaction,
  companyId: string,
  actorId: string | null,
  estimateId: string,
  action: ProgressBillAction,
  opts?: { locksHeld?: boolean },
): Promise<string> {
  if (!opts?.locksHeld) {
    await lockVisitCompany(tx, companyId);
    await invoiceOperationLock(tx, companyId);
  }

  const estimate = requireInvoice(
    (await tx
      .select()
      .from(estimates)
      .where(and(eq(estimates.companyId, companyId), eq(estimates.id, estimateId)))
      .for("update"))[0],
  );
  if (estimate.voidedAt) throw new InvoiceError(409, "ESTIMATE_VOIDED");

  if (estimate.ticketId && !opts?.locksHeld) {
    await lockVisitTickets(tx, companyId, [estimate.ticketId]);
  }

  // Check accepted version.
  const [accepted] = await tx
    .select()
    .from(estimateVersions)
    .where(and(
      eq(estimateVersions.companyId, companyId),
      eq(estimateVersions.estimateId, estimateId),
      eq(estimateVersions.status, "accepted"),
    ));
  if (!accepted) throw new InvoiceError(409, "NO_ACCEPTED_ESTIMATE");

  // Check job eligibility (if linked): any open status is allowed; refuse Done / cancelled / lost.
  if (estimate.ticketId) {
    const [job] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.companyId, companyId), eq(tickets.id, estimate.ticketId)));
    if (job) {
      const [status] = await tx
        .select()
        .from(ticketTypeStatuses)
        .where(eq(ticketTypeStatuses.id, job.currentStatusId));
      const key = (status?.statusKey ?? "").toLowerCase();
      const name = (status?.name ?? "").trim().toLowerCase();
      if (job.completedAt != null || status?.isFinal === "true" || CLOSED_STATUS_KEYS.has(key) || CLOSED_STATUS_NAMES.has(name)) {
        throw new InvoiceError(409, "JOB_CLOSED");
      }
    }
  }

  requireInvoice(
    (await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, estimate.customerId)))
      .for("share"))[0],
  );

  // Read the current project ledger inside the locked transaction.
  const ledger = await projectLedger(tx, companyId, estimateId);

  // Load accepted estimate lines + sections for full metadata (detail, umbrellaKey, rateKey, termId, etc.).
  const acceptedLineRows = await tx
    .select({ line: estimateLines, section: estimateSections })
    .from(estimateLines)
    .innerJoin(
      estimateSections,
      and(eq(estimateSections.id, estimateLines.sectionId), eq(estimateSections.companyId, companyId)),
    )
    .where(and(eq(estimateLines.companyId, companyId), eq(estimateLines.versionId, accepted.id)))
    .orderBy(
      asc(estimateSections.sortOrder),
      asc(estimateSections.id),
      asc(estimateLines.sortOrder),
      asc(estimateLines.id),
    );

  const ledgerLineById = new Map(ledger.lines.filter(l => !l.removed).map(l => [l.id, l]));

  // Find the project's single standalone live draft (never mutate a revision draft of an issued invoice).
  let existingDraft: Invoice | undefined;
  const draftLedgerRows = ledger.invoices.filter(i => i.status === "draft");
  if (draftLedgerRows.length) {
    const draftRows = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), inArray(invoices.id, draftLedgerRows.map(d => d.id))))
      .orderBy(asc(invoices.invoiceSeq), asc(invoices.id));
    existingDraft = draftRows.find(d => !d.supersedesInvoiceId);
  }

  // Precompute per-line prior billed amounts, discount shares, and done-to-date excluding existingDraft.
  const billedBeforeById = new Map<string, number>();
  const priorLaborShareById = new Map<string, number>();
  const priorTotalShareById = new Map<string, number>();
  const doneToDateBeforeById = new Map<string, number>();
  for (const { line } of acceptedLineRows) {
    const ledgerLine = ledgerLineById.get(line.id)!;
    let billedBefore = 0;
    let priorLaborShare = 0;
    let priorTotalShare = 0;
    let doneBefore = 0;
    for (const [invId, cell] of Object.entries(ledgerLine.cells)) {
      if (existingDraft && invId === existingDraft.id) continue;
      billedBefore += cell.amountCents;
      const cellInv = ledger.invoices.find(i => i.id === invId);
      if (cellInv?.rawBillingStage != null) {
        priorLaborShare += cell.laborDiscountCents;
        priorTotalShare += cell.totalDiscountCents;
      } else if (line.extendedCents > 0) {
        priorLaborShare += Math.round((ledgerLine.laborDiscountShareCents * cell.amountCents) / line.extendedCents);
        priorTotalShare += Math.round((ledgerLine.totalDiscountShareCents * cell.amountCents) / line.extendedCents);
      }
      if (cellInv?.rawBillingStage !== "deposit" && cell.doneToDate != null) {
        doneBefore = Math.max(doneBefore, cell.doneToDate);
      }
    }
    if (line.extendedCents > 0 && billedBefore >= line.extendedCents) {
      doneBefore = 1;
    }
    billedBeforeById.set(line.id, billedBefore);
    priorLaborShareById.set(line.id, priorLaborShare);
    priorTotalShareById.set(line.id, priorTotalShare);
    doneToDateBeforeById.set(line.id, doneBefore);
  }

  // Validate progress input line IDs & compute target done-to-date per accepted line.
  const targetByLineId = new Map<string, number>();
  const eventTargets: Record<string, number> = {};

  if (action.kind === "deposit") {
    const target = action.percent / 100;
    for (const { line } of acceptedLineRows) {
      targetByLineId.set(line.id, target);
      eventTargets[line.id] = round6(target);
    }
  } else if (action.kind === "remaining") {
    for (const { line } of acceptedLineRows) {
      targetByLineId.set(line.id, 1);
      eventTargets[line.id] = 1;
    }
  } else {
    const sentById = new Map<string, ProgressBillInput["lines"][number]>();
    for (const item of action.lines) {
      if (sentById.has(item.estimateLineId)) throw new InvoiceError(400, "INVALID_REQUEST");
      if (!ledgerLineById.has(item.estimateLineId)) throw new InvoiceError(404, "ESTIMATE_LINE_NOT_FOUND");
      sentById.set(item.estimateLineId, item);
    }
    for (const { line } of acceptedLineRows) {
      const ledgerLine = ledgerLineById.get(line.id)!;
      const doneBefore = doneToDateBeforeById.get(line.id) ?? 0;
      const sent = sentById.get(line.id);
      if (sent) {
        const lineQty = Number(line.quantity);
        const raw = sent.doneQuantity !== undefined
          ? (lineQty > 0 ? Number(sent.doneQuantity) / lineQty : 0)
          : (sent.donePercent ?? 0) / 100;
        const clamped = Math.max(0, Math.min(1, raw));
        // Unissued drafts can be lowered down to the prior live/issued done-to-date;
        // decreasing below an already-recorded prior invoice is refused.
        if (round6(clamped) < round6(doneBefore)) {
          throw new InvoiceError(409, "DONE_TO_DATE_DECREASE");
        }
        targetByLineId.set(line.id, clamped);
        eventTargets[line.id] = round6(clamped);
      } else {
        targetByLineId.set(line.id, ledgerLine.doneToDate);
      }
    }
  }

  // Compute per-line billNow and discount shares.
  type PlannedLine = {
    line: typeof estimateLines.$inferSelect;
    section: typeof estimateSections.$inferSelect;
    billNow: number;
    billedBefore: number;
    fraction: string;
    doneToDate: string | null;
    laborShareNow: number;
    totalShareNow: number;
  };
  const planned: PlannedLine[] = [];
  const billNowById = new Map<string, number>();

  for (const { line, section } of acceptedLineRows) {
    const ledgerLine = ledgerLineById.get(line.id)!;
    const billedBefore = billedBeforeById.get(line.id) ?? 0;
    const priorLaborShare = priorLaborShareById.get(line.id) ?? 0;
    const priorTotalShare = priorTotalShareById.get(line.id) ?? 0;

    const target = targetByLineId.get(line.id) ?? 0;
    const targetCents = target >= 1 ? line.extendedCents : Math.round(line.extendedCents * target);
    const billNow = targetCents - billedBefore;
    billNowById.set(line.id, Math.max(0, billNow));

    if (billNow <= 0) continue;
    if (billedBefore + billNow > line.extendedCents) {
      throw new InvoiceError(409, "LINE_OVER_BILLED");
    }

    const fractionNum = billNow / line.extendedCents;
    const takesToFull = billedBefore + billNow === line.extendedCents;
    const laborShareNow = takesToFull
      ? Math.max(0, ledgerLine.laborDiscountShareCents - priorLaborShare)
      : Math.round((ledgerLine.laborDiscountShareCents * billNow) / line.extendedCents);
    const totalShareNow = takesToFull
      ? Math.max(0, ledgerLine.totalDiscountShareCents - priorTotalShare)
      : Math.round((ledgerLine.totalDiscountShareCents * billNow) / line.extendedCents);

    planned.push({
      line,
      section,
      billNow,
      billedBefore,
      fraction: formatFraction6(fractionNum),
      doneToDate: action.kind === "deposit" ? null : formatDoneToDate6(takesToFull ? 1 : target),
      laborShareNow,
      totalShareNow,
    });
  }

  if (!planned.length) throw new InvoiceError(409, "NOTHING_TO_BILL");

  // Determine stage: final if nothing would be left on any accepted line after this bill.
  const nothingLeftAfter = acceptedLineRows.every(
    ({ line }) => (billedBeforeById.get(line.id) ?? 0) + (billNowById.get(line.id) ?? 0) >= line.extendedCents,
  );
  const stage: InvoiceBillingStage = nothingLeftAfter
    ? "final"
    : action.kind === "deposit"
      ? "deposit"
      : "progress";

  const estimateGrossNow = planned.reduce((s, p) => s + p.billNow, 0);
  const billLaborDiscount = planned.reduce((s, p) => s + p.laborShareNow, 0);
  const billTotalDiscount = planned.reduce((s, p) => s + p.totalShareNow, 0);
  const expectedCents = estimateGrossNow - billLaborDiscount - billTotalDiscount;
  if (expectedCents < 0) throw new InvoiceError(409, "LINE_OVER_BILLED");

  const laborMeta = frozenInvoiceDiscount(accepted, "labor");
  const totalMeta = frozenInvoiceDiscount(accepted, "total");
  const laborDiscountCols = billLaborDiscount > 0
    ? {
      laborDiscountKind: "amount" as const,
      laborDiscountValue: billLaborDiscount,
      laborDiscountLabel: laborMeta.label ?? accepted.laborDiscountLabel ?? "Labor discount",
    }
    : { laborDiscountKind: null, laborDiscountValue: null, laborDiscountLabel: null };
  const totalDiscountCols = billTotalDiscount > 0
    ? {
      totalDiscountKind: "amount" as const,
      totalDiscountValue: billTotalDiscount,
      totalDiscountLabel: totalMeta.label ?? accepted.totalDiscountLabel ?? "Discount",
    }
    : { totalDiscountKind: null, totalDiscountValue: null, totalDiscountLabel: null };

  let invoiceId: string;
  const createdNew = !existingDraft;

  if (!existingDraft) {
    const priorIssuedProgress = ledger.invoices.filter(
      i => i.status === "issued" && i.rawBillingStage === "progress",
    ).length;
    const titleSuffix = stage === "deposit"
      ? "Deposit"
      : stage === "final"
        ? "Final"
        : `Progress ${priorIssuedProgress + 1}`;
    const title = `${estimate.title} – ${titleSuffix}`;
    const memo = `Per accepted estimate ${estimate.estimateNumber}, version ${accepted.versionNumber} (accepted ${accepted.acceptedOn ?? (accepted.acceptedAt ? companyToday(accepted.acceptedAt) : "unknown")})`;
    const [counter] = await tx
      .insert(invoiceNumberSequences)
      .values({ companyId, prefix: "PR", nextValue: 1001 })
      .onConflictDoUpdate({
        target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
        set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` },
      })
      .returning();
    const [created] = await tx
      .insert(invoices)
      .values({
        companyId,
        customerId: estimate.customerId,
        invoicePrefix: "PR",
        invoiceSeq: counter.nextValue,
        kind: "standalone",
        title,
        createdById: actorId,
        sourceSummary: `Estimate ${estimate.estimateNumber} v${accepted.versionNumber}`,
        poNumber: accepted.poNumber,
        memo,
        billingStage: stage,
        progressEstimateId: estimate.id,
        progressExpectedCents: expectedCents,
        ...laborDiscountCols,
        ...totalDiscountCols,
      })
      .returning();
    invoiceId = created.id;
  } else {
    invoiceId = existingDraft.id;
  }

  await mutateDraft(companyId, invoiceId, async ({ tx: draftTx, invoice }) => {
    if (!createdNew) {
      await draftTx
        .update(invoices)
        .set({
          billingStage: stage,
          progressEstimateId: estimate.id,
          progressExpectedCents: expectedCents,
          ...laborDiscountCols,
          ...totalDiscountCols,
        })
        .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));

      // Replace only estimate-sourced lines; preserve manual lines.
      await draftTx
        .delete(invoiceLines)
        .where(and(
          eq(invoiceLines.companyId, companyId),
          eq(invoiceLines.invoiceId, invoiceId),
          eq(invoiceLines.sourceType, "estimate_line"),
        ));

      const surviving = await draftTx
        .select({ id: invoiceLines.id })
        .from(invoiceLines)
        .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)))
        .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.createdAt), asc(invoiceLines.id));
      if (surviving.length) {
        const offset = planned.length;
        const cases = sql.join(surviving.map((r, i) => sql`WHEN ${r.id} THEN ${offset + i}::integer`), sql` `);
        await draftTx
          .update(invoiceLines)
          .set({ displayOrder: sql`CASE ${invoiceLines.id} ${cases} END`, updatedAt: new Date() })
          .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)));
      }
    }

    await draftTx.insert(invoiceLines).values(
      planned.map((p, displayOrder) => {
        const qtyNum = Math.max(0.01, Math.round(Number(p.line.quantity) * (p.billNow / p.line.extendedCents) * 100) / 100);
        return {
          companyId,
          invoiceId,
          displayOrder,
          sectionLabel: p.section.name,
          category: p.line.umbrellaKey as InvoiceCategory,
          description: p.line.name + (p.line.detail ? ` — ${p.line.detail}` : ""),
          quantity: qtyNum.toFixed(2),
          unit: p.line.unit,
          rateCents: p.line.unitPriceCents,
          // Authoritative billed cents; never recomputed from quantity * rate.
          amountCents: p.billNow,
          rateKey: p.line.rateKey,
          termId: p.line.termId,
          rateSource: "estimate" as const,
          lineType: p.line.lineType,
          sourceType: "estimate_line" as const,
          sourceId: p.line.id,
          sourceLabel: `${estimate.estimateNumber} v${accepted.versionNumber}`,
          progressFraction: p.fraction,
          progressDoneToDate: p.doneToDate,
          progressLaborDiscountCents: p.laborShareNow,
          progressTotalDiscountCents: p.totalShareNow,
          addedById: actorId,
        };
      }),
    );

    const eventsToInsert: Array<typeof invoiceEvents.$inferInsert> = [];
    if (createdNew) {
      eventsToInsert.push({
        companyId,
        invoiceId,
        revision: invoice.revision,
        actorId,
        kind: "job_source_created",
        detail: {
          ticketId: estimate.ticketId,
          acceptedEstimate: {
            id: estimate.id,
            number: estimate.estimateNumber,
            version: accepted.versionNumber,
            totalCents: expectedCents,
          },
        },
      });
    }
    eventsToInsert.push({
      companyId,
      invoiceId,
      revision: invoice.revision,
      actorId,
      kind: "progress_bill_built",
      detail: {
        estimateId: estimate.id,
        versionId: accepted.id,
        stage,
        targets: eventTargets,
        expectedCents,
      },
    });
    await draftTx.insert(invoiceEvents).values(eventsToInsert);
  }, tx);

  // PC1: billing also records progress so work complete never reads lower than what is billed.
  // Deposits never do; a later discarded draft deliberately leaves this record in place.
  if (action.kind !== "deposit") {
    const raised = planned.flatMap(p => {
      if (p.doneToDate == null) return [];
      const billed = round6(Number(p.doneToDate));
      const current = round6(ledgerLineById.get(p.line.id)!.completeToDate);
      return billed > current ? [{ estimateLineId: p.line.id, fraction: billed }] : [];
    });
    if (raised.length) {
      await insertProgressUpdate(tx, companyId, estimate.id, { source: "invoice", invoiceId, actorId, note: null }, raised);
    }
  }

  return invoiceId;
}

/** Caller holds lockVisitCompany → invoiceOperationLock. */
async function insertProgressUpdate(
  tx: AppTransaction,
  companyId: string,
  estimateId: string,
  meta: { source: "update" | "invoice"; invoiceId: string | null; actorId: string | null; note: string | null },
  lines: Array<{ estimateLineId: string; fraction: number }>,
): Promise<void> {
  const [update] = await tx
    .insert(projectProgressUpdates)
    .values({
      companyId,
      estimateId,
      source: meta.source,
      invoiceId: meta.source === "invoice" ? meta.invoiceId : null,
      note: meta.note,
      recordedById: meta.actorId,
      // Wall-clock after the locks were taken, so recency follows the lock order.
      recordedAt: sql`clock_timestamp()`,
    })
    .returning({ id: projectProgressUpdates.id });
  await tx.insert(projectLineProgress).values(lines.map(l => ({
    companyId,
    updateId: update.id,
    estimateLineId: l.estimateLineId,
    completeFraction: formatDoneToDate6(l.fraction),
  })));
}

export async function billProjectDeposit(
  companyId: string,
  actorId: string | null,
  estimateId: string,
  raw: ProgressDepositInput,
) {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const { percent } = progressDepositInputSchema.parse(raw);
  const id = await db.transaction(tx =>
    buildProgressBillInTx(tx, companyId, actorId, estimateId, { kind: "deposit", percent }),
  );
  return readInvoice(companyId, id);
}

export async function billProjectProgress(
  companyId: string,
  actorId: string | null,
  estimateId: string,
  raw: ProgressBillInput,
) {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const { lines } = progressBillInputSchema.parse(raw);
  const id = await db.transaction(tx =>
    buildProgressBillInTx(tx, companyId, actorId, estimateId, { kind: "progress", lines }),
  );
  return readInvoice(companyId, id);
}

export async function billProjectRemaining(
  companyId: string,
  actorId: string | null,
  estimateId: string,
) {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const id = await db.transaction(tx =>
    buildProgressBillInTx(tx, companyId, actorId, estimateId, { kind: "remaining" }),
  );
  return readInvoice(companyId, id);
}

export type ProjectProgressTarget = { estimateId: string } | { ticketId: string };

/**
 * PC1 "Update progress": records complete to date per accepted line without billing.
 * Unchanged lines are dropped; if nothing changed nothing is written. Lowering is allowed.
 */
export async function recordProjectProgress(
  companyId: string,
  actorId: string | null,
  target: ProjectProgressTarget,
  raw: RecordProjectProgressInput,
): Promise<ProjectLedgerDto> {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const input = recordProjectProgressInputSchema.parse(raw);
  return db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await invoiceOperationLock(tx, companyId);

    let estimateId: string;
    if ("ticketId" in target) {
      requireInvoice(
        (await tx.select({ id: tickets.id }).from(tickets)
          .where(and(eq(tickets.companyId, companyId), eq(tickets.id, target.ticketId))))[0],
      );
      const accepted = await acceptedJobEstimate(tx, companyId, target.ticketId);
      if (!accepted) throw new InvoiceError(404, "NO_ACCEPTED_ESTIMATE");
      estimateId = accepted.estimate.id;
    } else {
      estimateId = target.estimateId;
    }

    const ledger = await projectLedger(tx, companyId, estimateId);
    const lineById = new Map(ledger.lines.filter(l => !l.removed).map(l => [l.id, l]));
    const seen = new Set<string>();
    const changed: Array<{ estimateLineId: string; fraction: number }> = [];
    for (const item of input.lines) {
      if (seen.has(item.estimateLineId)) throw new InvoiceError(400, "INVALID_REQUEST");
      seen.add(item.estimateLineId);
      const line = lineById.get(item.estimateLineId);
      if (!line) throw new InvoiceError(400, "LINE_NOT_ON_ESTIMATE");
      let fraction: number;
      if (item.completeQuantity !== undefined) {
        const lineQty = Number(line.quantity);
        const qty = Number(item.completeQuantity);
        if (!Number.isFinite(qty) || qty > lineQty) throw new InvoiceError(400, "QUANTITY_OVER_LINE");
        fraction = lineQty > 0 ? qty / lineQty : 0;
      } else {
        fraction = (item.completePercent ?? 0) / 100;
      }
      fraction = round6(Math.max(0, Math.min(1, fraction)));
      if (fraction === round6(line.completeToDate)) continue;
      changed.push({ estimateLineId: line.id, fraction });
    }
    if (!changed.length) return ledger;

    // The first record ends the "finished job reads 100%" fallback, so carry every other line's
    // current value forward; otherwise lines left as they were would silently drop to billed done-to-date.
    if (ledger.progress.lastUpdate === null) {
      const changedIds = new Set(changed.map(c => c.estimateLineId));
      for (const line of lineById.values()) {
        if (changedIds.has(line.id)) continue;
        const current = round6(line.completeToDate);
        if (current !== round6(line.doneToDate)) changed.push({ estimateLineId: line.id, fraction: current });
      }
    }

    await insertProgressUpdate(tx, companyId, estimateId, {
      source: "update",
      invoiceId: null,
      actorId,
      note: input.note ? input.note : null,
    }, changed);
    return projectLedger(tx, companyId, estimateId);
  });
}

/** Monday of a calendar date (pure calendar arithmetic). */
export function weekStartOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addCalendarDays(date, weekday === 0 ? -6 : 1 - weekday);
}

const STEP_GROUP_ORDER: Record<ProjectStep, number> = {
  ready_to_schedule: 0,
  scheduled: 0,
  in_progress: 0,
  needs_billing: 1,
  closed: 2,
};

function lastInvoiceOf(ledger: ProjectLedgerDto) {
  const issuedInvs = ledger.invoices.filter(i => i.status === "issued");
  return issuedInvs[issuedInvs.length - 1] ?? ledger.invoices[ledger.invoices.length - 1] ?? null;
}

/** PC1 projects list: every accepted, non-void estimate, one ledger each. */
export async function listProjects(
  companyId: string,
  query: { customerId?: string; includeClosed?: boolean } = {},
  opts?: { today?: string },
): Promise<ProjectListDto> {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  const includeClosed = query.includeClosed ?? true;
  const today = opts?.today ?? companyToday();
  return db.transaction(async tx => {
    const rows = await tx
      .select({
        estimateId: estimates.id,
        customerId: estimates.customerId,
        customerName: customers.name,
        ticketId: estimates.ticketId,
        ticketTitle: tickets.title,
        managerName: users.name,
        acceptedAt: estimateVersions.acceptedAt,
      })
      .from(estimates)
      .innerJoin(estimateVersions, and(
        eq(estimateVersions.estimateId, estimates.id),
        eq(estimateVersions.companyId, companyId),
        eq(estimateVersions.status, "accepted"),
      ))
      .innerJoin(customers, and(eq(customers.id, estimates.customerId), eq(customers.companyId, companyId)))
      .leftJoin(tickets, and(eq(tickets.id, estimates.ticketId), eq(tickets.companyId, companyId)))
      .leftJoin(users, eq(users.id, tickets.assignedToId))
      .where(and(
        eq(estimates.companyId, companyId),
        isNull(estimates.voidedAt),
        query.customerId ? eq(estimates.customerId, query.customerId) : undefined,
      ))
      .orderBy(asc(estimates.estimateNumber), asc(estimates.id));

    const all: ProjectListItemDto[] = [];
    for (const row of rows) {
      const ledger = await projectLedger(tx, companyId, row.estimateId, { today });
      const { totals, progress } = ledger;
      const last = lastInvoiceOf(ledger);
      const draftInv = ledger.invoices.find(i => i.status === "draft") ?? null;
      const hasDeposit = ledger.invoices.some(i => i.rawBillingStage === "deposit");
      all.push({
        estimateId: ledger.estimate.estimateId,
        estimateNumber: ledger.estimate.estimateNumber,
        estimateTitle: ledger.estimate.title,
        versionNumber: ledger.estimate.versionNumber,
        customerId: row.customerId,
        customerName: row.customerName,
        ticketId: row.ticketId,
        ticketTitle: row.ticketId ? row.ticketTitle ?? null : null,
        managerName: row.ticketId ? row.managerName ?? null : null,
        acceptedAt: row.acceptedAt ? row.acceptedAt.toISOString() : null,
        valueCents: totals.estimateNetCents,
        workCompleteCents: progress.workCompleteCents,
        billedCents: totals.billedCents,
        paidCents: totals.paidCents,
        draftCents: totals.draftCents,
        leftToBillCents: totals.leftToBillCents,
        needsBillingCents: progress.needsBillingCents,
        billedAheadCents: progress.billedAheadCents,
        step: progress.step,
        nextVisit: progress.nextVisit ? {
          date: progress.nextVisit.date,
          crewName: progress.nextVisit.crewName,
          weekStart: weekStartOf(progress.nextVisit.date),
        } : null,
        lastUpdate: progress.lastUpdate ? {
          at: progress.lastUpdate.at,
          byName: progress.lastUpdate.byName,
          source: progress.lastUpdate.source,
        } : null,
        lastInvoice: last ? {
          id: last.id,
          number: last.number,
          stage: last.stage,
          status: last.status,
          invoiceDate: last.invoiceDate,
        } : null,
        draft: draftInv ? { id: draftInv.id, number: draftInv.number, totalCents: draftInv.estimateNetCents } : null,
        deposit: !hasDeposit ? "none" : ledger.depositPaid ? "paid" : "unpaid",
      });
    }

    const counts: ProjectCountsDto = { all: 0, readyToSchedule: 0, scheduled: 0, inProgress: 0, needsBilling: 0, closed: 0 };
    const totals: ProjectListTotalsDto = {
      valueCents: 0, workCompleteCents: 0, billedCents: 0, paidCents: 0, needsBillingCents: 0, leftToBillCents: 0,
    };
    for (const item of all) {
      if (item.step === "closed") { counts.closed += 1; continue; }
      counts.all += 1;
      if (item.step === "ready_to_schedule") counts.readyToSchedule += 1;
      else if (item.step === "scheduled") counts.scheduled += 1;
      else if (item.step === "in_progress") counts.inProgress += 1;
      else counts.needsBilling += 1;
      totals.valueCents += item.valueCents;
      totals.workCompleteCents += item.workCompleteCents;
      totals.billedCents += item.billedCents;
      totals.paidCents += item.paidCents;
      totals.needsBillingCents += item.needsBillingCents;
      totals.leftToBillCents += item.leftToBillCents;
    }

    const items = all.filter(item => includeClosed || item.step !== "closed");
    items.sort((a, b) =>
      STEP_GROUP_ORDER[a.step] - STEP_GROUP_ORDER[b.step]
      || b.needsBillingCents - a.needsBillingCents
      || b.leftToBillCents - a.leftToBillCents
      || a.estimateNumber.localeCompare(b.estimateNumber)
      || a.estimateId.localeCompare(b.estimateId),
    );
    return { items, counts, totals };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** Lists estimates with at least one live progress invoice, computed from PB1's projectLedger. */
export async function listProjectsInProgress(
  companyId: string,
  includeFinished = false,
): Promise<ProjectInProgressItemDto[]> {
  if (!await isInvoiceCenterEnabled(companyId)) throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  return db.transaction(async tx => {
    const progressRows = await tx
      .select({ estimateId: invoices.progressEstimateId })
      .from(invoices)
      .where(and(
        eq(invoices.companyId, companyId),
        currentInvoiceRow(),
        inArray(invoices.status, ["draft", "issued"]),
        isNotNull(invoices.billingStage),
        isNotNull(invoices.progressEstimateId),
      ));

    const estimateIds = [...new Set(progressRows.map(r => r.estimateId).filter((id): id is string => !!id))];
    if (!estimateIds.length) return [];

    const estRows = await tx
      .select({
        id: estimates.id,
        customerId: estimates.customerId,
        customerName: customers.name,
        ticketId: estimates.ticketId,
        voidedAt: estimates.voidedAt,
      })
      .from(estimates)
      .innerJoin(customers, and(eq(customers.id, estimates.customerId), eq(customers.companyId, companyId)))
      .where(and(eq(estimates.companyId, companyId), inArray(estimates.id, estimateIds), isNull(estimates.voidedAt)));

    const ticketIds = [...new Set(estRows.map(e => e.ticketId).filter((id): id is string => !!id))];
    const ticketTitleById = new Map<string, string>();
    if (ticketIds.length) {
      const tRows = await tx
        .select({ id: tickets.id, title: tickets.title })
        .from(tickets)
        .where(and(eq(tickets.companyId, companyId), inArray(tickets.id, ticketIds)));
      for (const t of tRows) ticketTitleById.set(t.id, t.title);
    }

    const items: ProjectInProgressItemDto[] = [];
    for (const est of estRows) {
      let ledger: ProjectLedgerDto;
      try {
        ledger = await projectLedger(tx, companyId, est.id);
      } catch (err) {
        if (err instanceof InvoiceError && (err.error === "NO_ACCEPTED_ESTIMATE" || err.error === "NOT_FOUND")) {
          continue;
        }
        throw err;
      }
      if (!ledger.hasProgressInvoices) continue;

      const net = ledger.totals.estimateNetCents;
      const billedPercent = net > 0 ? Math.round((ledger.totals.billedCents / net) * 1000) / 10 : 0;
      const paidPercent = net > 0 ? Math.round((ledger.totals.paidCents / net) * 1000) / 10 : 0;
      const finished = ledger.totals.leftToBillCents <= 0
        && ledger.totals.draftCents === 0
        && ledger.totals.billedCents >= net
        && ledger.totals.paidCents >= net;

      if (!includeFinished && finished) continue;

      const issuedInvs = ledger.invoices.filter(i => i.status === "issued");
      const last = issuedInvs[issuedInvs.length - 1] ?? ledger.invoices[ledger.invoices.length - 1] ?? null;
      const draftInv = ledger.invoices.find(i => i.status === "draft") ?? null;

      items.push({
        estimateId: ledger.estimate.estimateId,
        estimateNumber: ledger.estimate.estimateNumber,
        estimateTitle: ledger.estimate.title,
        versionNumber: ledger.estimate.versionNumber,
        customerId: est.customerId,
        customerName: est.customerName,
        ticketId: est.ticketId,
        ticketTitle: est.ticketId ? (ticketTitleById.get(est.ticketId) ?? null) : null,
        estimateNetCents: net,
        billedCents: ledger.totals.billedCents,
        paidCents: ledger.totals.paidCents,
        draftCents: ledger.totals.draftCents,
        leftToBillCents: ledger.totals.leftToBillCents,
        billedPercent,
        paidPercent,
        lastInvoice: last ? {
          id: last.id,
          number: last.number,
          stage: last.stage,
          status: last.status,
          invoiceDate: last.invoiceDate,
        } : null,
        draft: draftInv ? {
          id: draftInv.id,
          number: draftInv.number,
          totalCents: draftInv.estimateNetCents,
        } : null,
        finished,
      });
    }

    items.sort((a, b) =>
      b.leftToBillCents - a.leftToBillCents
      || a.estimateNumber.localeCompare(b.estimateNumber)
      || a.estimateId.localeCompare(b.estimateId),
    );
    return items;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
