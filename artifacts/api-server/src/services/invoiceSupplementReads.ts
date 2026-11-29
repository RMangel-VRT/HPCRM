import { and, eq } from "drizzle-orm";
import { invoices, invoiceEvents, estimateVersions } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { estimateInvoiceAccounting } from "./invoiceChangeOrders";
import { changeOrderDifference } from "./invoiceChangeOrderMath";
import { InvoiceError } from "./invoiceErrors";
export { estimateInvoiceAccounting } from "./invoiceChangeOrders";
type Reader = AppTransaction | typeof db;

/** Review against this supplemental's accepted version and predecessor cohort.
 * Later obligations are excluded; baseline invoice revisions still count once. */
export async function changeOrderDifferenceForInvoice(tx: Reader, companyId: string, id: string) {
  const [invoice] = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, id)));
  if (!invoice?.supplementsInvoiceId) return null;
  const [event] = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(
    eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, id), eq(invoiceEvents.kind, "job_source_created")));
  const snapshot = (event?.detail as { acceptedEstimate?: { id: string; version: number } } | null)?.acceptedEstimate;
  if (!snapshot) return null;
  const [version] = await tx.select().from(estimateVersions).where(and(eq(estimateVersions.companyId, companyId),
    eq(estimateVersions.estimateId, snapshot.id), eq(estimateVersions.versionNumber, snapshot.version)));
  const total = version?.frozenTotalCents ?? version?.frozenSubtotalCents;
  if (total == null) return null;
  const [created] = await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents).where(and(
    eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, id), eq(invoiceEvents.kind, "supplement_created")));
  const cohort = (created?.detail as { baselineFamilies?: Array<{ prefix: string; seq: number }> } | null)?.baselineFamilies;
  if (!cohort) throw new InvoiceError(409, "SUPPLEMENT_BASELINE_UNAVAILABLE");
  const accounting = await estimateInvoiceAccounting(tx, companyId, snapshot.id);
  return changeOrderDifference(total, accounting.live.filter(i => cohort.some(f =>
    f.prefix === i.invoicePrefix && f.seq === i.invoiceSeq)));
}
