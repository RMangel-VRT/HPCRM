import { invoiceGoodsTotalCents } from "@workspace/db/invoice-contracts";
import { and, eq } from "drizzle-orm";
import { tickets, invoiceLines, invoiceEvents, users } from "@workspace/db";
import { acknowledgeInvoiceDriftSchema } from "@workspace/db/invoice-contracts";
import { mutateDraft } from "./invoices";
import { invoiceJobIds, estimateTotalProblem } from "./invoiceJobSources";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { invoiceLineAmount } from "./invoiceMath";
import { companyToday } from "../lib/companyDay";

export async function applyInvoiceQuote(companyId: string, actorId: string, id: string) {
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const [line] = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId),
      eq(invoiceLines.invoiceId, id), eq(invoiceLines.sourceType, "ticket")));
    if (!line?.sourceId) throw new InvoiceError(409, "TICKET_SOURCE_REQUIRED");
    const job = requireInvoice((await tx.select().from(tickets).where(and(eq(tickets.companyId, companyId), eq(tickets.id, line.sourceId))))[0]);
    const [quoter] = job.quotedById ? await tx.select({ name: users.name }).from(users).where(eq(users.id, job.quotedById)) : [];
    const quantity = job.quotedPriceCents == null ? null : "1";
    await tx.update(invoiceLines).set({ quantity, rateCents: job.quotedPriceCents,
      amountCents: invoiceLineAmount(quantity, job.quotedPriceCents), rateSource: job.quotedPriceCents == null ? null : "quoted",
      sourceLabel: job.quotedPriceCents == null ? "Source job"
        : `Quoted by ${quoter?.name.trim().split(/\s+/)[0] || "Unknown"} · ${job.quotedAt ? companyToday(job.quotedAt) : "unknown"}`,
      updatedAt: new Date() }).where(eq(invoiceLines.id, line.id));
    await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId,
      kind: "quoted_price_applied", detail: { ticketId: job.id, quotedPriceCents: job.quotedPriceCents } });
  });
}
export async function acknowledgeEstimateTotal(companyId: string, actorId: string, id: string, raw: unknown) {
  const { note } = acknowledgeInvoiceDriftSchema.parse(raw);
  return mutateDraft(companyId, id, async ({ tx, invoice }) => {
    const mismatch = await estimateTotalProblem(tx, companyId, id, invoiceGoodsTotalCents(invoice));
    if (!mismatch) throw new InvoiceError(409, "NO_ESTIMATE_TOTAL_MISMATCH");
    await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId,
      kind: "estimate_total_acknowledged", detail: { ...mismatch, note } });
  });
}
