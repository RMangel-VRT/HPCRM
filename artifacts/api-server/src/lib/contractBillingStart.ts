import { and, eq, inArray, sql } from "drizzle-orm";
import { invoices } from "@workspace/db";
import type { Reader } from "./contractCenterPersistence";

/** First month the CRM actually billed contracts. Derived, never stored: drafts,
 * cancelled and void invoices don't count. Null blocks and reports nothing. */
export async function contractBillingStart(reader: Reader, companyId: string): Promise<string | null> {
  const [row] = await reader.select({ month: sql<string | null>`min(${invoices.periodMonth})::text` }).from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.kind, "monthly"),
      inArray(invoices.status, ["issued", "superseded"])));
  return row?.month ?? null;
}
