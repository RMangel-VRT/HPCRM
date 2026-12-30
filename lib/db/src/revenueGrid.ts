/** Driver-free single source of truth for the trade × type revenue posting grid. No database/Drizzle imports. */

export const REVENUE_TRADES = ["maintenance", "chemical", "snow", "landscape", "irrigation", "fees"] as const;
export type RevenueTrade = (typeof REVENUE_TRADES)[number];

export const REVENUE_TYPES = ["contract", "labor", "materials", "equipment", "all_in", "fee"] as const;
export type RevenueType = (typeof REVENUE_TYPES)[number];

export interface PostingKeyMeta {
  readonly key: PostingKey;
  readonly trade: RevenueTrade;
  readonly type: RevenueType;
  readonly label: string;
  readonly description: string;
  readonly documentLabel: string;
  readonly estimateEligible: boolean;
  readonly defaultActive: boolean;
}

/** All 20 posting keys. New keys are appended so existing sort orders never move. */
export const POSTING_KEYS = [
  "plants",
  "landscape_materials",
  "irrigation_materials",
  "landscape_labor",
  "irrigation_labor",
  "fees_surcharges",
  "grounds_contract",
  "chemical_contract",
  "snow_contract",
  "snow_services",
  "maintenance_labor",
  "maintenance_materials",
  "maintenance_equipment",
  "chemical_labor",
  "chemical_materials",
  "snow_materials",
  "snow_equipment",
  "landscape_equipment",
  "irrigation_equipment",
  "landscape_all_in",
] as const;
export type PostingKey = (typeof POSTING_KEYS)[number];

export const POSTING_KEY_META: Record<PostingKey, PostingKeyMeta> = {
  plants: {
    key: "plants",
    trade: "landscape",
    type: "materials",
    label: "Plants",
    description: "Trees, shrubs, perennials and other plant material.",
    documentLabel: "Plants",
    estimateEligible: true,
    defaultActive: true,
  },
  landscape_materials: {
    key: "landscape_materials",
    trade: "landscape",
    type: "materials",
    label: "Landscape Materials",
    description: "Mulch, soil, rock, pavers and other landscape materials.",
    documentLabel: "Landscape materials",
    estimateEligible: true,
    defaultActive: true,
  },
  irrigation_materials: {
    key: "irrigation_materials",
    trade: "irrigation",
    type: "materials",
    label: "Irrigation Materials",
    description: "Irrigation parts, pipe, fittings and controllers.",
    documentLabel: "Irrigation materials",
    estimateEligible: true,
    defaultActive: true,
  },
  landscape_labor: {
    key: "landscape_labor",
    trade: "landscape",
    type: "labor",
    label: "Landscape Labor",
    description: "Landscape labor and equipment charges.",
    documentLabel: "Landscape labor",
    estimateEligible: true,
    defaultActive: true,
  },
  irrigation_labor: {
    key: "irrigation_labor",
    trade: "irrigation",
    type: "labor",
    label: "Irrigation Labor",
    description: "Irrigation installation, service and repair labor.",
    documentLabel: "Irrigation labor",
    estimateEligible: true,
    defaultActive: true,
  },
  fees_surcharges: {
    key: "fees_surcharges",
    trade: "fees",
    type: "fee",
    label: "Fees & Surcharges",
    description: "Disposal, delivery, permits and other fees or surcharges.",
    documentLabel: "Fees",
    estimateEligible: true,
    defaultActive: true,
  },
  grounds_contract: {
    key: "grounds_contract",
    trade: "maintenance",
    type: "contract",
    label: "Contract - Grounds Maintenance",
    description: "Monthly grounds contract billing.",
    documentLabel: "Grounds maintenance",
    estimateEligible: false,
    defaultActive: true,
  },
  chemical_contract: {
    key: "chemical_contract",
    trade: "chemical",
    type: "contract",
    label: "Contract - Chemical",
    description: "Monthly chemical contract billing.",
    documentLabel: "Chemical",
    estimateEligible: false,
    defaultActive: true,
  },
  snow_contract: {
    key: "snow_contract",
    trade: "snow",
    type: "contract",
    label: "Contract - Snow",
    description: "Monthly snow contract billing.",
    documentLabel: "Snow contract",
    estimateEligible: false,
    defaultActive: true,
  },
  snow_services: {
    key: "snow_services",
    trade: "snow",
    type: "labor",
    label: "Snow - Per Event",
    description: "Per-event snow services; reserved for future billing.",
    documentLabel: "Snow services",
    estimateEligible: false,
    defaultActive: true,
  },
  maintenance_labor: {
    key: "maintenance_labor",
    trade: "maintenance",
    type: "labor",
    label: "Maintenance Labor",
    description: "Grounds maintenance labor charges.",
    documentLabel: "Maintenance labor",
    estimateEligible: true,
    defaultActive: false,
  },
  maintenance_materials: {
    key: "maintenance_materials",
    trade: "maintenance",
    type: "materials",
    label: "Maintenance Materials",
    description: "Grounds maintenance supplies and materials.",
    documentLabel: "Maintenance materials",
    estimateEligible: true,
    defaultActive: false,
  },
  maintenance_equipment: {
    key: "maintenance_equipment",
    trade: "maintenance",
    type: "equipment",
    label: "Maintenance Equipment",
    description: "Grounds maintenance equipment charges.",
    documentLabel: "Maintenance equipment",
    estimateEligible: true,
    defaultActive: false,
  },
  chemical_labor: {
    key: "chemical_labor",
    trade: "chemical",
    type: "labor",
    label: "Chemical Labor",
    description: "Chemical application and turf care labor.",
    documentLabel: "Chemical labor",
    estimateEligible: true,
    defaultActive: false,
  },
  chemical_materials: {
    key: "chemical_materials",
    trade: "chemical",
    type: "materials",
    label: "Chemical Materials",
    description: "Fertilizers, herbicides and chemical products.",
    documentLabel: "Chemical materials",
    estimateEligible: true,
    defaultActive: false,
  },
  snow_materials: {
    key: "snow_materials",
    trade: "snow",
    type: "materials",
    label: "Snow Materials",
    description: "Ice melt, salt and snow removal materials.",
    documentLabel: "Snow materials",
    estimateEligible: false,
    defaultActive: false,
  },
  snow_equipment: {
    key: "snow_equipment",
    trade: "snow",
    type: "equipment",
    label: "Snow Equipment",
    description: "Plows, loaders and snow removal equipment.",
    documentLabel: "Snow equipment",
    estimateEligible: false,
    defaultActive: false,
  },
  landscape_equipment: {
    key: "landscape_equipment",
    trade: "landscape",
    type: "equipment",
    label: "Landscape Equipment",
    description: "Landscape installation and project equipment charges.",
    documentLabel: "Landscape equipment",
    estimateEligible: true,
    defaultActive: false,
  },
  irrigation_equipment: {
    key: "irrigation_equipment",
    trade: "irrigation",
    type: "equipment",
    label: "Irrigation Equipment",
    description: "Irrigation trenching and equipment charges.",
    documentLabel: "Irrigation equipment",
    estimateEligible: true,
    defaultActive: false,
  },
  landscape_all_in: {
    key: "landscape_all_in",
    trade: "landscape",
    type: "all_in",
    label: "Landscape All-In Projects",
    description: "Landscape jobs sold at one price covering labor, materials, plants and equipment.",
    documentLabel: "Landscape project",
    estimateEligible: true,
    defaultActive: false,
  },
};

