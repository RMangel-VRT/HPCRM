import { and, eq } from "drizzle-orm";
import { customers, type Customer } from "@workspace/db";
import type { AppTransaction, db } from "../db";
import { billsThroughParent } from "./customerBilling";

/** The record whose QuickBooks customer an invoice for `customer` posts to.
 * An unusable parent never throws here: the customer stays its own owner. */
export function qboOwner(customer: Customer, parent: Customer | null | undefined): Customer {
  return parent && billsThroughParent(customer, parent) ? parent : customer;
}
/** Company-scoped read of an invoice customer and its QuickBooks owner. */
export async function resolveQboCustomer(reader: AppTransaction | typeof db, companyId: string, customerId: string) {
  const read = async (id: string) => (await reader.select().from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, id))))[0];
  const customer = await read(customerId);
  const parent = customer?.parentCustomerId ? await read(customer.parentCustomerId) : undefined;
  return { customer, owner: customer && qboOwner(customer, parent) };
}
