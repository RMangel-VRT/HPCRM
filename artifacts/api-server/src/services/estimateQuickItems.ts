import { and, eq, getTableColumns } from "drizzle-orm";
import {
  ESTIMATE_POSTING_KEYS,
  estimateQuickItems,
  estimateServiceCategories,
  postingType,
  type PostingKey,
  type createQuickItemSchema,
  type patchQuickItemSchema,
  type QUICK_ITEM_KINDS,
} from "@workspace/db";
import type { z } from "zod/v4";
import { db, type AppTransaction } from "../db";
import { canonicalEstimateUnit } from "./estimateUnit";
import { activePostingKeySet } from "./qboItems";

function invalidCategory(): never {
  throw Object.assign(new Error("Choose an active service category from this company"), { status: 400 });
}
function invalidPostingKey(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}
function defaultEquipmentUmbrella(activeKeys: ReadonlySet<PostingKey>): PostingKey {
  if (activeKeys.has("landscape_equipment")) return "landscape_equipment";
  const activeEquip = ESTIMATE_POSTING_KEYS.find(k => postingType(k) === "equipment" && activeKeys.has(k));
  return activeEquip ?? "landscape_labor";
}
function validateQuickItemUmbrella(
  kind: typeof QUICK_ITEM_KINDS[number],
  umbrellaKey: PostingKey,
  activeKeys: ReadonlySet<PostingKey>,
  currentUmbrellaKey?: PostingKey,
) {
  if (kind === "fee") {
    if (umbrellaKey === "fees_surcharges") return;
    if (currentUmbrellaKey && umbrellaKey === currentUmbrellaKey) return;
    invalidPostingKey("Fee items must use Fees & Surcharges");
  }
  if (kind === "equipment") {
    if (postingType(umbrellaKey) === "equipment" && activeKeys.has(umbrellaKey)) return;
    if (currentUmbrellaKey && umbrellaKey === currentUmbrellaKey) return;
    const hasActiveEquipmentKey = ESTIMATE_POSTING_KEYS.some(k => postingType(k) === "equipment" && activeKeys.has(k));
    if (!hasActiveEquipmentKey && umbrellaKey === "landscape_labor") return;
    invalidPostingKey("Equipment items must use an active equipment posting key");
  }
  if (activeKeys.has(umbrellaKey)) return;
  if (currentUmbrellaKey && umbrellaKey === currentUmbrellaKey) return;
  invalidPostingKey("Choose an active posting key");
}
async function categoryFor(tx: AppTransaction, companyId: string, id: string) {
  const [category] = await tx.select().from(estimateServiceCategories).where(and(
    eq(estimateServiceCategories.companyId, companyId), eq(estimateServiceCategories.id, id),
  )).for("share");
  if (!category?.isActive) invalidCategory();
  return category;
}
export const estimateQuickCatalog = {
  list(companyId: string, kind?: typeof QUICK_ITEM_KINDS[number]) {
    return db.select({
      ...getTableColumns(estimateQuickItems),
      serviceCategoryName: estimateServiceCategories.name,
      serviceCategoryIsActive: estimateServiceCategories.isActive,
    }).from(estimateQuickItems).leftJoin(estimateServiceCategories, and(
      eq(estimateServiceCategories.id, estimateQuickItems.serviceCategoryId),
      eq(estimateServiceCategories.companyId, estimateQuickItems.companyId),
    )).where(and(eq(estimateQuickItems.companyId, companyId), kind ? eq(estimateQuickItems.kind, kind) : undefined))
      .orderBy(estimateQuickItems.sortOrder, estimateQuickItems.label);
  },
  async create(companyId: string, body: z.output<typeof createQuickItemSchema>) {
    return db.transaction(async tx => {
      if ((body.kind === "service") !== !!body.serviceCategoryId) invalidCategory();
      const [category, activeKeys] = await Promise.all([
        body.kind === "service" ? categoryFor(tx, companyId, body.serviceCategoryId!) : Promise.resolve(undefined),
        activePostingKeySet(companyId, tx),
      ]);
      const defaultKey = body.kind === "fee"
        ? "fees_surcharges"
        : body.kind === "service"
          ? category!.defaultUmbrellaKey
          : defaultEquipmentUmbrella(activeKeys);
      const umbrellaKey = body.umbrellaKey ?? defaultKey;
      validateQuickItemUmbrella(body.kind, umbrellaKey, activeKeys);
      const [row] = await tx.insert(estimateQuickItems).values({
        ...body, companyId, serviceCategoryId: body.serviceCategoryId ?? null,
        defaultUnit: canonicalEstimateUnit(body.defaultUnit ?? category?.defaultUnit ?? "HR"),
        umbrellaKey,
      }).returning();
      return row;
    });
  },
  async update(companyId: string, id: string, body: z.output<typeof patchQuickItemSchema>) {
    return db.transaction(async tx => {
      const where = and(eq(estimateQuickItems.companyId, companyId), eq(estimateQuickItems.id, id));
      const [current] = await tx.select().from(estimateQuickItems).where(where).for("update");
      if (!current) return undefined;
      const merged = { ...current, ...body };
      if ((merged.kind === "service") !== !!merged.serviceCategoryId) invalidCategory();
      // Do not strand existing members of inactive categories. Only new/reassigned
      // associations need an available category; ordinary edits retain captured defaults.
      if (merged.kind === "service" && (merged.serviceCategoryId !== current.serviceCategoryId || merged.kind !== current.kind)) {
        await categoryFor(tx, companyId, merged.serviceCategoryId!);
      }
      const activeKeys = await activePostingKeySet(companyId, tx);
      const kindChanged = merged.kind !== current.kind;
      const autoUmbrella = kindChanged && body.umbrellaKey === undefined
        ? (merged.kind === "fee"
            ? ("fees_surcharges" as const)
            : merged.kind === "equipment"
              ? defaultEquipmentUmbrella(activeKeys)
              : undefined)
        : undefined;
      const effectiveUmbrella = autoUmbrella ?? merged.umbrellaKey;
      validateQuickItemUmbrella(
        merged.kind,
        effectiveUmbrella,
        activeKeys,
        kindChanged ? undefined : current.umbrellaKey,
      );
      const [row] = await tx.update(estimateQuickItems).set({
        ...body,
        ...(autoUmbrella ? { umbrellaKey: autoUmbrella } : {}),
        updatedAt: new Date(),
      }).where(where).returning();
      return row;
    });
  },
};
