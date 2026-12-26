import { and, eq, inArray } from "drizzle-orm";
import { estimateQuickItems, estimateServiceCategories, hardscapeCatalogItems, irrigationCatalogItems,
  plantCatalogItems, type TicketWorkLine } from "@workspace/db";
import type { db, AppTransaction } from "../db";

/** RC4: resolves each recorded-work line's catalog category from its `catalogRef`
 * (which catalog it points at follows the line type). Returns null when unknown;
 * the caller then falls back to the posting key's label. Labor picked from the
 * rate card is stored as a custom line whose name already is the rate label. */
export async function workLineReportCategories(tx: AppTransaction | typeof db, companyId: string,
  lines: readonly TicketWorkLine[]): Promise<(line: TicketWorkLine) => string | null> {
  const found = new Map<string, string>();
  const refs = (type: TicketWorkLine["lineType"]) => lines.flatMap(l => l.lineType === type && l.catalogRef ? [l.catalogRef] : []);
  const plants = refs("plant"), hardscape = refs("hardscape"), irrigation = refs("irrigation");
  const quick = [...refs("service"), ...refs("equipment"), ...refs("fee")];
  if (plants.length) for (const row of await tx.select({ id: plantCatalogItems.id }).from(plantCatalogItems)
    .where(and(eq(plantCatalogItems.companyId, companyId), inArray(plantCatalogItems.id, plants)))) found.set(`plant:${row.id}`, "Plants");
  if (hardscape.length) for (const row of await tx.select({ id: hardscapeCatalogItems.id, category: hardscapeCatalogItems.category }).from(hardscapeCatalogItems)
    .where(and(eq(hardscapeCatalogItems.companyId, companyId), inArray(hardscapeCatalogItems.id, hardscape)))) found.set(`hardscape:${row.id}`, row.category);
  if (irrigation.length) for (const row of await tx.select({ id: irrigationCatalogItems.id, category: irrigationCatalogItems.category }).from(irrigationCatalogItems)
    .where(and(eq(irrigationCatalogItems.companyId, companyId), inArray(irrigationCatalogItems.id, irrigation)))) found.set(`irrigation:${row.id}`, row.category);
  if (quick.length) for (const row of await tx.select({ id: estimateQuickItems.id, kind: estimateQuickItems.kind,
    label: estimateQuickItems.label, service: estimateServiceCategories.name }).from(estimateQuickItems)
    .leftJoin(estimateServiceCategories, and(eq(estimateServiceCategories.companyId, companyId),
      eq(estimateServiceCategories.id, estimateQuickItems.serviceCategoryId)))
    .where(and(eq(estimateQuickItems.companyId, companyId), inArray(estimateQuickItems.id, quick)))) {
    const category = row.kind === "service" ? row.service : row.kind === "fee" ? row.label : "Equipment";
    if (category) found.set(`${row.kind}:${row.id}`, category);
  }
  return line => found.get(`${line.lineType}:${line.catalogRef}`) ?? (line.lineType === "custom" && line.catalogRef ? line.name : null);
}
