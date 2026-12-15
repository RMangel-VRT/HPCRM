import { invoiceGoodsTotalCents } from "@workspace/db/invoice-contracts";
import { and, eq, inArray, isNull, desc, asc, or, sql } from "drizzle-orm";
import { estimates, estimateVersions, estimateLines, invoiceLines, invoices, invoiceEvents,
  tickets, ticketTypes, ticketTypeStatuses, ticketComments, ticketWorkLines, users } from "@workspace/db";
import { formatInvoiceNumber, type InvoiceSourcePanelDto, type InvoiceDetailDto } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { requireInvoice } from "./invoiceErrors";
import { estimateInvoiceAccounting, changeOrderDifferenceForInvoice } from "./invoiceSupplementReads";

type Reader = AppTransaction | typeof db;
export async function acceptedJobEstimate(tx: Reader, companyId: string, ticketId: string) {
  const [row] = await tx.select({ estimate: estimates, version: estimateVersions }).from(estimates)
    .innerJoin(estimateVersions, and(eq(estimateVersions.estimateId, estimates.id),
      eq(estimateVersions.companyId, companyId), eq(estimateVersions.status, "accepted")))
    .where(and(eq(estimates.companyId, companyId), eq(estimates.ticketId, ticketId), isNull(estimates.voidedAt)));
  return row;
}
/** Resolve both source kinds without depending on the estimate's current version. */
export async function invoiceJobIds(tx: Reader, companyId: string, invoiceId: string): Promise<string[]> {
  const lines = await tx.select().from(invoiceLines).where(and(
    eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)));
  const direct = lines.filter(l => l.sourceType === "ticket").flatMap(l => l.sourceId ? [l.sourceId] : []);
  const workLineIds = lines.filter(l => l.sourceType === "ticket_work_line").flatMap(l => l.sourceId ? [l.sourceId] : []);
  const workLinked = workLineIds.length ? await tx.select({ id: ticketWorkLines.ticketId }).from(ticketWorkLines)
    .where(and(eq(ticketWorkLines.companyId, companyId), inArray(ticketWorkLines.id, workLineIds))) : [];
  const estimateIds = lines.filter(l => l.sourceType === "estimate_line").flatMap(l => l.sourceId ? [l.sourceId] : []);
  const linked = estimateIds.length ? await tx.select({ id: estimates.ticketId }).from(estimateLines)
    .innerJoin(estimateVersions, and(eq(estimateVersions.id, estimateLines.versionId), eq(estimateVersions.companyId, companyId)))
    .innerJoin(estimates, and(eq(estimates.id, estimateVersions.estimateId), eq(estimates.companyId, companyId)))
    .where(and(eq(estimateLines.companyId, companyId), inArray(estimateLines.id, estimateIds))) : [];
  const snapshots = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(
    eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoiceId), eq(invoiceEvents.kind, "job_source_created")));
  const snapshotJobs = snapshots.flatMap(s => {
    const id = (s.detail as { ticketId?: string } | null)?.ticketId;
    return id ? [id] : [];
  });
  return [...new Set([...direct, ...workLinked.map(l => l.id), ...linked.flatMap(l => l.id ? [l.id] : []), ...snapshotJobs])].sort();
}
export async function jobInvoiceLinks(tx: Reader, companyId: string, ticketId: string) {
  const estimateLineIds = await tx.select({ id: estimateLines.id }).from(estimates)
    .innerJoin(estimateVersions, and(eq(estimateVersions.estimateId, estimates.id), eq(estimateVersions.companyId, companyId)))
    .innerJoin(estimateLines, and(eq(estimateLines.versionId, estimateVersions.id), eq(estimateLines.companyId, companyId)))
    .where(and(eq(estimates.companyId, companyId), eq(estimates.ticketId, ticketId)));
  const workLineIds = await tx.select({ id: ticketWorkLines.id }).from(ticketWorkLines)
    .where(and(eq(ticketWorkLines.companyId, companyId), eq(ticketWorkLines.ticketId, ticketId)));
  const lines = await tx.select({ invoice: invoices, sourceType: invoiceLines.sourceType, sourceId: invoiceLines.sourceId })
    .from(invoiceLines).innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.companyId, companyId)))
    .where(and(eq(invoiceLines.companyId, companyId), or(
      and(eq(invoiceLines.sourceType, "ticket"), eq(invoiceLines.sourceId, ticketId)),
      ...(workLineIds.length ? [and(eq(invoiceLines.sourceType, "ticket_work_line"), inArray(invoiceLines.sourceId, workLineIds.map(l => l.id)))] : []),
      ...(estimateLineIds.length ? [and(eq(invoiceLines.sourceType, "estimate_line"), inArray(invoiceLines.sourceId, estimateLineIds.map(l => l.id)))] : []))));
  const ids = new Set(estimateLineIds.map(l => l.id));
  const wlIds = new Set(workLineIds.map(l => l.id));
  const snapshots = await tx.select({ invoice: invoices }).from(invoiceEvents)
    .innerJoin(invoices, and(eq(invoices.id, invoiceEvents.invoiceId), eq(invoices.companyId, companyId)))
    .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.kind, "job_source_created"),
      sql`${invoiceEvents.detail}->>'ticketId' = ${ticketId}`));
  return [...new Map([...lines.filter(l => l.sourceType === "ticket" && l.sourceId === ticketId
    || l.sourceType === "ticket_work_line" && l.sourceId && wlIds.has(l.sourceId)
    || l.sourceType === "estimate_line" && l.sourceId && ids.has(l.sourceId)), ...snapshots].map(l => [l.invoice.id, l.invoice])).values()];
}
export async function sourceInvoicePanel(companyId: string, kind: "ticket" | "estimate", sourceId: string): Promise<InvoiceSourcePanelDto> {
  return db.transaction(async tx => {
    let ticketId: string | null = sourceId;
    if (kind === "estimate") ticketId = requireInvoice((await tx.select().from(estimates)
      .where(and(eq(estimates.companyId, companyId), eq(estimates.id, sourceId))))[0]).ticketId;
    else requireInvoice((await tx.select({ id: tickets.id }).from(tickets)
      .where(and(eq(tickets.companyId, companyId), eq(tickets.id, sourceId))))[0]);
    const [accepted] = kind === "estimate" ? await tx.select({ estimate: estimates, version: estimateVersions }).from(estimates)
      .innerJoin(estimateVersions, and(eq(estimateVersions.estimateId, estimates.id), eq(estimateVersions.companyId, companyId), eq(estimateVersions.status, "accepted")))
      .where(and(eq(estimates.companyId, companyId), eq(estimates.id, sourceId), isNull(estimates.voidedAt)))
      : [ticketId ? await acceptedJobEstimate(tx, companyId, ticketId) : undefined];
    let rows = ticketId ? await jobInvoiceLinks(tx, companyId, ticketId) : [];
    if (kind === "estimate") {
      const linked = await tx.select({ invoice: invoices }).from(estimateVersions)
        .innerJoin(estimateLines, and(eq(estimateLines.versionId, estimateVersions.id), eq(estimateLines.companyId, companyId)))
        .innerJoin(invoiceLines, and(eq(invoiceLines.sourceType, "estimate_line"), eq(invoiceLines.sourceId, estimateLines.id), eq(invoiceLines.companyId, companyId)))
        .innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.companyId, companyId)))
        .where(and(eq(estimateVersions.companyId, companyId), eq(estimateVersions.estimateId, sourceId)));
      rows = [...new Map(linked.map(r => [r.invoice.id, r.invoice])).values()];
    }
    const total = accepted ? accepted.version.frozenTotalCents ?? accepted.version.frozenSubtotalCents : null;
    if (kind === "estimate") {
      const a = await estimateInvoiceAccounting(tx, companyId, sourceId);
      return { invoices: a.rows.map(i => ({ id: i.id, number: formatInvoiceNumber(i.invoicePrefix, i.invoiceSeq),
        status: i.status, preTaxTotalCents: i.preTaxTotalCents, fuelSurchargeCents: i.fuelSurchargeCents })),
        acceptedTotalCents: a.total, invoicedTotalCents: a.total == null || a.difference == null ? 0 : a.total - a.difference,
        // Keep IC8's historical display sign; IC10's changeOrder owns the explicit new-minus-billed direction.
        differenceCents: a.difference == null ? null : a.difference === 0 ? 0 : -a.difference, changeOrder: a.changeOrder,
        acceptedEstimate: a.accepted ? { id: a.estimate.id, number: a.estimate.estimateNumber } : null };
    }
    const effective = new Set(rows.filter(i => i.status === "issued").map(i => i.id));
    const liveTotal = rows.filter(i => i.status === "issued" || i.status === "draft" && !effective.has(i.supersedesInvoiceId!))
      .reduce((sum, i) => sum + BigInt(invoiceGoodsTotalCents(i)), 0n);
    return { invoices: rows.map(i => ({ id: i.id, number: formatInvoiceNumber(i.invoicePrefix, i.invoiceSeq),
      status: i.status, preTaxTotalCents: i.preTaxTotalCents, fuelSurchargeCents: i.fuelSurchargeCents,
      deliveryState: i.deliveryState })), acceptedTotalCents: total,
      differenceCents: total == null ? null : Number(liveTotal - BigInt(total)),
      acceptedEstimate: accepted ? { id: accepted.estimate.id, number: accepted.estimate.estimateNumber } : null };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function invoiceJobContext(tx: Reader, companyId: string, invoiceId: string) {
  const ids = await invoiceJobIds(tx, companyId, invoiceId);
  if (!ids.length) return {};
  const [row] = await tx.select({ job: tickets, typeName: ticketTypes.name, statusName: ticketTypeStatuses.name,
    quotedBy: users.name }).from(tickets)
    .innerJoin(ticketTypes, and(eq(ticketTypes.id, tickets.ticketTypeId), eq(ticketTypes.companyId, companyId)))
    .innerJoin(ticketTypeStatuses, eq(ticketTypeStatuses.id, tickets.currentStatusId))
    .leftJoin(users, eq(users.id, tickets.quotedById))
    .where(and(eq(tickets.companyId, companyId), eq(tickets.id, ids[0])));
  if (!row) return {};
  const { job } = row;
  const notes = await tx.select({ id: ticketComments.id, body: ticketComments.body, author: users.name, createdAt: ticketComments.createdAt })
    .from(ticketComments).leftJoin(users, eq(users.id, ticketComments.authorId))
    .where(eq(ticketComments.ticketId, job.id)).orderBy(desc(ticketComments.createdAt), desc(ticketComments.id));
  const [line] = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId),
    eq(invoiceLines.invoiceId, invoiceId), eq(invoiceLines.sourceType, "ticket"), eq(invoiceLines.sourceId, job.id)));
  const snapshot = await estimateInvoiceSnapshot(tx, companyId, invoiceId);
  const sourceJob: InvoiceDetailDto["sourceJob"] = { id: job.id, title: job.title, typeName: row.typeName, statusName: row.statusName,
    completedAt: job.completedAt?.toISOString() ?? null, workCompletedDate: job.workCompletedDate?.toISOString() ?? null,
    quotedPriceCents: job.quotedPriceCents, quotedBy: row.quotedBy, quotedAt: job.quotedAt?.toISOString() ?? null,
    quoteChanged: !!line && !!job.quotedAt && job.quotedAt > line.createdAt && job.quotedPriceCents !== line.rateCents,
    notes: [...notes, ...(job.description ? [{ id: "description", body: job.description, author: null, createdAt: job.createdAt }] : [])]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).map(n => ({ ...n, createdAt: n.createdAt.toISOString() })) };
  const [createdEvent] = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(
    eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoiceId), eq(invoiceEvents.kind, "job_source_created")))
    .orderBy(asc(invoiceEvents.createdAt)).limit(1);
  const builtFromRecordedWork = Boolean((createdEvent?.detail as { builtFromRecordedWork?: boolean } | null)?.builtFromRecordedWork)
    || Boolean(line?.sourceLabel === "Recorded work");
  let workChangedSinceDraft = false;
  if (!snapshot) {
    const [inv] = await tx.select({ status: invoices.status }).from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
    if (inv?.status === "draft") {
      const workLines = await tx.select().from(ticketWorkLines)
        .where(and(eq(ticketWorkLines.companyId, companyId), eq(ticketWorkLines.ticketId, job.id)))
        .orderBy(asc(ticketWorkLines.sortOrder), asc(ticketWorkLines.id));
      const hasWork = (job.workLaborHours != null && Number(job.workLaborHours) > 0) || workLines.length > 0;
      if (hasWork) {
        const draftTicketLines = await tx.select().from(invoiceLines).where(and(
          eq(invoiceLines.companyId, companyId),
          eq(invoiceLines.invoiceId, invoiceId),
          inArray(invoiceLines.sourceType, ["ticket", "ticket_work_line"]),
        )).orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.id));
        const expectedWorkLineIds = workLines.map(wl => wl.id);
        const actualWorkLines = draftTicketLines.filter(l => l.sourceType === "ticket_work_line");
        const actualLaborLine = draftTicketLines.find(l => l.sourceType === "ticket" && l.sourceLabel === "Recorded work");
        const needsLabor = job.workLaborHours != null && Number(job.workLaborHours) > 0;
        const laborChanged = needsLabor
          ? !actualLaborLine
            || Number(actualLaborLine.quantity ?? 0) !== Number(job.workLaborHours)
            || (actualLaborLine.rateKey ?? "rate_general_labor") !== (job.workLaborRateKey?.trim() || "rate_general_labor")
          : !!actualLaborLine;
        const itemsChanged = actualWorkLines.length !== expectedWorkLineIds.length
          || workLines.some((wl, idx) => {
            const dl = actualWorkLines[idx];
            if (!dl) return true;
            const expectedDesc = wl.name + (wl.detail ? ` — ${wl.detail}` : "");
            return dl.sourceId !== wl.id
              || Number(dl.quantity ?? 0) !== Number(wl.quantity)
              || dl.rateCents !== wl.unitPriceCents
              || dl.description !== expectedDesc
              || dl.category !== wl.category;
          });
        workChangedSinceDraft = laborChanged || itemsChanged;
      }
    }
  }
  return { sourceJob, ...(snapshot ? { acceptedEstimate: snapshot } : {}),
    builtFromRecordedWork, workChangedSinceDraft,
    workLocationLabel: job.locationLabel, workLocationDescription: job.locationDescription };
}
export interface AcceptedInvoiceSnapshot { id: string; number: string; version: number; totalCents: number }
export async function estimateInvoiceSnapshot(tx: Reader, companyId: string, invoiceId: string) {
  const [event] = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(eq(invoiceEvents.companyId, companyId),
    eq(invoiceEvents.invoiceId, invoiceId), eq(invoiceEvents.kind, "job_source_created"))).orderBy(asc(invoiceEvents.createdAt)).limit(1);
  return (event?.detail as { acceptedEstimate?: AcceptedInvoiceSnapshot } | null)?.acceptedEstimate;
}
export async function estimateTotalProblem(tx: Reader, companyId: string, invoiceId: string, actualCents: number) {
  const [inv] = await tx.select({
    billingStage: invoices.billingStage,
    progressExpectedCents: invoices.progressExpectedCents,
  }).from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
  let expected: number | null | undefined;
  let supplementalExpected: number | null = null;
  if (inv?.billingStage != null) {
    expected = inv.progressExpectedCents;
  } else {
    const snapshot = await estimateInvoiceSnapshot(tx, companyId, invoiceId);
    supplementalExpected = await changeOrderDifferenceForInvoice(tx, companyId, invoiceId);
    expected = supplementalExpected ?? snapshot?.totalCents;
  }
  if (expected == null || expected === actualCents) return null;
  const acknowledgments = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(eq(invoiceEvents.companyId, companyId),
    eq(invoiceEvents.invoiceId, invoiceId), eq(invoiceEvents.kind, "estimate_total_acknowledged")));
  if (acknowledgments.some(a => {
    const d = a.detail as { expectedCents: number; actualCents: number; note: string } | null;
    return d?.expectedCents === expected && d.actualCents === actualCents && !!d.note?.trim();
  })) return null;
  return { code: supplementalExpected == null ? "ESTIMATE_TOTAL_MISMATCH" as const : "SUPPLEMENT_TOTAL_MISMATCH" as const, expectedCents: expected, actualCents };
}
