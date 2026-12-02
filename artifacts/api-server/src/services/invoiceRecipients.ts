import { and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { customers, qboCustomerCache, type Customer } from "@workspace/db";
import { parseInvoiceRecipients } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { billsThroughParent } from "./customerBilling";

type Reader = AppTransaction | typeof db;
export interface InvoiceRecipients {
  defaultTo: string[]; billingCustomerId: string; billingCustomerName: string; sendMonthlyStatement: boolean;
}
/** A nonempty CRM list is authoritative, even if legacy invalid entries filter out.
 * Never revive a stale QuickBooks email merely because CRM validation filtered it. */
export function projectInvoiceRecipients(customer: Customer, parent: Customer | undefined, cachedEmail?: string | null): InvoiceRecipients {
  const owner = billsThroughParent(customer, parent) ? parent! : customer;
  return {
    defaultTo: parseInvoiceRecipients(owner.billingEmails.length ? owner.billingEmails.join(";") : cachedEmail),
    billingCustomerId: owner.id, billingCustomerName: owner.name, sendMonthlyStatement: owner.sendMonthlyStatement,
  };
}
/** Bulk company-scoped resolver shared by preview, readiness, run and send-list.
 * Optional IDs keep single-invoice reads bounded; parents and cache are fetched in bulk. */
export async function loadInvoiceRecipients(reader: Reader, companyId: string, ids?: string[]) {
  if (ids && !ids.length) return new Map<string, InvoiceRecipients>();
  const parent = alias(customers, "invoice_recipient_parent");
  const parentCache = alias(qboCustomerCache, "invoice_recipient_parent_cache");
  const records = await reader.select({ customer: customers, parent, email: qboCustomerCache.email, parentEmail: parentCache.email })
    .from(customers)
    .leftJoin(parent, and(eq(parent.companyId, companyId), eq(parent.id, customers.parentCustomerId)))
    .leftJoin(qboCustomerCache, and(eq(qboCustomerCache.companyId, companyId), eq(qboCustomerCache.qboId, customers.qboCustomerId)))
    .leftJoin(parentCache, and(eq(parentCache.companyId, companyId), eq(parentCache.qboId, parent.qboCustomerId)))
    .where(and(eq(customers.companyId, companyId), ids ? inArray(customers.id, ids) : undefined));
  return new Map(records.map(({ customer: c, parent: p, email, parentEmail }) => [c.id,
    projectInvoiceRecipients(c, p ?? undefined, billsThroughParent(c, p ?? undefined) ? parentEmail : email)]));
}
