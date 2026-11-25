import { and, eq } from "drizzle-orm";
import { invoiceQboPushes } from "@workspace/db";
import type { AppTransaction } from "../db";
import { InvoiceError } from "./invoiceErrors";

/** Once a write may have escaped, draft edits/cancellation must not change its facts. */
export async function assertInvoiceNotClaimed(tx: AppTransaction, companyId: string, id: string) {
  const attempts = await tx.select().from(invoiceQboPushes).where(and(
    eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, id), eq(invoiceQboPushes.operation, "create")));
  if (attempts.some(a => a.status !== "failed" || a.errorCode === "QBO_OUTCOME_UNKNOWN"))
    throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
}
