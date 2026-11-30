import { and, eq, inArray, or } from "drizzle-orm";
import { invoices, qboConnections, qboCustomerCache } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { qboRequest } from "./qboClient";
import { logQboDiagnostic, qboNoReplySummary, qboUnexpectedReply, readQboReply } from "./qboDiagnostics";
import { dollarsCents } from "./invoiceQboBody";
import { isCalendarDate } from "@workspace/db/invoice-contracts";

export interface ExternalInvoice {
  id: string; number: string; date: string; amountCents: number; balanceCents: number;
  customerId: string; customerName: string; lines: { description: string; amountCents: number }[];
}
export function monthBounds(month: string) {
  const [year, m] = month.split("-").map(Number);
  return { start: month, end: `${m === 12 ? year + 1 : year}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01` };
}
export function externalInvoice(raw: Record<string, unknown>, names: Map<string, string>): ExternalInvoice {
  const ref = raw.CustomerRef as { value?: string } | undefined;
  if (typeof raw.Id !== "string" || !/^[A-Za-z0-9_-]+$/.test(raw.Id) || typeof raw.DocNumber !== "string" || !raw.DocNumber.trim()
    || typeof raw.TxnDate !== "string" || !isCalendarDate(raw.TxnDate) || !ref?.value || !names.has(ref.value)
    || !Array.isArray(raw.Line)) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const lines = raw.Line.flatMap((line: Record<string, unknown>) => {
    if (line.DetailType !== "SalesItemLineDetail" && line.DetailType !== "DiscountLineDetail") return [];
    return [{ description: typeof line.Description === "string" ? line.Description : "",
      amountCents: dollarsCents(line.Amount) * (line.DetailType === "DiscountLineDetail" ? -1 : 1) }];
  });
  const amountCents = dollarsCents(raw.TotalAmt), balanceCents = dollarsCents(raw.Balance);
  if (balanceCents > amountCents) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  return { id: raw.Id, number: raw.DocNumber, date: raw.TxnDate, amountCents, balanceCents,
    customerId: ref.value, customerName: names.get(ref.value)!, lines };
}
/** Whole-entity QBO reads only; query every cached direct branch as well as the master.
 * Exclude ALL CRM-owned remote IDs, not just this month's or this customer's. */
export async function readExternalInvoices(companyId: string, customerQboId: string | null, month: string,
  tx: Pick<AppTransaction, "select"> = db, request = qboRequest, expected?: { realmId: string; environment: string }) {
  if (!customerQboId) throw new InvoiceError(409, "STATEMENT_CUSTOMER_NOT_LINKED");
  const conn = requireInvoice((await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId)))[0]);
  if (conn.status !== "connected") throw new InvoiceError(409, "STATEMENT_QBO_UNAVAILABLE");
  if (expected && (expected.realmId !== conn.realmId || expected.environment !== conn.environment))
    throw new InvoiceError(409, "STATEMENT_QBO_BINDING_CHANGED");
  const cached = await tx.select().from(qboCustomerCache).where(and(eq(qboCustomerCache.companyId, companyId),
    or(eq(qboCustomerCache.qboId, customerQboId), eq(qboCustomerCache.parentQboId, customerQboId))));
  const names = new Map(cached.map(c => [c.qboId, c.qboId === customerQboId ? "" : c.displayName]));
  names.set(customerQboId, "");
  const ids = [...names.keys()];
  if (ids.some(id => !/^[A-Za-z0-9_-]+$/.test(id))) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const owned = await tx.select({ id: invoices.qboInvoiceId }).from(invoices).where(eq(invoices.companyId, companyId));
  const excluded = new Set(owned.map(i => i.id).filter(Boolean));
  const bounds = monthBounds(month), result = new Map<string, ExternalInvoice>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    for (let start = 1; ; start += 1000) {
      const query = `SELECT * FROM Invoice WHERE CustomerRef IN (${ids.slice(offset, offset + 100).map(id => `'${id}'`).join(",")}) AND TxnDate >= '${bounds.start}' AND TxnDate < '${bounds.end}' STARTPOSITION ${start} MAXRESULTS 1000`;
      const context = { companyId, operation: "statement_read", qboCustomerId: customerQboId, month };
      let response: Response;
      try { response = await request(companyId, "GET", `/query?query=${encodeURIComponent(query)}`, undefined, conn); }
      catch (error) { logQboDiagnostic(context, qboNoReplySummary(error, "statement_read")); throw error; }
      // Diagnostics are log-only; codes and thrown types stay exactly as before.
      const reply = await readQboReply(response, "statement_read");
      if (reply.diagnostic) logQboDiagnostic(context, reply.diagnostic);
      if (!response.ok) throw new InvoiceError(502, "STATEMENT_QBO_READ_FAILED");
      if (reply.parseError) throw reply.parseError;
      const body = reply.body as { Fault?: unknown; QueryResponse?: { Invoice?: Record<string, unknown>[] } };
      if (body.Fault || !body.QueryResponse || (body.QueryResponse.Invoice !== undefined && !Array.isArray(body.QueryResponse.Invoice)))
        throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
      const rows = body.QueryResponse.Invoice ?? [];
      for (const row of rows) {
        if (excluded.has(String(row.Id))) continue;
        const invoice = externalInvoice(row, names);
        if (invoice.date < bounds.start || invoice.date >= bounds.end) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
        result.set(invoice.id, invoice);
      }
      if (rows.length < 1000) break;
      if (start > 100_000) throw new InvoiceError(502, "STATEMENT_QBO_READ_FAILED");
    }
  }
  return { invoices: [...result.values()], connection: { realmId: conn.realmId, environment: conn.environment } };
}
export async function fetchExternalPdf(companyId: string, invoice: { id: string; number: string },
  connection: { realmId: string; environment: string }, request = qboRequest) {
  if (!/^[A-Za-z0-9_-]+$/.test(invoice.id)) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const context = { companyId, operation: "statement_pdf", qboInvoiceId: invoice.id, invoiceNumber: invoice.number };
  try {
    let response: Response;
    try { response = await request(companyId, "GET", `/invoice/${invoice.id}/pdf`, undefined, connection, { accept: "application/pdf" }); }
    catch (error) { logQboDiagnostic(context, qboNoReplySummary(error, "statement_pdf")); throw error; }
    if (!response.ok) {
      logQboDiagnostic(context, (await readQboReply(response, "statement_pdf")).diagnostic!);
      throw new Error("PDF response failed");
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      logQboDiagnostic(context, qboUnexpectedReply({ status: response.status, tid: response.headers.get("intuit_tid") }, "statement_pdf", "a PDF"));
      throw new Error("Invalid PDF bytes");
    }
    return buffer;
  } catch {
    throw new StatementPdfError(invoice.number);
  }
}
export class StatementPdfError extends InvoiceError {
  constructor(public invoiceNumber: string) { super(502, "STATEMENT_EXTERNAL_PDF_FAILED"); }
}
