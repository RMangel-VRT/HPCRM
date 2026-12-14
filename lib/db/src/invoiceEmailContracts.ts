import { z } from "zod/v4";

export const invoiceEmailAddress = z.string().trim().max(254).email()
  .refine(value => !/[\s\u0000-\u001f\u007f]/u.test(value));
/** Validated, deduplicated projection; CRM billing emails own defaults. */
export function parseInvoiceRecipients(raw: string | null | undefined): string[] {
  const addresses = new Map<string, string>();
  for (const candidate of (raw ?? "").split(/[,;]/)) {
    const parsed = invoiceEmailAddress.safeParse(candidate);
    if (parsed.success && !addresses.has(parsed.data.toLowerCase()))
      addresses.set(parsed.data.toLowerCase(), parsed.data);
  }
  return [...addresses.values()];
}
export const invoiceEmailPreviewInput = z.object({
  subject: z.string().trim().min(1).max(255).refine(v => !/[\u0000-\u001f\u007f]/u.test(v)).optional(),
  note: z.string().max(10000).optional(),
}).strict();
export const invoiceEmailInput = invoiceEmailPreviewInput.extend({
  to: z.array(invoiceEmailAddress).min(1).max(50).transform(addresses =>
    parseInvoiceRecipients(addresses.join(";"))),
});
export const invoiceEmailTestInput = z.object({
  to: z.array(invoiceEmailAddress).min(1).max(5).transform(addresses =>
    parseInvoiceRecipients(addresses.join(";"))),
}).strict();
export interface InvoiceSendDto {
  id: string; toAddresses: string[]; subject: string | null; status: "pending" | "uncertain" | "sent" | "failed";
  sentAt: string | null; createdAt: string; sentById: string | null; communicationId: string | null;
}
export interface InvoiceSendPreviewDto {
  subject: string; preview: string; html: string; text: string; defaultTo: string[]; sender: string | null;
  attachment: { filename: string; size: number; photoCount?: number }; history: InvoiceSendDto[];
  blocked: "INVOICE_EMAIL_IN_PROGRESS" | "INVOICE_EMAIL_DELIVERY_UNCERTAIN" | null;
}
