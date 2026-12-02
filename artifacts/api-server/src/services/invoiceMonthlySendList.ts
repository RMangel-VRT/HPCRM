import { and, desc, eq, inArray } from "drizzle-orm";
import { customers, invoices, invoiceEvents, invoiceLines, invoiceSends, invoiceQboPushes } from "@workspace/db";
import { monthlyRunInput, formatInvoiceNumber, type MonthlySendListRow } from "@workspace/db/invoice-contracts";
import { db } from "../db";
import { loadInvoiceRecipients } from "./invoiceRecipients";
import { invoiceContractNames } from "./invoiceContractNames";

/** One bounded set of bulk reads, no invoicePayload, composer, storage or renderer.
 * Keep issued predecessors visible while a revision draft blocks delivery. */
export async function monthlySendList(companyId: string, rawMonth: string): Promise<MonthlySendListRow[]> {
  const { month } = monthlyRunInput.parse({ month: rawMonth });
  return db.transaction(async tx => {
    const records = await tx.select({ invoice: invoices, customerName: customers.name }).from(invoices)
      .innerJoin(customers, and(eq(customers.id, invoices.customerId), eq(customers.companyId, companyId)))
      .where(and(eq(invoices.companyId, companyId), eq(invoices.kind, "monthly"),
        eq(invoices.periodMonth, month), eq(invoices.status, "issued"))).orderBy(customers.name, invoices.invoiceSeq);
    if (!records.length) return [];
    const ids = records.map(r => r.invoice.id);
    const recipients = await loadInvoiceRecipients(tx, companyId, [...new Set(records.map(r => r.invoice.customerId))]);
    const history = await tx.select().from(invoiceSends).where(and(eq(invoiceSends.companyId, companyId),
      inArray(invoiceSends.invoiceId, ids))).orderBy(desc(invoiceSends.createdAt), desc(invoiceSends.id));
    const events = await tx.select().from(invoiceEvents).where(and(eq(invoiceEvents.companyId, companyId),
      inArray(invoiceEvents.invoiceId, ids), inArray(invoiceEvents.kind, ["monthly_sources_added", "send_failed"])))
      .orderBy(desc(invoiceEvents.createdAt), desc(invoiceEvents.id));
    const labels = await tx.select({ invoiceId: invoiceLines.invoiceId, label: invoiceLines.sourceLabel }).from(invoiceLines)
      .where(and(eq(invoiceLines.companyId, companyId), inArray(invoiceLines.invoiceId, ids), eq(invoiceLines.sourceType, "term_billing_month")));
    const revisions = await tx.select({ predecessor: invoices.supersedesInvoiceId }).from(invoices).where(and(
      eq(invoices.companyId, companyId), eq(invoices.status, "draft"), inArray(invoices.supersedesInvoiceId, ids)));
    const blockedWrites = await tx.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.companyId, companyId),
      inArray(invoiceQboPushes.invoiceId, ids), inArray(invoiceQboPushes.operation, ["void", "update"])));
    return records.map(({ invoice: i, customerName }) => {
      const attempts = history.filter(h => h.invoiceId === i.id);
      const pending = attempts.find(h => h.status === "pending" || h.status === "uncertain");
      const sent = attempts.filter(h => h.status === "sent" && h.sentAt).sort((a, b) => b.sentAt!.getTime() - a.sentAt!.getTime())[0];
      const blocked = pending ? pending.status === "uncertain" ? "INVOICE_EMAIL_DELIVERY_UNCERTAIN" : "INVOICE_EMAIL_IN_PROGRESS"
        : sent || i.deliveryState === "sent" ? "INVOICE_ALREADY_SENT"
        : revisions.some(r => r.predecessor === i.id) ? "REVISION_IN_PROGRESS"
        : blockedWrites.some(p => p.invoiceId === i.id && (p.status === "pending" || p.errorCode === "QBO_OUTCOME_UNKNOWN")) ? "INVOICE_NOT_ISSUED"
        : !i.pdfObjectKey ? "PDF_NOT_READY"
        : i.balanceCents == null || i.taxCents == null || !i.dueDate ? "INVOICE_EMAIL_MIRROR_MISSING" : null;
      const ownEvents = events.filter(e => e.invoiceId === i.id);
      const names = ownEvents.filter(e => e.kind === "monthly_sources_added").flatMap(e => {
        const detail = e.detail as { contracts?: { seasonLabel: string }[]; contractNames?: string[] } | null;
        return detail?.contracts?.length ? detail.contracts.map(c => c.seasonLabel) : detail?.contractNames ?? [];
      });
      const failed = ownEvents.find(e => e.kind === "send_failed");
      const code = (failed?.detail as { errorCode?: string } | null)?.errorCode;
      return { id: i.id, number: formatInvoiceNumber(i.invoicePrefix, i.invoiceSeq), customerId: i.customerId, customerName,
        amountCents: i.totalCents ?? i.preTaxTotalCents,
        contractName: invoiceContractNames(names.length ? names : labels.filter(l => l.invoiceId === i.id).flatMap(l => l.label ? [l.label] : [])),
        ...recipients.get(i.customerId)!, deliveryState: i.deliveryState, lastSentAt: sent?.sentAt?.toISOString() ?? null,
        blocked, lastError: i.deliveryState === "failed" ? code ?? "INVOICE_EMAIL_FAILED" : null };
    });
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
