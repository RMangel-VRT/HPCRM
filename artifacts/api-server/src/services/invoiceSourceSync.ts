import { and, eq, inArray } from "drizzle-orm";
import { invoiceLines, tickets, type Invoice } from "@workspace/db";
import { formatInvoiceNumber } from "@workspace/db/invoice-contracts";
import type { AppTransaction } from "../db";

/** Sole Invoice Center ticket-number mirror writer. No feeders are created here. */
export async function invoiceSourceSync(tx: AppTransaction, invoice: Invoice, action: "issue" | "void") {
  const lines = await tx.select({ id: invoiceLines.sourceId }).from(invoiceLines).where(and(
    eq(invoiceLines.companyId, invoice.companyId), eq(invoiceLines.invoiceId, invoice.id), eq(invoiceLines.sourceType, "ticket")));
  const ids = lines.flatMap(l => l.id ? [l.id] : []);
  if (!ids.length) return;
  const number = formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq);
  await tx.update(tickets).set({ invoiceNumber: action === "issue" ? number : null }).where(and(
    eq(tickets.companyId, invoice.companyId), inArray(tickets.id, ids),
    ...(action === "void" ? [eq(tickets.invoiceNumber, number)] : [])));
}
