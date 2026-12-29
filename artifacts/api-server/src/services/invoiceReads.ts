import { and, eq, desc, asc, or, ilike, sql, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { invoices, invoiceLines, invoiceEvents, invoiceQboPushes, invoiceSends, customers, estimates, type Invoice } from "@workspace/db";
import { formatInvoiceNumber, type InvoiceListQuery, type InvoiceDetailDto, type InvoiceListItemDto, type InvoiceEventDto, type InvoiceProgressBadgeDto } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { requireInvoice } from "./invoiceErrors";
import { pushReadiness, computeInvoiceTotals } from "./invoiceMath";
import { versionDiscounts } from "@workspace/db/estimate-math";
import { invoiceQboContext, extendInvoiceReadiness } from "./invoiceReadiness";
import { invoiceJobContext, estimateTotalProblem, estimateInvoiceSnapshot } from "./invoiceJobSources";
import { invoiceSourceLink } from "./invoiceChangeOrders";
import { invoiceRevisionDiff } from "./invoiceRevisionDiff";
import { invoiceGoodsTotalCents } from "@workspace/db/invoice-contracts";
import { invoiceSurchargeSetting } from "./invoiceSurcharge";
import { loadInvoiceRecipients } from "./invoiceRecipients";
import { qboOwner } from "./qboCustomerOwner";

type Reader = AppTransaction | typeof db;
/** Shared by every current-invoice projection, including monthly run totals.
 * Explicit outer qualifiers are intentional for Drizzle correlated selects. */
export function currentInvoiceRow() {
  return sql`invoices.status <> 'superseded' AND NOT EXISTS (
    SELECT 1 FROM invoices newer WHERE newer.company_id = invoices.company_id
      AND newer.invoice_prefix = invoices.invoice_prefix AND newer.invoice_seq = invoices.invoice_seq
      AND newer.revision > invoices.revision AND newer.status IN ('draft','issued','void'))
    AND (invoices.status <> 'cancelled' OR NOT EXISTS (
      SELECT 1 FROM invoices active WHERE active.company_id = invoices.company_id
      AND active.invoice_prefix = invoices.invoice_prefix AND active.invoice_seq = invoices.invoice_seq
      AND active.status IN ('draft','issued','void')))`;
}
/** One consistent JSON boundary for direct service callers and HTTP responses. */
function json<T>(value: unknown): T { return JSON.parse(JSON.stringify(value)) as T; }
export async function invoicePayload(tx: Reader, companyId: string, invoice: Invoice): Promise<InvoiceDetailDto> {
  const customer = requireInvoice((await tx.select({ name: customers.name,
    street: customers.street, city: customers.city, state: customers.state, zip: customers.zip })
    .from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, invoice.customerId))))[0]);
  const lines = await tx.select().from(invoiceLines)
    .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoice.id)))
    .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.createdAt), asc(invoiceLines.id));
  const context = await invoiceQboContext(tx, companyId, invoice.customerId);
  const hasJobSource = !!invoice.supplementsInvoiceId || invoice.invoicePrefix === "PR"
    || lines.some(l => l.sourceType === "ticket" || l.sourceType === "ticket_work_line" || l.sourceType === "estimate_line");
  const jobContext: Partial<Pick<InvoiceDetailDto, "sourceJob" | "acceptedEstimate" | "builtFromRecordedWork" | "workChangedSinceDraft" | "workLocationLabel" | "workLocationDescription">> =
    hasJobSource ? await invoiceJobContext(tx, companyId, invoice.id) : {};
  const family = await tx.select({ id: invoices.id, revision: invoices.revision, status: invoices.status,
    issuedAt: invoices.issuedAt, pdfObjectKey: invoices.pdfObjectKey }).from(invoices).where(and(
    eq(invoices.companyId, companyId), eq(invoices.invoicePrefix, invoice.invoicePrefix), eq(invoices.invoiceSeq, invoice.invoiceSeq)))
    .orderBy(asc(invoices.revision));
  const sends = await tx.select({ id: invoiceSends.id, revision: invoiceSends.revision, sentAt: invoiceSends.sentAt, to: invoiceSends.toAddresses })
    .from(invoiceSends).where(and(eq(invoiceSends.companyId, companyId), inArray(invoiceSends.invoiceId, family.map(r => r.id)),
      eq(invoiceSends.status, "sent"))).orderBy(desc(invoiceSends.sentAt));
  let revisionChanges: InvoiceDetailDto["revisionChanges"];
  let frozenItems = invoice.qboItemMap;
  if (invoice.supersedesInvoiceId) {
    const [old] = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoice.supersedesInvoiceId)));
    const before = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoice.supersedesInvoiceId)));
    const [started] = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(
      eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoice.id), eq(invoiceEvents.kind, "revision_started"))).limit(1);
    const ids = (started?.detail as { lineIds?: Record<string, string> } | null)?.lineIds;
    // An open revision posts with its issued predecessor's frozen items (RC2).
    if (invoice.status === "draft" && old?.qboItemMap) frozenItems = old.qboItemMap;
    if (old && ids) revisionChanges = invoiceRevisionDiff(before, lines, ids, old.preTaxTotalCents, invoice.preTaxTotalCents);
  }
  const readiness = extendInvoiceReadiness(pushReadiness({ ...computeInvoiceTotals(lines, versionDiscounts(invoice), invoiceSurchargeSetting(invoice)), lines,
    preTaxTotalCents: invoice.preTaxTotalCents, qboCustomerId: context.owner?.qboCustomerId ?? null }), lines.map(l => l.category), context, invoice.fuelSurchargeCents, frozenItems);
  const mismatch = invoice.supplementsInvoiceId || invoice.billingStage != null || lines.some(l => l.sourceType === "estimate_line")
    ? await estimateTotalProblem(tx, companyId, invoice.id, invoiceGoodsTotalCents(invoice)) : null;
  if (mismatch) { readiness.problems.unshift(mismatch); readiness.ready = false; }
  const [original] = invoice.supplementsInvoiceId ? await tx.select().from(invoices).where(and(
    eq(invoices.companyId, companyId), eq(invoices.id, invoice.supplementsInvoiceId))) : [];
  const snapshot = original ? await estimateInvoiceSnapshot(tx, companyId, invoice.id) : null;
  const supplements = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId),
    or(inArray(invoices.supplementsInvoiceId, family.map(i => i.id)),
      sql`EXISTS (SELECT 1 FROM invoice_events e WHERE e.company_id = invoices.company_id
        AND e.invoice_id = invoices.id AND e.kind = 'supplement_created'
        AND (${sql.join(family.map(i => sql`e.detail->'originalIds' ? ${i.id}`), sql` OR `)}))`),
    currentInvoiceRow()));
  const [lastPush] = await tx.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.companyId, companyId),
    eq(invoiceQboPushes.invoiceId, invoice.id), eq(invoiceQboPushes.revision, invoice.revision)))
    .orderBy(desc(invoiceQboPushes.updatedAt)).limit(1);
  const [lastSent] = invoice.status !== "draft" ? await tx.select({ sentAt: invoiceSends.sentAt, to: invoiceSends.toAddresses })
    .from(invoiceSends).where(and(eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, invoice.id),
      eq(invoiceSends.revision, invoice.revision), eq(invoiceSends.status, "sent"))).orderBy(desc(invoiceSends.sentAt)).limit(1) : [];
  const [markedSentEvent] = invoice.status !== "draft" && invoice.deliveryState === "sent"
    ? await tx.select({ detail: invoiceEvents.detail, createdAt: invoiceEvents.createdAt })
      .from(invoiceEvents)
      .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoice.id),
        eq(invoiceEvents.revision, invoice.revision), eq(invoiceEvents.kind, "marked_sent")))
      .orderBy(desc(invoiceEvents.createdAt)).limit(1)
    : [];
  const markedSentDetail = markedSentEvent?.detail as { method?: string; note?: string } | null;
  const markedSent: InvoiceDetailDto["markedSent"] = markedSentEvent && markedSentDetail?.method && markedSentDetail?.note
    ? { method: markedSentDetail.method as NonNullable<InvoiceDetailDto["markedSent"]>["method"], note: markedSentDetail.note, at: markedSentEvent.createdAt.toISOString() }
    : null;
  let monthlyContext: InvoiceDetailDto["monthlyContext"];
  if (invoice.kind === "monthly") {
    const snapshots = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(
      eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoice.id), eq(invoiceEvents.kind, "monthly_sources_added")))
      .orderBy(asc(invoiceEvents.createdAt), asc(invoiceEvents.id));
    const ids = new Set(lines.map(l => l.termId).filter(Boolean));
    const contracts = snapshots.flatMap(s => {
      const detail = s.detail as { contracts?: Array<{ termId: string; seasonLabel: string; form: string; billingType: string }> } | null;
      return (detail?.contracts ?? []).filter(c => ids.has(c.termId));
    });
    const unique = [...new Map(contracts.map(c => [c.termId, c])).values()];
    const recipients = (await loadInvoiceRecipients(tx, companyId, [invoice.customerId])).get(invoice.customerId);
    monthlyContext = { contractName: unique.map(c => `${c.seasonLabel} · ${c.form}`).join("; "),
      contracts: unique.map(({ termId: _, ...contract }) => contract),
      recipientCount: recipients?.defaultTo.length ?? 0, termsLabel: invoice.termsLabel };
  }
  return json<InvoiceDetailDto>({ ...invoice, number: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq),
    ...jobContext,
    ...(original && snapshot ? { supplementalContext: { original: invoiceSourceLink(original),
      estimateId: snapshot.id, estimateNumber: snapshot.number, version: snapshot.version } } : {}),
    supplementalInvoices: supplements.map(invoiceSourceLink),
    revisions: family, revisionSends: sends, revisionChanges,
    ...((invoice.status !== "draft" || invoice.supersedesInvoiceId && hasJobSource) && invoice.workLocationSnapshot ? {
      workLocationLabel: (invoice.workLocationSnapshot as { name?: string }).name || null,
      workLocationDescription: (invoice.workLocationSnapshot as { address?: string }).address || null,
    } : {}),
    ...(monthlyContext ? { monthlyContext } : {}),
    lastSentAt: lastSent?.sentAt ?? null, lastSentTo: lastSent?.to ?? [],
    markedSent,
    customerName: customer.name, lines, lineCount: lines.length,
    billsThrough: context.owner && context.owner.id !== invoice.customerId
      ? { customerId: context.owner.id, name: context.owner.name } : null,
    propertyAddress: propertyAddress(customer),
    unpricedCount: lines.filter(l => l.amountCents === null).length,
    lastPushError: lastPush?.errorCode ? { code: lastPush.errorCode, message: lastPush.errorMessage ?? "QuickBooks operation failed" } : null,
    pushReadiness: readiness,
  });
}
export async function readInvoice(companyId: string, id: string): Promise<InvoiceDetailDto> {
  // A consistent snapshot prevents a concurrent edit from mixing header and lines.
  return db.transaction(async tx => {
    const invoice = requireInvoice((await tx.select().from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, id))))[0]);
    return invoicePayload(tx, companyId, invoice);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
