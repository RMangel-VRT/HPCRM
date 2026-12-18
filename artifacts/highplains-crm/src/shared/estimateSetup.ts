/** Frontend-safe mirror of lib/db/src/schema/estimateSetup.ts (no pg imports). Keep in sync. */
import { z } from "zod";
import { ESTIMATE_UNITS } from "../../../../lib/db/src/estimateUnits";
import {
  ESTIMATE_POSTING_KEYS,
  POSTING_KEYS,
  POSTING_KEY_META,
  type PostingKey,
} from "../../../../lib/db/src/revenueGrid";
export { ESTIMATE_UNITS, normalizeEstimateUnit, formatEstimateUnit } from "../../../../lib/db/src/estimateUnits";
export {
  REVENUE_TRADES,
  REVENUE_TYPES,
  POSTING_KEYS,
  POSTING_KEY_META,
  POSTING_GRID_ITEMS,
  ESTIMATE_POSTING_KEYS,
  INVOICE_ONLY_POSTING_KEYS,
  LABOR_POSTING_KEYS,
  TICKET_WORK_POSTING_KEYS,
  postingTrade,
  postingType,
  isLaborPostingKey,
  type RevenueTrade,
  type RevenueType,
  type PostingKey,
  type PostingKeyMeta,
} from "../../../../lib/db/src/revenueGrid";

export const UMBRELLA_KEYS = ESTIMATE_POSTING_KEYS;
export type UmbrellaKey = (typeof UMBRELLA_KEYS)[number];
/** QuickBooks items for contract billing; never offered in estimate pickers. */
export const CONTRACT_ITEM_KEYS = ["grounds_contract", "chemical_contract", "snow_contract", "snow_services"] as const;
export type ContractItemKey = (typeof CONTRACT_ITEM_KEYS)[number];
export const QBO_ITEM_KEYS = POSTING_KEYS;
export type QboItemKey = PostingKey;
export const UMBRELLA_DEFAULTS = UMBRELLA_KEYS.map((key) => ({
  key,
  label: POSTING_KEY_META[key].label,
  description: POSTING_KEY_META[key].description,
}));
export const QUICK_ITEM_UNITS = ESTIMATE_UNITS;
export type QuickItemUnit = (typeof QUICK_ITEM_UNITS)[number];
export const QUICK_ITEM_KINDS = ["equipment", "fee", "service"] as const;
export type QuickItemKind = (typeof QUICK_ITEM_KINDS)[number];
export const QBO_ITEM_TYPES = ["Service", "NonInventory"] as const;
export type QboItemType = (typeof QBO_ITEM_TYPES)[number];
export const QUICK_ITEM_LABEL_MAX = 200;
export const MAX_RATE_CENTS = 2147483647;

export const quickItemFields = {
  kind: z.enum(QUICK_ITEM_KINDS),
  label: z.string().trim().min(1).max(QUICK_ITEM_LABEL_MAX),
  defaultUnit: z.enum(QUICK_ITEM_UNITS),
  defaultRateCents: z.number().int().min(0).max(MAX_RATE_CENTS).nullable().optional(),
  umbrellaKey: z.enum(UMBRELLA_KEYS),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(-2147483648).max(2147483647),
  serviceCategoryId: z.string().trim().min(1).max(200).nullable().optional(),
};
export const patchQuickItemSchema = z.object(quickItemFields).partial().strict();
const optionalUmbrella = z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(UMBRELLA_KEYS).optional());
/** Mirrors the server: no transform; omitted unit/umbrella defaults are resolved by the server create service. */
export const createQuickItemSchema = z.object({
  ...quickItemFields, defaultUnit: quickItemFields.defaultUnit.optional(),
  umbrellaKey: optionalUmbrella, isActive: quickItemFields.isActive.default(true),
  sortOrder: quickItemFields.sortOrder.default(0), serviceCategoryId: quickItemFields.serviceCategoryId.optional(),
}).strict().superRefine((v, ctx) => {
  if ((v.kind === "service") !== !!v.serviceCategoryId) ctx.addIssue({ code: "custom", path: ["serviceCategoryId"], message: "Services require a category; other kinds cannot have one" });
});

export const SERVICE_CATEGORY_NAME_MAX = 100;
export interface EstimateServiceCategory {
  id: string; companyId: string; name: string; defaultUmbrellaKey: UmbrellaKey; defaultUnit: QuickItemUnit;
  sortOrder: number; isActive: boolean; createdAt?: string; updatedAt?: string; itemCount: number;
}

export interface EstimateQuickItem {
  id: string; companyId: string; kind: QuickItemKind; label: string; defaultUnit: QuickItemUnit;
  defaultRateCents: number | null; umbrellaKey: UmbrellaKey; isActive: boolean; sortOrder: number;
  serviceCategoryId?: string | null; serviceCategoryName?: string | null; serviceCategoryIsActive?: boolean | null;
  createdAt?: string; updatedAt?: string;
}
export interface QboUmbrellaItem {
  id: string; key: QboItemKey; label: string; description: string | null; qboItemId: string | null; qboItemName: string | null;
  qboItemType: QboItemType | string | null; qboSyncedAt: string | null; sortOrder: number;
  isActive: boolean; incomeAccountName?: string | null;
}
export interface QboItemCacheRow { qboId: string; name: string; type: string; incomeAccountName: string | null; active: boolean; fetchedAt: string }
