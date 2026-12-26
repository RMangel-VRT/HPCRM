import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { customers, invoiceLines, invoices } from "@workspace/db";
import { formatInvoiceNumber, type RevenueByTradeCellDto, type RevenueByTradeLineDto,
  type RevenueByTradeReportDto } from "@workspace/db/invoice-contracts";
import { POSTING_KEY_META, reportCategoryLabel, type PostingKey } from "@workspace/db/revenue-grid";
import { db, type AppTransaction } from "../db";
import { splitLaborDiscount } from "./invoiceQboBody";
import { invoiceSurchargeLabel } from "./invoiceSurcharge";

/** RC4: what issued CRM invoices billed in one month, by trade and type. Cell
 * amounts follow buildInvoiceQboBody: line amounts, less the same labor-discount
 * split, plus the fuel surcharge on fees_surcharges. The total discount stays
 * separate. Only `issued` rows count, so a revised invoice counts once (the old
 * revision stays issued until the new one replaces it). Read-only. */
export async function revenueByTradeReport(companyId: string, month: string): Promise<RevenueByTradeReportDto> {
  return db.transaction(async tx => (await readRevenueByTrade(tx, companyId, month)).report,
    { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** The report plus the invoices behind it (RC5 reads their frozen item maps). */
export async function readRevenueByTrade(tx: AppTransaction, companyId: string, month: string) {
  const [year, mm] = month.split("-").map(Number);
  const start = `${month}-01`;
  const end = mm === 12 ? `${year + 1}-01-01` : `${year}-${String(mm + 1).padStart(2, "0")}-01`;
  const rows = await tx.select({ invoice: invoices, customerName: customers.name }).from(invoices)
    .innerJoin(customers, and(eq(customers.companyId, companyId), eq(customers.id, invoices.customerId)))
    .where(and(eq(invoices.companyId, companyId), eq(invoices.status, "issued"),
      gte(invoices.txnDate, start), lt(invoices.txnDate, end)))
    .orderBy(asc(invoices.invoicePrefix), asc(invoices.invoiceSeq), asc(invoices.id));
  const lines = rows.length ? await tx.select().from(invoiceLines)
    .where(and(eq(invoiceLines.companyId, companyId), inArray(invoiceLines.invoiceId, rows.map(r => r.invoice.id))))
    .orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.id)) : [];
  const byInvoice = new Map<string, typeof lines>();
  for (const line of lines) byInvoice.set(line.invoiceId, [...byInvoice.get(line.invoiceId) ?? [], line]);

  const cells = new Map<string, RevenueByTradeCellDto>();
  const add = (entry: RevenueByTradeLineDto) => {
    const { trade, type } = POSTING_KEY_META[entry.category];
    const key = `${trade}:${type}`;
    const cell = cells.get(key) ?? { trade, type, amountCents: 0, lines: [] };
    cell.amountCents += entry.amountCents;
    cell.lines.push(entry);
    cells.set(key, cell);
  };
  let discountCents = 0, notInQuickBooksCount = 0, differsInQuickBooksCount = 0;
  for (const { invoice, customerName } of rows) {
    const own = byInvoice.get(invoice.id) ?? [];
    const head = { invoiceId: invoice.id, invoiceNumber: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq), customerName };
    for (const line of own) add({ ...head, id: line.id, kind: "line", description: line.description,
      category: line.category, reportCategory: reportCategoryLabel(line.category, line.reportCategory),
      amountCents: line.amountCents ?? 0 });
    const synthetic = (kind: "labor_discount" | "fuel_surcharge", category: PostingKey, description: string, amountCents: number) =>
      add({ ...head, id: `${invoice.id}:${kind}:${category}`, kind, category, description,
        reportCategory: reportCategoryLabel(category), amountCents });
    for (const share of splitLaborDiscount(own, invoice.laborDiscountCents))
      synthetic("labor_discount", share.category, invoice.laborDiscountLabel || "Labor discount", -share.shareCents);
    if (invoice.fuelSurchargeCents > 0)
      synthetic("fuel_surcharge", "fees_surcharges", invoiceSurchargeLabel(invoice), invoice.fuelSurchargeCents);
    discountCents += invoice.totalDiscountCents;
    if (!invoice.qboInvoiceId || invoice.qboState === "not_pushed" || invoice.qboState === "error") notInQuickBooksCount++;
    else if (invoice.qboState === "mismatch" || invoice.qboState === "drift" || invoice.paymentState === "voided_in_qbo") differsInQuickBooksCount++;
  }
  const report: RevenueByTradeReportDto = { month, cells: [...cells.values()], discountCents, invoiceCount: rows.length,
    notInQuickBooksCount, differsInQuickBooksCount };
  return { report, invoices: rows };
}