export const POSTING_GRID_ITEMS: readonly PostingKeyMeta[] = POSTING_KEYS.map((k) => POSTING_KEY_META[k]);

/** RC4: a line's report category, falling back to the key's label for legacy (NULL) lines. */
export function reportCategoryLabel(key: PostingKey, stored?: string | null): string {
  return stored?.trim() || POSTING_KEY_META[key].label;
}

export function postingTrade(key: PostingKey): RevenueTrade {
  return POSTING_KEY_META[key].trade;
}

export function postingType(key: PostingKey): RevenueType {
  return POSTING_KEY_META[key].type;
}

/** Non-contract, non-snow keys that estimates may use. */
export const ESTIMATE_POSTING_KEYS = POSTING_KEYS.filter(
  (k) => POSTING_KEY_META[k].estimateEligible,
) as unknown as readonly [
  "plants",
  "landscape_materials",
  "irrigation_materials",
  "landscape_labor",
  "irrigation_labor",
  "fees_surcharges",
  "maintenance_labor",
  "maintenance_materials",
  "maintenance_equipment",
  "chemical_labor",
  "chemical_materials",
  "landscape_equipment",
  "irrigation_equipment",
  "landscape_all_in",
];
export type EstimatePostingKey = (typeof ESTIMATE_POSTING_KEYS)[number];

/** Contract and snow keys (invoice-only). */
export const INVOICE_ONLY_POSTING_KEYS = POSTING_KEYS.filter(
  (k) => !POSTING_KEY_META[k].estimateEligible,
) as unknown as readonly [
  "grounds_contract",
  "chemical_contract",
  "snow_contract",
  "snow_services",
  "snow_materials",
  "snow_equipment",
];
export type InvoiceOnlyPostingKey = (typeof INVOICE_ONLY_POSTING_KEYS)[number];

/** All labor-type posting keys (receive labor-discount splits). */
export const LABOR_POSTING_KEYS = POSTING_KEYS.filter(
  (k) => POSTING_KEY_META[k].type === "labor",
) as unknown as readonly [
  "landscape_labor",
  "irrigation_labor",
  "snow_services",
  "maintenance_labor",
  "chemical_labor",
];
export type LaborPostingKey = (typeof LABOR_POSTING_KEYS)[number];

/** Posting keys allowed on ticket_work_lines. */
export const TICKET_WORK_POSTING_KEYS = [
  "plants",
  "landscape_materials",
  "irrigation_materials",
  "fees_surcharges",
  "maintenance_materials",
  "chemical_materials",
  "maintenance_equipment",
  "landscape_equipment",
  "irrigation_equipment",
] as const satisfies readonly PostingKey[];
export type TicketWorkPostingKey = (typeof TICKET_WORK_POSTING_KEYS)[number];

export function isLaborPostingKey(key: string): key is LaborPostingKey {
  return (LABOR_POSTING_KEYS as readonly string[]).includes(key);
}
