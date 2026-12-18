import { and, asc, count, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { invoices, invoiceLines, qboUmbrellaItems } from "@workspace/db";
import { formatInvoiceNumber, type InvoiceCategory } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";

type Reader = AppTransaction | typeof db;
type ItemMap = Partial<Record<InvoiceCategory, string>>;

/** RC2: issued invoices that posted to QuickBooks but have no frozen item map yet. */
const unfrozenIssued = (companyId: string) => and(eq(invoices.companyId, companyId), eq(invoices.status, "issued"),
  isNotNull(invoices.qboInvoiceId), isNull(invoices.qboItemMap));

export async function countUnfrozenIssuedInvoices(companyId: string, tx: Reader = db): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(invoices).where(unfrozenIssued(companyId));
  return Number(row?.n ?? 0);
}

/** Item-link changes and the freeze share one company lock, so a rebind can
 * never interleave with the bindings a freeze batch reads. */
export async function lockQboItems(tx: AppTransaction, companyId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`qbo-items:${companyId}`},0))`);
}

/** Current bound item per key, by identity (active or not), with the RC1 plants fallback. */
export async function currentItemBindings(tx: Reader, companyId: string): Promise<ItemMap> {
  const rows = await tx.select({ key: qboUmbrellaItems.key, qboItemId: qboUmbrellaItems.qboItemId })
    .from(qboUmbrellaItems).where(eq(qboUmbrellaItems.companyId, companyId));
  const items: ItemMap = {};
  for (const row of rows) if (row.qboItemId) items[row.key] = row.qboItemId;
  if (!items.plants && items.landscape_materials) items.plants = items.landscape_materials;
  return items;
}

export const FREEZE_BATCH_SIZE = 200;
export interface FreezeReport { frozen: number; alreadyFrozen: number; missingBinding: string[]; remaining: number }

/** Admin-run, idempotent: fills qbo_item_map for issued invoices that lack one
 * using current bindings. Invoices with a key that has no binding are left
 * unfrozen and reported, so linking that key and re-running completes them. */
export async function freezeIssuedInvoiceItems(companyId: string, batchSize = FREEZE_BATCH_SIZE): Promise<FreezeReport> {
  const [already] = await db.select({ n: count() }).from(invoices).where(and(eq(invoices.companyId, companyId),
    eq(invoices.status, "issued"), isNotNull(invoices.qboInvoiceId), isNotNull(invoices.qboItemMap)));
  let frozen = 0, cursor = "";
  const missingBinding: string[] = [];
  for (;;) {
    const batch = await db.transaction(async tx => {
      await lockQboItems(tx, companyId);
      const rows = await tx.select({ id: invoices.id, prefix: invoices.invoicePrefix, seq: invoices.invoiceSeq,
        fuelSurchargeCents: invoices.fuelSurchargeCents }).from(invoices)
        .where(and(unfrozenIssued(companyId), gt(invoices.id, cursor))).orderBy(asc(invoices.id)).limit(batchSize);
      if (!rows.length) return null;
      const bindings = await currentItemBindings(tx, companyId);
      const lines = await tx.select({ invoiceId: invoiceLines.invoiceId, category: invoiceLines.category }).from(invoiceLines)
        .where(and(eq(invoiceLines.companyId, companyId), inArray(invoiceLines.invoiceId, rows.map(r => r.id))));
      let done = 0;
      const missing: string[] = [];
      for (const row of rows) {
        const keys = new Set<InvoiceCategory>(lines.filter(l => l.invoiceId === row.id).map(l => l.category));
        if (row.fuelSurchargeCents > 0) keys.add("fees_surcharges");
        const map: ItemMap = {};
        let complete = true;
        for (const key of keys) {
          if (bindings[key]) map[key] = bindings[key]; else complete = false;
        }
        if (!complete) { missing.push(formatInvoiceNumber(row.prefix, row.seq)); continue; }
        const updated = await tx.update(invoices).set({ qboItemMap: map })
          .where(and(eq(invoices.companyId, companyId), eq(invoices.id, row.id), isNull(invoices.qboItemMap)))
          .returning({ id: invoices.id });
        done += updated.length;
      }
      return { last: rows[rows.length - 1].id, done, missing };
    });
    if (!batch) break;
    frozen += batch.done;
    missingBinding.push(...batch.missing);
    cursor = batch.last;
  }
  return { frozen, alreadyFrozen: Number(already?.n ?? 0), missingBinding, remaining: await countUnfrozenIssuedInvoices(companyId) };
}
