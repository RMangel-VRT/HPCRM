import { QUICK_ITEM_UNITS, type RevenueTrade } from "@shared/estimateSetup";
import type { EstimateUmbrella } from "@/lib/estimateBuilder";
import { ESTIMATE_UMBRELLAS, type CatalogMatchDto } from "../../../../lib/db/src/estimateContracts";

/** All estimate forms and catalog save targets use the same ordered units. */
export const CUSTOM_UNITS = QUICK_ITEM_UNITS;
export type CustomUnit = (typeof CUSTOM_UNITS)[number];

export const CATALOG_MATCHES_API = "/api/estimates/catalog-matches";
export type SaveCatalog = "hardscape" | "equipment" | "fee" | "service";
export type SaveToCatalog = { catalog: "hardscape" } | { catalog: "equipment" } | { catalog: "fee" } | { catalog: "service"; serviceCategoryId: string };
export type CatalogMatch = CatalogMatchDto;

/** Fixed custom-line chips across estimate-eligible trades. */
export type FixedCategory =
  | "plants"
  | "hardscape"
  | "irrigation_parts"
  | "landscape_labor"
  | "irrigation_labor"
  | "equipment"
  | "fees"
  | "irrigation_equipment"
  | "maintenance_labor"
  | "maintenance_materials"
  | "maintenance_equipment"
  | "chemical_labor"
  | "chemical_materials"
  | "landscape_all_in";

export const FIXED_BEFORE: FixedCategory[] = ["plants", "hardscape", "irrigation_parts", "landscape_labor", "irrigation_labor"];
export const FIXED_AFTER: FixedCategory[] = ["equipment", "fees"];

/** Fixed custom-line chips per trade in display order within each trade group. */
export const FIXED_BY_TRADE: Partial<Record<RevenueTrade, readonly FixedCategory[]>> = {
  maintenance: ["maintenance_labor", "maintenance_materials", "maintenance_equipment"],
  chemical: ["chemical_labor", "chemical_materials"],
  landscape: ["plants", "hardscape", "landscape_labor", "equipment", "landscape_all_in"],
  irrigation: ["irrigation_parts", "irrigation_labor", "irrigation_equipment"],
  fees: ["fees"],
};

export interface CategoryTarget {
  umbrella: EstimateUmbrella;
  /** Save target, or the i18n reason key when this category cannot be saved. */
  save: { catalog: SaveCatalog; serviceCategoryId?: string } | { reason: "plants" | "irrigation" | "labor" | "noCatalog" };
}

export const FIXED_TARGETS: Record<FixedCategory, CategoryTarget> = {
  plants: { umbrella: "plants", save: { reason: "plants" } },
  hardscape: { umbrella: "landscape_materials", save: { catalog: "hardscape" } },
  irrigation_parts: { umbrella: "irrigation_materials", save: { reason: "irrigation" } },
  landscape_labor: { umbrella: "landscape_labor", save: { reason: "labor" } },
  irrigation_labor: { umbrella: "irrigation_labor", save: { reason: "labor" } },
  equipment: { umbrella: "landscape_labor", save: { catalog: "equipment" } },
  fees: { umbrella: "fees_surcharges", save: { catalog: "fee" } },
  irrigation_equipment: { umbrella: "irrigation_equipment", save: { reason: "noCatalog" } },
  maintenance_labor: { umbrella: "maintenance_labor", save: { reason: "labor" } },
  maintenance_materials: { umbrella: "maintenance_materials", save: { reason: "noCatalog" } },
  maintenance_equipment: { umbrella: "maintenance_equipment", save: { reason: "noCatalog" } },
  chemical_labor: { umbrella: "chemical_labor", save: { reason: "labor" } },
  chemical_materials: { umbrella: "chemical_materials", save: { reason: "noCatalog" } },
  landscape_all_in: { umbrella: "landscape_all_in", save: { reason: "noCatalog" } },
};

/** Resolves a fixed custom chip's posting target, gating Equipment on whether landscape_equipment is active. */
export function resolveFixedTarget(category: FixedCategory, activeSet: ReadonlySet<string>): CategoryTarget {
  if (category === "equipment") {
    return {
      umbrella: activeSet.has("landscape_equipment") ? "landscape_equipment" : "landscape_labor",
      save: { catalog: "equipment" },
    };
  }
  return FIXED_TARGETS[category];
}

/** No catalog save target accepts a unit outside the canonical list. */
export function unitAllowed(catalog: SaveCatalog, unit: string): boolean {
  return (QUICK_ITEM_UNITS as readonly string[]).includes(unit);
}

export function saveToCatalogBody(save: { catalog: SaveCatalog; serviceCategoryId?: string }): SaveToCatalog {
  return save.catalog === "service" ? { catalog: "service", serviceCategoryId: save.serviceCategoryId! } : { catalog: save.catalog } as SaveToCatalog;
}

export function catalogMatchesUrl(save: { catalog: SaveCatalog; serviceCategoryId?: string }, name: string): string {
  const p = new URLSearchParams({ catalog: save.catalog });
  if (save.catalog === "service" && save.serviceCategoryId) p.set("serviceCategoryId", save.serviceCategoryId);
  p.set("name", name);
  return `${CATALOG_MATCHES_API}?${p}`;
}

/** Correctly typed reference body for reusing an existing catalog item. */
export function referenceBody(kind: SaveCatalog, id: string): Record<string, unknown> & { lineType: SaveCatalog } {
  return kind === "hardscape" ? { lineType: "hardscape", hardscapeCatalogItemId: id } : { lineType: kind, quickItemId: id };
}

export interface ExistingItem {
  id: string; name: string; kind: "equipment" | "fee" | "service"; isActive: boolean; serviceCategoryIsActive: boolean | null;
  unit?: string; priceCents?: number | null; umbrellaKey?: EstimateUmbrella;
}
export interface CustomSaveError { status: number | null; code: string | null; existing?: ExistingItem }

/** Parses apiRequest's "NNN: {json}" envelope without losing structured fields. */
export function customSaveError(err: unknown): CustomSaveError {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/^(\d{3}): ([\s\S]*)$/);
  if (!m) return { status: null, code: null };
  const status = Number(m[1]);
  try {
    const b = JSON.parse(m[2]);
    const code = b && typeof b.error === "string" ? b.error : null;
    const e = b?.existing;
    const existing = e && typeof e.id === "string" && typeof e.name === "string" && ["equipment", "fee", "service"].includes(e.kind)
      ? { id: e.id, name: e.name, kind: e.kind, isActive: e.isActive === true, serviceCategoryIsActive: typeof e.serviceCategoryIsActive === "boolean" ? e.serviceCategoryIsActive : null,
        unit: typeof e.unit === "string" ? e.unit : undefined, priceCents: typeof e.priceCents === "number" || e.priceCents === null ? e.priceCents : undefined,
        umbrellaKey: ESTIMATE_UMBRELLAS.find(k => k === e.umbrellaKey) } as ExistingItem
      : undefined;
    return { status, code, existing };
  } catch { return { status, code: null }; }
}

/** An existing item may be reused only when it, and (for services) its category, is active. */
export function canReuse(e: ExistingItem): boolean {
  return e.isActive && (e.kind !== "service" || e.serviceCategoryIsActive === true);
}
