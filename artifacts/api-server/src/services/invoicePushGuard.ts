import { and, eq, inArray, sql } from "drizzle-orm";
import { invoiceQboPushes, invoices } from "@workspace/db";
import type { AppTransaction } from "../db";
import { InvoiceError } from "./invoiceErrors";

/** Once a write may have escaped, draft edits/cancellation must not change its facts. */
export async function assertInvoiceNotClaimed(tx: AppTransaction, companyId: string, id: string) {
  const attempts = await tx.select().from(invoiceQboPushes).where(and(
    eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, id), inArray(invoiceQboPushes.operation, ["create", "update"])));
  if (attempts.some(a => a.status !== "failed" || a.errorCode === "QBO_OUTCOME_UNKNOWN"))
    throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
}
export async function invoiceOperationLock(tx: AppTransaction, companyId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`qbo-invoices:${companyId}`},0))`);
}
export async function assertNoOpenRevision(tx: AppTransaction, companyId: string, id: string) {
  const [open] = await tx.select({ id: invoices.id }).from(invoices).where(and(
    eq(invoices.companyId, companyId), eq(invoices.supersedesInvoiceId, id), eq(invoices.status, "draft"))).limit(1);
  if (open) throw new InvoiceError(409, "REVISION_IN_PROGRESS");
}
export async function assertInvoiceNotClaimedForRevision(tx: AppTransaction, companyId: string, id: string) {
  const attempts = await tx.select().from(invoiceQboPushes).where(and(
    eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, id),
    inArray(invoiceQboPushes.operation, ["update", "void"])));
  if (attempts.some(a => a.status === "pending" || a.errorCode === "QBO_OUTCOME_UNKNOWN"))
    throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
}