/** Title, customer name or PREFIX-seq, with LIKE wildcards taken literally. Shared with header search. */
export function invoiceSearchCondition(input: string) {
  const search = `%${input.replace(/[\\%_]/g, "\\$&")}%`;
  return or(ilike(invoices.title, search), ilike(customers.name, search),
    ilike(sql`${invoices.invoicePrefix} || '-' || ${invoices.invoiceSeq}::text`, search))!;
}
export async function listInvoices(companyId: string, input: InvoiceListQuery): Promise<InvoiceListItemDto[]> {
  const filters = [eq(invoices.companyId, companyId)];
  // Cancelled attempts are history, not a replacement for the effective row.
  // An open draft is the current workspace; its issued predecessor remains effective.
  filters.push(currentInvoiceRow());
  if (input.status) filters.push(eq(invoices.status, input.status));
  if (input.customerId) filters.push(eq(invoices.customerId, input.customerId));
  if (input.prefix) filters.push(eq(invoices.invoicePrefix, input.prefix));
  if (input.search) filters.push(invoiceSearchCondition(input.search));
  const parent = alias(customers, "invoice_list_parent");
  const rows = await db.select({ invoice: invoices, customerName: customers.name, customer: customers, parent,
    sourceTotalProblem: sql<{ expectedCents: number; actualCents: number } | null>`(
      SELECT jsonb_build_object('expectedCents', (e.detail->'acceptedEstimate'->>'totalCents')::integer,
        'actualCents', (invoices.pre_tax_total_cents - invoices.fuel_surcharge_cents))
      FROM invoice_events e WHERE e.company_id = invoices.company_id AND e.invoice_id = invoices.id
      AND e.kind = 'job_source_created' AND e.detail->'acceptedEstimate'->>'totalCents' IS NOT NULL
      AND (e.detail->'acceptedEstimate'->>'totalCents')::integer <> (invoices.pre_tax_total_cents - invoices.fuel_surcharge_cents)
      AND NOT EXISTS (SELECT 1 FROM invoice_events a WHERE a.company_id = invoices.company_id AND a.invoice_id = invoices.id
        AND a.kind = 'estimate_total_acknowledged'
        AND a.detail->>'expectedCents' = e.detail->'acceptedEstimate'->>'totalCents'
        AND (a.detail->>'actualCents')::integer = (invoices.pre_tax_total_cents - invoices.fuel_surcharge_cents)
        AND length(trim(a.detail->>'note')) > 0)
      ORDER BY e.created_at LIMIT 1)`,
    lastSent: sql<{ sentAt: string; to: string[] } | null>`(SELECT jsonb_build_object('sentAt', s.sent_at, 'to', s.to_addresses)
      FROM invoice_sends s WHERE s.company_id = invoices.company_id AND s.invoice_id = invoices.id
      AND s.revision = invoices.revision AND s.status = 'sent' ORDER BY s.sent_at DESC LIMIT 1)`,
  }).from(invoices)
    .innerJoin(customers, and(eq(customers.id, invoices.customerId), eq(customers.companyId, companyId)))
    .leftJoin(parent, and(eq(parent.id, customers.parentCustomerId), eq(parent.companyId, companyId)))
    .where(and(...filters)).orderBy(desc(invoices.updatedAt), asc(invoices.id));
  const lines = rows.length ? await db.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId),
    inArray(invoiceLines.invoiceId, rows.map(r => r.invoice.id)))) : [];
  const byInvoice = new Map<string, typeof lines>();
  for (const line of lines) {
    const group = byInvoice.get(line.invoiceId) ?? []; group.push(line); byInvoice.set(line.invoiceId, group);
  }
  const progressEstimateIds = [...new Set(
    rows
      .filter(r => r.invoice.billingStage != null && r.invoice.progressEstimateId != null)
      .map(r => r.invoice.progressEstimateId!),
  )];
  const progressEstById = new Map<string, { estimateNumber: string; ticketId: string | null }>();
  const progressOrdinalByInvoiceId = new Map<string, number>();
  if (progressEstimateIds.length) {
    const estRows = await db.select({
      id: estimates.id,
      estimateNumber: estimates.estimateNumber,
      ticketId: estimates.ticketId,
    }).from(estimates).where(and(eq(estimates.companyId, companyId), inArray(estimates.id, progressEstimateIds)));
    for (const e of estRows) progressEstById.set(e.id, { estimateNumber: e.estimateNumber, ticketId: e.ticketId });

    const seqRows = await db.select({
      id: invoices.id,
      progressEstimateId: invoices.progressEstimateId,
      billingStage: invoices.billingStage,
    }).from(invoices).where(and(
      eq(invoices.companyId, companyId),
      inArray(invoices.progressEstimateId, progressEstimateIds),
      currentInvoiceRow(),
      inArray(invoices.status, ["draft", "issued"]),
      eq(invoices.billingStage, "progress"),
    )).orderBy(asc(invoices.invoiceSeq), asc(invoices.revision), asc(invoices.id));
    const countByEst = new Map<string, number>();
    for (const s of seqRows) {
      if (!s.progressEstimateId) continue;
      const next = (countByEst.get(s.progressEstimateId) ?? 0) + 1;
      countByEst.set(s.progressEstimateId, next);
      progressOrdinalByInvoiceId.set(s.id, next);
    }
  }
  return Promise.all(rows.map(async ({ invoice, customerName, customer, parent, lastSent, sourceTotalProblem }) => {
    const members = byInvoice.get(invoice.id) ?? [];
    const readiness = pushReadiness({ ...computeInvoiceTotals(members, versionDiscounts(invoice), invoiceSurchargeSetting(invoice)), lines: members,
      preTaxTotalCents: invoice.preTaxTotalCents, qboCustomerId: qboOwner(customer, parent).qboCustomerId });
    const mismatch = invoice.supplementsInvoiceId || invoice.billingStage != null
      ? await estimateTotalProblem(db, companyId, invoice.id, invoiceGoodsTotalCents(invoice))
      : sourceTotalProblem ? { code: "ESTIMATE_TOTAL_MISMATCH" as const, ...sourceTotalProblem } : null;
    if (mismatch) { readiness.problems.unshift(mismatch); readiness.ready = false; }
    let progressBadge: InvoiceProgressBadgeDto | null = null;
    if (invoice.billingStage && invoice.progressEstimateId) {
      const estMeta = progressEstById.get(invoice.progressEstimateId);
      if (estMeta) {
        progressBadge = {
          stage: invoice.billingStage,
          progressNumber: invoice.billingStage === "progress" ? (progressOrdinalByInvoiceId.get(invoice.id) ?? 1) : null,
          estimateId: invoice.progressEstimateId,
          estimateNumber: estMeta.estimateNumber,
          ticketId: estMeta.ticketId,
        };
      }
    }
    return json<InvoiceListItemDto>({
    ...invoice, customerName, lineCount: members.length, unpricedCount: members.filter(l => l.amountCents === null).length,
    lastSentAt: lastSent?.sentAt ?? null, lastSentTo: lastSent?.to ?? [],
    // The list retains its two-query draft summary. Authoritative push gates are
    // evaluated on the detail and again inside the serialized push claim.
    pushReadiness: readiness,
    progressBadge,
    number: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq),
  });
  }));
}
export function propertyAddress(customer: { street: string | null; city: string | null; state: string | null; zip: string | null }): string {
  return [customer.street, [customer.city, customer.state, customer.zip].filter(Boolean).join(" ")].filter(Boolean).join("\n");
}
export async function readInvoiceEvents(companyId: string, id: string): Promise<InvoiceEventDto[]> {
  requireInvoice((await db.select({ id: invoices.id }).from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.id, id))))[0]);
  return json<InvoiceEventDto[]>(await db.select().from(invoiceEvents)
    .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, id)))
    .orderBy(desc(invoiceEvents.createdAt), desc(invoiceEvents.id)));
}
