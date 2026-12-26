import { z } from "zod/v4";
import { isCalendarDate } from "./schema/calendarDate";
import type { InvoiceCategory, InvoiceDetailDto, InvoicePrefix, InvoiceStatus } from "./invoiceContracts";

export const monthlyRunInput = z.object({
  month: z.string().regex(/^\d{4}-\d{2}-01$/).refine(isCalendarDate),
}).strict();
export const componentCategoryInput = z.object({
  components: z.array(z.string().trim().min(1).max(150)).min(1).max(6000),
  category: z.enum(["grounds_contract", "chemical_contract", "snow_contract"]),
}).strict();
export type MonthlyExceptionReason = "customer_unlinked" | "needs_review" | "category_missing" | "unsigned" | "already_billed" | "schedule_conflict" | "renewal_draft";
export interface MonthlySource {
  paymentId: string; termId: string; agreementId: string; customerId: string; customerName: string;
  seasonLabel: string; form: string; billingType: string; component: string; isFee: boolean;
  amountCents: number; po: string | null; reviewNote: string | null;
}
export interface MonthlyException extends MonthlySource {
  reasons: MonthlyExceptionReason[]; invoiceNumber?: string;
}
export interface MonthlyReadyLine extends MonthlySource { category: InvoiceCategory }
export interface MonthlyRunGroup {
  key: string; customerId: string; customerName: string; prefix: "MA" | "SN";
  lines: MonthlyReadyLine[]; amountCents: number; poNumber: string | null; memo: string | null;
  contractName: string; recipientCount: number; termsLabel: string | null;
}
export interface MonthlyRunDto {
  month: string; period: string; groups: MonthlyRunGroup[]; exceptions: MonthlyException[];
  snowTmCount: number; invoices: InvoiceDetailDto[];
  /** First month billed in the CRM; earlier months can't be run. Null until one is issued. */
  billingStartMonth: string | null; beforeBillingStart: boolean;
  totals: { invoiceCount: number; maCount: number; snCount: number; amountCents: number; needsAttention: number };
}
export interface MonthlyCreateResult {
  created: number; skipped: number; waiting: number; errors: Array<{ customerId: string; error: string }>;
}
export interface UnbilledContractMonth {
  month: string;
  /** Current month, with no live (draft or issued) monthly invoice yet. */
  notRun: boolean;
  ready: Array<{ customerId: string; customerName: string; prefix: "MA" | "SN"; amountCents: number;
    components: string[]; issuedInvoiceNumber: string | null }>;
  blocked: MonthlyException[];
}
export interface UnbilledContractDto { billingStartMonth: string | null; months: UnbilledContractMonth[]; count: number }
/** Review projection only: never composes HTML or reads/renders PDFs. */
export interface MonthlySendListRow {
  id: string; number: string; customerId: string; customerName: string; amountCents: number;
  contractName: string; defaultTo: string[]; billingCustomerId: string; billingCustomerName: string;
  sendMonthlyStatement: boolean; deliveryState: string; lastSentAt: string | null;
  blocked: string | null; lastError: string | null;
}
/** SB3 storm send list row: MonthlySendListRow plus draft/issued status and invoice title. */
export interface StormSendListRow extends MonthlySendListRow {
  status: InvoiceStatus;
  title: string;
  invoicePrefix: InvoicePrefix;
}
