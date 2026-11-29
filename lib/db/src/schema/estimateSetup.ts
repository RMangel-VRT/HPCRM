import { sql } from "drizzle-orm";
import { pgTable, varchar, text, integer, boolean, timestamp, uniqueIndex, index, check, foreignKey } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { companies } from "./schema";
import { ESTIMATE_UNITS } from "../estimateUnits";
export { ESTIMATE_UNITS, normalizeEstimateUnit, formatEstimateUnit } from "../estimateUnits";

export const UMBRELLA_KEYS = ["plants", "landscape_materials", "irrigation_materials", "landscape_labor", "irrigation_labor", "fees_surcharges"] as const;
export const CONTRACT_ITEM_KEYS = ["grounds_contract", "chemical_contract", "snow_contract", "snow_services"] as const;
export const QBO_ITEM_KEYS = [...UMBRELLA_KEYS, ...CONTRACT_ITEM_KEYS] as const;
export const CONTRACT_ITEM_DEFAULTS = [
  { key: "grounds_contract", label: "Contract - Grounds Maintenance", description: "Monthly grounds contract billing." },
  { key: "chemical_contract", label: "Contract - Chemical", description: "Monthly chemical contract billing." },
  { key: "snow_contract", label: "Contract - Snow", description: "Monthly snow contract billing." },
  { key: "snow_services", label: "Snow - Per Event", description: "Per-event snow services; reserved for future billing." },
] as const;
export const UMBRELLA_DEFAULTS = [
  { key: "plants", label: "Plants", description: "Trees, shrubs, perennials and other plant material." },
  { key: "landscape_materials", label: "Landscape Materials", description: "Mulch, soil, rock, pavers and other landscape materials." },
  { key: "irrigation_materials", label: "Irrigation Materials", description: "Irrigation parts, pipe, fittings and controllers." },
  { key: "landscape_labor", label: "Landscape Labor", description: "Landscape labor and equipment charges." },
  { key: "irrigation_labor", label: "Irrigation Labor", description: "Irrigation installation, service and repair labor." },
  { key: "fees_surcharges", label: "Fees & Surcharges", description: "Disposal, delivery, permits and other fees or surcharges." },
] as const;
export const QUICK_ITEM_UNITS = ESTIMATE_UNITS;
export const QUICK_ITEM_KINDS = ["equipment", "fee", "service"] as const;
export const quickItemFields = {
  kind: z.enum(QUICK_ITEM_KINDS),
  label: z.string().trim().min(1).max(200),
  defaultUnit: z.enum(QUICK_ITEM_UNITS),
  defaultRateCents: z.number().int().min(0).max(2147483647).nullable().optional(),
  umbrellaKey: z.enum(UMBRELLA_KEYS),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(-2147483648).max(2147483647),
  serviceCategoryId: z.string().trim().min(1).max(200).nullable().optional(),
};
const optionalUmbrella = z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(UMBRELLA_KEYS).optional());
export const createQuickItemSchema = z.object({
  ...quickItemFields, defaultUnit: quickItemFields.defaultUnit.optional(),
  umbrellaKey: optionalUmbrella, isActive: quickItemFields.isActive.default(true),
  sortOrder: quickItemFields.sortOrder.default(0),
}).strict().superRefine((v, ctx) => {
  if ((v.kind === "service") !== !!v.serviceCategoryId) ctx.addIssue({ code: "custom", path: ["serviceCategoryId"], message: "Services require a category; other kinds cannot have one" });
});
export const patchQuickItemSchema = z.object(quickItemFields).partial().strict();

