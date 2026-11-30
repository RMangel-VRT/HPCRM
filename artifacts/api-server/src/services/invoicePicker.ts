import { and, asc, eq } from "drizzle-orm";
import { plantCatalogItems } from "@workspace/db";
import { db } from "../db";

/**
 * IC12: read-only plant rows for the invoice line search, in the same grouped shape the
 * Plant Library list returns (without enrichment, which the picker never shows). Invoice
 * users who carry the billing tag may lack Plant Library access; this read is invoice-authorized.
 */
export async function listInvoicePickerPlants(companyId: string, search: string) {
  const rows = await db.select().from(plantCatalogItems)
    .where(and(eq(plantCatalogItems.companyId, companyId), eq(plantCatalogItems.isActive, true)))
    .orderBy(asc(plantCatalogItems.commonName), asc(plantCatalogItems.sizeLabel));
  const lower = search.trim().toLowerCase();
  const groups = new Map<string, { varietyKey: string; commonName: string; botanicalName: string | null; category: string; sizes: {
    id: string; isActive: boolean; productCode: string; sizeCode: string | null; sizeLabel: string; onHand: number; salePrice: string | null; wholesaleCost: string | null;
  }[] }>();
  for (const r of rows) {
    if (lower && !r.commonName.toLowerCase().includes(lower) && !(r.botanicalName?.toLowerCase().includes(lower) ?? false)) continue;
    let g = groups.get(r.varietyKey);
    if (!g) { g = { varietyKey: r.varietyKey, commonName: r.commonName, botanicalName: r.botanicalName, category: r.category, sizes: [] }; groups.set(r.varietyKey, g); }
    g.sizes.push({ id: r.id, isActive: r.isActive, productCode: r.productCode, sizeCode: r.sizeCode, sizeLabel: r.sizeLabel,
      onHand: r.onHand, salePrice: r.salePrice, wholesaleCost: r.wholesaleCost });
  }
  return [...groups.values()];
}
