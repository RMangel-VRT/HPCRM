import { z } from "zod/v4";

export const statementMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(?:-01)?$/)
  .transform(v => `${v.slice(0, 7)}-01`);
export const buildStatementInput = z.object({ customerId: z.string().min(1), month: statementMonth }).strict();
export const statementSelectionInput = z.object({ included: z.boolean() }).strict();
export const statementSendInput = z.object({ to: z.array(z.string().trim().email()).min(1).max(25),
  subject: z.string().trim().min(1).max(255).refine(v => !/[\r\n]/u.test(v)).optional(),
  note: z.string().trim().max(5000).optional() }).strict();
export const statementPreviewInput = statementSendInput.omit({ to: true });
export interface StatementBranch {
  code: string; name: string; maintenanceCents: number; irrigationCents: number; projectsCents: number; totalCents: number;
}
export interface StatementInvoice {
  id: string; invoiceId: string | null; qboInvoiceId: string | null; number: string; included: boolean; sortOrder: number;
  source: "crm" | "quickbooks"; prefix: string | null; date: string | null; description: string;
  amountCents: number | null; balanceCents: number | null; missing: boolean; pdfReady: boolean;
}
export interface StatementDetail {
  id: string; companyId: string; customerId: string; customerName: string; customerAddress: string; periodMonth: string;
  number: string; status: "draft" | "sent"; displayStatus: "ready" | "sent" | "paid";
  sentAt: string | null; sentById: string | null; communicationId: string | null; pdfObjectKey: string | null;
  poNumber: string | null; invoices: StatementInvoice[]; branches: StatementBranch[]; unassignedCount: number;
  amountDueCents: number | null; crmCount: number; externalCount: number; locked: boolean;
  checks: { contractInvoicesInQuickBooks: boolean; externalFound: number; missingCount: number };
}
export interface StatementEmailPreview {
  subject: string; html: string; text: string; defaultTo: string[]; sender: string | null;
  attachments: { filename: string; source: "statement" | "crm" | "quickbooks" }[];
  blocked: string | null;
}