const categoryFields = {
  name: z.string().trim().min(1).max(100),
  defaultUmbrellaKey: z.enum(UMBRELLA_KEYS),
  defaultUnit: z.enum(QUICK_ITEM_UNITS),
  sortOrder: z.number().int().min(-2147483648).max(2147483647),
  isActive: z.boolean(),
};
export const createServiceCategorySchema = z.object({
  ...categoryFields, defaultUmbrellaKey: categoryFields.defaultUmbrellaKey.default("landscape_labor"),
   defaultUnit: categoryFields.defaultUnit.default("1,000 SF"),
  sortOrder: categoryFields.sortOrder.default(0), isActive: categoryFields.isActive.default(true),
}).strict();
export const patchServiceCategorySchema = z.object(categoryFields).partial().strict();
export const SERVICE_CATEGORY_DEFAULTS = [
  { name: "General Landscape", defaultUmbrellaKey: "landscape_labor", defaultUnit: "1,000 SF", sortOrder: 0 },
  { name: "Chemical Treatments", defaultUmbrellaKey: "landscape_labor", defaultUnit: "1,000 SF", sortOrder: 1 },
] as const;
export const estimateServiceCategories = pgTable("estimate_service_categories", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  name: text("name").notNull(),
  defaultUmbrellaKey: text("default_umbrella_key").notNull().$type<typeof UMBRELLA_KEYS[number]>(),
  defaultUnit: text("default_unit").notNull().$type<typeof QUICK_ITEM_UNITS[number]>(),
  sortOrder: integer("sort_order").notNull().default(0), isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("estimate_service_categories_company_name_idx").on(t.companyId, sql`lower(${t.name})`),
  check("estimate_service_categories_name_check", sql`${t.name} = trim(${t.name}) AND length(${t.name}) BETWEEN 1 AND 100`),
  check("estimate_service_categories_key_check", sql`${t.defaultUmbrellaKey} IN ('plants','landscape_materials','irrigation_materials','landscape_labor','irrigation_labor','fees_surcharges')`),
  check("estimate_service_categories_unit_v3_check", sql`${t.defaultUnit} IN ('SF','LF','1,000 SF','HR','DAY','WEEK','EA','FLAT','GAL','CU. YD','LB','BAG','TON','IN. DBH')`),
  foreignKey({ name: "estimate_service_categories_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);

export const qboUmbrellaItems = pgTable("qbo_umbrella_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  key: text("key").notNull().$type<typeof QBO_ITEM_KEYS[number]>(),
  label: text("label").notNull(), description: text("description"),
  qboItemId: varchar("qbo_item_id"), qboItemName: text("qbo_item_name"), qboItemType: text("qbo_item_type"),
  qboSyncedAt: timestamp("qbo_synced_at"), sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("qbo_umbrella_items_company_key_idx").on(t.companyId, t.key),
  check("qbo_umbrella_items_key_v2_check", sql`${t.key} IN ('plants','landscape_materials','irrigation_materials','landscape_labor','irrigation_labor','fees_surcharges','grounds_contract','chemical_contract','snow_contract','snow_services')`),
  check("qbo_umbrella_items_qbo_item_type_check", sql`${t.qboItemType} IN ('Service','NonInventory')`),
  foreignKey({ name: "qbo_umbrella_items_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);
export const qboItemCache = pgTable("qbo_item_cache", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  qboId: varchar("qbo_id").notNull(), name: text("name").notNull(), type: text("type").notNull(),
  incomeAccountName: text("income_account_name"), active: boolean("active").notNull().default(true),
  fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("qbo_item_cache_company_qbo_idx").on(t.companyId, t.qboId),
  foreignKey({ name: "qbo_item_cache_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);
export const estimateQuickItems = pgTable("estimate_quick_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  kind: text("kind").notNull().$type<typeof QUICK_ITEM_KINDS[number]>(), label: text("label").notNull(),
  serviceCategoryId: varchar("service_category_id"),
   defaultUnit: text("default_unit").notNull().default("HR").$type<typeof QUICK_ITEM_UNITS[number]>(),
  defaultRateCents: integer("default_rate_cents"), umbrellaKey: text("umbrella_key").notNull().$type<typeof UMBRELLA_KEYS[number]>(),
  isActive: boolean("is_active").notNull().default(true), sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("estimate_quick_items_company_idx").on(t.companyId, t.kind),
  uniqueIndex("estimate_quick_items_company_label_idx").on(t.companyId, sql`lower(${t.label})`),
  check("estimate_quick_items_kind_v2_check", sql`${t.kind} IN ('equipment','fee','service')`),
  check("estimate_quick_items_category_check", sql`(${t.kind} = 'service') = (${t.serviceCategoryId} IS NOT NULL)`),
  check("estimate_quick_items_unit_v3_check", sql`${t.defaultUnit} IN ('SF','LF','1,000 SF','HR','DAY','WEEK','EA','FLAT','GAL','CU. YD','LB','BAG','TON','IN. DBH')`),
  check("estimate_quick_items_default_rate_cents_check", sql`${t.defaultRateCents} >= 0`),
  check("estimate_quick_items_label_check", sql`length(trim(${t.label})) > 0`),
  check("estimate_quick_items_umbrella_key_check", sql`${t.umbrellaKey} IN ('plants','landscape_materials','irrigation_materials','landscape_labor','irrigation_labor','fees_surcharges')`),
  foreignKey({ name: "estimate_quick_items_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "estimate_quick_items_service_category_id_fkey", columns: [t.serviceCategoryId], foreignColumns: [estimateServiceCategories.id] }).onDelete("restrict"),
]);
export type EstimateQuickItem = typeof estimateQuickItems.$inferSelect;
export type QboUmbrellaItem = typeof qboUmbrellaItems.$inferSelect;
export type QboItemCache = typeof qboItemCache.$inferSelect;

/** Classification owner only; Contract Center retains payment timing and amounts. */
export const invoiceComponentCategories = pgTable("invoice_component_categories", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  component: text("component").notNull(),
  category: text("category").notNull().$type<"grounds_contract" | "chemical_contract" | "snow_contract">(),
}, (t) => [
  uniqueIndex("invoice_component_categories_company_name_idx").on(t.companyId, t.component),
  check("invoice_component_categories_name_check", sql`${t.component} = trim(${t.component}) AND length(${t.component}) BETWEEN 1 AND 150`),
  check("invoice_component_categories_category_check", sql`${t.category} IN ('grounds_contract','chemical_contract','snow_contract')`),
  foreignKey({ name: "invoice_component_categories_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);
