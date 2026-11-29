import { and, eq, desc, asc, or, ilike, sql, inArray } from "drizzle-orm";
import { invoices, invoiceLines, invoiceEvents, invoiceQboPushes, invoiceSends, customers, qboCustomerCache, type Invoice } from "@workspace/db";
import { formatInvoiceNumber, parseInvoiceRecipients, type InvoiceListQuery, type InvoiceDetailDto, type InvoiceListItemDto, type InvoiceEventDto } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { requireInvoice } from "./invoiceErrors";
import { pushReadiness, computeInvoiceTotals } from "./invoiceMath";
import { versionDiscounts } from "@workspace/db/estimate-math";
import { invoiceQboContext, extendInvoiceReadiness } from "./invoiceReadiness";

type Reader = AppTransaction | typeof db;
/** One consistent JSON boundary for direct service callers and HTTP responses. */
function json<T>(value: unknown): T { return JSON.parse(JSON.stringify(value)) as T; }
export async function invoicePayload(tx: Reader, companyId: string, invoice: Invoice): Promise<InvoiceDetailDto> {
  const customer = requireInvoice((await tx.select({ name: customers.name, qboCustomerId: customers.qboCustomerId,
    street: customers.street, city: customers.city, state: customers.state, zip: customers.zip })
    .from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, invoice.customerId))))[0]);
  const lines = await tx.select().from(invoiceLines)
    .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoice.id)))
    .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.createdAt), asc(invoiceLines.id));
  const context = await invoiceQboContext(tx, companyId, invoice.customerId);
  const [lastPush] = await tx.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.companyId, companyId),
    eq(invoiceQboPushes.invoiceId, invoice.id), eq(invoiceQboPushes.revision, invoice.revision)))
    .orderBy(desc(invoiceQboPushes.updatedAt)).limit(1);
  const [lastSent] = invoice.status !== "draft" ? await tx.select({ sentAt: invoiceSends.sentAt, to: invoiceSends.toAddresses })
    .from(invoiceSends).where(and(eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, invoice.id),
      eq(invoiceSends.revision, invoice.revision), eq(invoiceSends.status, "sent"))).orderBy(desc(invoiceSends.sentAt)).limit(1) : [];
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
    const [cached] = customer.qboCustomerId ? await tx.select({ email: qboCustomerCache.email }).from(qboCustomerCache)
      .where(and(eq(qboCustomerCache.companyId, companyId), eq(qboCustomerCache.qboId, customer.qboCustomerId))).limit(1) : [];
    monthlyContext = { contractName: unique.map(c => `${c.seasonLabel} · ${c.form}`).join("; "),
      contracts: unique.map(({ termId: _, ...contract }) => contract),
      recipientCount: parseInvoiceRecipients(cached?.email).length, termsLabel: invoice.termsLabel };
  }
  return json<InvoiceDetailDto>({ ...invoice, number: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq),
    ...(monthlyContext ? { monthlyContext } : {}),
    lastSentAt: lastSent?.sentAt ?? null, lastSentTo: lastSent?.to ?? [],
    customerName: customer.name, lines, lineCount: lines.length,
    propertyAddress: propertyAddress(customer),
    unpricedCount: lines.filter(l => l.amountCents === null).length,
    lastPushError: lastPush?.errorCode ? { code: lastPush.errorCode, message: lastPush.errorMessage ?? "QuickBooks operation failed" } : null,
    pushReadiness: extendInvoiceReadiness(pushReadiness({ ...computeInvoiceTotals(lines, versionDiscounts(invoice)), lines,
      preTaxTotalCents: invoice.preTaxTotalCents, qboCustomerId: customer.qboCustomerId }), lines.map(l => l.category), context),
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
export async function listInvoices(companyId: string, input: InvoiceListQuery): Promise<InvoiceListItemDto[]> {
  const filters = [eq(invoices.companyId, companyId)];
  if (input.status) filters.push(eq(invoices.status, input.status));
  if (input.customerId) filters.push(eq(invoices.customerId, input.customerId));
  if (input.prefix) filters.push(eq(invoices.invoicePrefix, input.prefix));
  if (input.search) {
    const search = `%${input.search.replace(/[\\%_]/g, "\\$&")}%`;
    filters.push(or(ilike(invoices.title, search), ilike(customers.name, search),
      ilike(sql`${invoices.invoicePrefix} || '-' || ${invoices.invoiceSeq}::text`, search))!);
  }
  const rows = await db.select({ invoice: invoices, customerName: customers.name, qboCustomerId: customers.qboCustomerId,
    lastSent: sql<{ sentAt: string; to: string[] } | null>`(SELECT jsonb_build_object('sentAt', s.sent_at, 'to', s.to_addresses)
      FROM invoice_sends s WHERE s.company_id = invoices.company_id AND s.invoice_id = invoices.id
      AND s.revision = invoices.revision AND s.status = 'sent' ORDER BY s.sent_at DESC LIMIT 1)`,
  }).from(invoices)
    .innerJoin(customers, and(eq(customers.id, invoices.customerId), eq(customers.companyId, companyId)))
    .where(and(...filters)).orderBy(desc(invoices.updatedAt), asc(invoices.id));
  const lines = rows.length ? await db.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId),
    inArray(invoiceLines.invoiceId, rows.map(r => r.invoice.id)))) : [];
  const byInvoice = new Map<string, typeof lines>();
  for (const line of lines) {
    const group = byInvoice.get(line.invoiceId) ?? []; group.push(line); byInvoice.set(line.invoiceId, group);
  }
  return rows.map(({ invoice, customerName, qboCustomerId, lastSent }) => {
    const members = byInvoice.get(invoice.id) ?? [];
    return json<InvoiceListItemDto>({
    ...invoice, customerName, lineCount: members.length, unpricedCount: members.filter(l => l.amountCents === null).length,
    lastSentAt: lastSent?.sentAt ?? null, lastSentTo: lastSent?.to ?? [],
    // The list retains its two-query draft summary. Authoritative push gates are
    // evaluated on the detail and again inside the serialized push claim.
    pushReadiness: pushReadiness({ ...computeInvoiceTotals(members, versionDiscounts(invoice)), lines: members,
      preTaxTotalCents: invoice.preTaxTotalCents, qboCustomerId }),
    number: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq),
  });
  });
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
