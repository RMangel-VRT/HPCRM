import { dollarsCents } from "./invoiceQboBody";
import { InvoiceError } from "./invoiceErrors";
import { isCalendarDate } from "@workspace/db/invoice-contracts";

/** No rounding or float arithmetic: QuickBooks decimal boundary to integer cents. */
export function paymentMirrors(raw: Record<string, unknown>) {
  if (typeof raw.Id !== "string" || !raw.Id || typeof raw.SyncToken !== "string" ||
    (raw.DueDate != null && (typeof raw.DueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.DueDate) || !isCalendarDate(raw.DueDate))))
    throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const totalCents = dollarsCents(raw.TotalAmt), balanceCents = dollarsCents(raw.Balance);
  if (balanceCents > totalCents) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const paymentState = totalCents === 0 && balanceCents === 0 ? "voided_in_qbo"
    : balanceCents === 0 && totalCents > 0 ? "paid"
    : balanceCents < totalCents ? "partial" : "unpaid";
  return { totalCents, balanceCents, paymentState, dueDate: (raw.DueDate ?? null) as string | null } as const;
}
