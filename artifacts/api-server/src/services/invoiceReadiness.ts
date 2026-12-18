import { and, eq } from "drizzle-orm";
import { customers, qboConnections, qboCustomerCache, qboCustomerReviews, qboItemCache, qboUmbrellaItems } from "@workspace/db";
import type { InvoiceCategory, InvoicePushReadiness } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { isQboWriteEnabled } from "./qboClient";
import { supportedItem } from "./qboItems";
import { loadInvoiceRecipients } from "./invoiceRecipients";

export async function invoiceQboContext(tx: AppTransaction | typeof db, companyId: string, customerId: string) {
  const [customer] = await tx.select().from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
  const [connection] = await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId));
  const bindings = await tx.select().from(qboUmbrellaItems).where(eq(qboUmbrellaItems.companyId, companyId));
  const cache = await tx.select().from(qboItemCache).where(eq(qboItemCache.companyId, companyId));
  const byId = new Map(cache.map(c => [c.qboId, c]));
  const items: Partial<Record<InvoiceCategory, string>> = {};
  for (const binding of bindings) {
    const item = binding.qboItemId ? byId.get(binding.qboItemId) : null;
    if (item?.active && supportedItem(item.type) && binding.qboSyncedAt) items[binding.key] = item.qboId;
  }
  if (!items.plants && items.landscape_materials) items.plants = items.landscape_materials;
  const reviews = await tx.select({ id: qboCustomerReviews.id }).from(qboCustomerReviews).where(and(
    eq(qboCustomerReviews.companyId, companyId), eq(qboCustomerReviews.customerId, customerId), eq(qboCustomerReviews.status, "open")));
  const [remote] = customer?.qboCustomerId ? await tx.select({ active: qboCustomerCache.active }).from(qboCustomerCache)
    .where(and(eq(qboCustomerCache.companyId, companyId), eq(qboCustomerCache.qboId, customer.qboCustomerId))) : [];
  return { customer, connection, items, writeEnabled: await isQboWriteEnabled(companyId, tx),
    customerClean: !!connection?.customerBaselineAt && customer?.qboSyncState === "in_sync" && !reviews.length && remote?.active !== false,
    hasBillingEmail: !!(await loadInvoiceRecipients(tx, companyId, [customerId])).get(customerId)?.defaultTo.length };
}
export function extendInvoiceReadiness(base: InvoicePushReadiness, categories: readonly InvoiceCategory[],
  context: Awaited<ReturnType<typeof invoiceQboContext>>, fuelSurchargeCents = 0,
  frozen?: Partial<Record<InvoiceCategory, string>> | null): InvoicePushReadiness {
  const problems = [...base.problems], warnings = [...base.warnings];
  const required = fuelSurchargeCents > 0 ? [...categories, "fees_surcharges" as const] : categories;
  // RC2: keys in the invoice's frozen item map keep their original item, so
  // only keys new to the invoice need a current binding.
  const missing = [...new Set(required.filter(c => !frozen?.[c] && !context.items[c]))];
  if (missing.length) problems.push({ code: "CATEGORY_NOT_LINKED", categories: missing });
  if (context.connection?.status !== "connected") problems.push({ code: "QBO_NOT_CONNECTED" });
  if (!context.writeEnabled) problems.push({ code: "QBO_WRITE_OFF" });
  if (context.customer?.qboCustomerId && !context.customerClean) problems.push({ code: "CUSTOMER_NOT_SYNCED" });
  if (!context.hasBillingEmail) warnings.push({ code: "NO_BILLING_EMAIL" });
  return { ready: !problems.length, problems, warnings };
}
