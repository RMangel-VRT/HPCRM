import { createContext } from "react";
import type { TFunction } from "i18next";
import { normalizeEstimateUnit, unitLabel } from "./estimateUnits";
import { catalogListUrl, fetchJson, formatCents, parseDollarsToCents, type HardscapeListResponse } from "@/lib/hardscapeCatalog";
import { irrigationListUrl, type IrrigationListResponse } from "@/lib/irrigationCatalog";
import { QUICK_ITEMS_API, RATES_PREVIEW_API, SERVICE_CATEGORIES_API, moneyOrText, type QuickItem } from "@/lib/estimateSettings";
import { UMBRELLAS, type EstimateLineDto, type EstimateLineType, type PlantVariety, type RatesPreviewWithContext } from "@/lib/estimateBuilder";
import { moneyStringToCents, PLANT_DEFAULT_PRICE } from "../../../../lib/db/src/estimateMath";

/**
 * Shared picker data contracts (Slice 4.7).
 * Both the typed picker (AddLineDialog/PickerBody) and the section-wide search
 * go through these helpers, so a search result is exactly the row that type's
 * picker would show: same endpoint, filters, disabled reason and request body.
 */
export interface PickerRow {
  key: string; title: string; detail?: string; meta?: string; badge?: string; warn?: string; disabled?: string;
  body?: Record<string, unknown>; free?: boolean;
  preview?: PickerLinePreview;
  /** Service rows only: the (active) service category the row belongs to. */
  group?: { id: string; name: string };
}
export type PickerLinePreview = Pick<EstimateLineDto, "name" | "detail" | "unit" | "unitPriceCents" | "unitCostCents" | "priceSource" | "umbrellaKey"> &
  Partial<Pick<EstimateLineDto, "termId">>;
export interface PickerFilters { search: string; category: string | null; brand: string | null; customerId: string }
export type PickerScope = readonly [string | null | undefined, string | null | undefined, string | null | undefined];

/** The seven catalog-backed types the section search fans out to (custom is not a catalog). */
export const SEARCH_TYPES = ["plant", "hardscape", "irrigation", "labor", "service", "equipment", "fee"] as const satisfies readonly EstimateLineType[];
export type SearchType = (typeof SEARCH_TYPES)[number];
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEBOUNCE_MS = 250;
export const SEARCH_GROUP_MAX = 5;

/** Cache key. Service category chips filter locally, so they never split the cache. */
export function pickerQueryKey(type: EstimateLineType, scope: PickerScope, f: PickerFilters) {
  return ["estimate-picker", type, ...scope, f.search, type === "service" ? null : f.category, f.brand, f.customerId] as const;
}

/** Routes one picker type to its existing endpoint with its existing filters. */
export function pickerFetch(type: EstimateLineType, f: PickerFilters, companyId: string, signal?: AbortSignal): Promise<unknown> {
  const { search, category, brand, customerId } = f;
  switch (type) {
    case "plant": {
      const p = new URLSearchParams({ inStockOnly: "false", activeOnly: "true" }); if (search) p.set("search", search);
      return fetchJson<PlantVariety[]>(`/api/plant-library/items?${p}`, companyId, signal);
    }
    case "hardscape": return fetchJson<HardscapeListResponse>(catalogListUrl({ search, category, includeInactive: false }), companyId, signal);
    case "irrigation": return fetchJson<IrrigationListResponse>(irrigationListUrl({ search, category, brand, includeInactive: false }), companyId, signal);
    case "labor": return fetchJson<RatesPreviewWithContext>(`${RATES_PREVIEW_API}?customerId=${encodeURIComponent(customerId)}`, companyId, signal);
    default: return fetchJson<QuickItem[]>(`${QUICK_ITEMS_API}?kind=${type}`, companyId, signal);
  }
}

/** Plant dollar strings ("12.5") -> cents for display only. */
function plantDollars(s: string | null, lang: string): string | null {
  if (s == null || s === "") return null;
  const c = parseDollarsToCents(s);
  return typeof c === "number" ? formatCents(c, lang) : s;
}

export interface PickerProjection { rows: PickerRow[]; categories: string[]; brands: string[]; serviceCats: { id: string; name: string }[] }

/**
 * Where the picker reads its catalogs. Estimates use the catalog endpoints; invoices (IC12) read the same
 * shapes through invoice-authorized endpoints, so billing-tagged users can search without catalog access.
 */
export interface PickerApi {
  /** Separates cached results when the same user reads through a different endpoint family. */
  cacheTag: string | null;
  fetch: (type: EstimateLineType, f: PickerFilters, companyId: string, signal?: AbortSignal) => Promise<unknown>;
  serviceCategoriesUrl: string;
  /** False when the signed-in user may not add catalog items (Custom "Also save" is then unavailable). */
  canSaveToCatalog: boolean;
}
export const ESTIMATE_PICKER_API: PickerApi = { cacheTag: null, fetch: pickerFetch, serviceCategoriesUrl: SERVICE_CATEGORIES_API, canSaveToCatalog: true };
export const PickerApiContext = createContext<PickerApi>(ESTIMATE_PICKER_API);
export const pickerKeyFor = (api: PickerApi, key: readonly unknown[]) => api.cacheTag ? [...key, api.cacheTag] : key;

export const INVOICE_PICKER_BASE = "/api/invoices/picker";
/** IC12 invoice reads: same response shapes as the estimate picker sources. */
export function invoicePickerApi(invoiceId: string, canSaveToCatalog: boolean, invoicePrefix?: string): PickerApi {
  return {
    cacheTag: invoicePrefix ? `invoice:${invoicePrefix}` : "invoice",
    serviceCategoriesUrl: `${INVOICE_PICKER_BASE}/service-categories`,
    canSaveToCatalog,
    fetch: (type, { search, category, brand }, companyId, signal) => {
      const p = new URLSearchParams();
      if (search) p.set("search", search);
      if (category && (type === "hardscape" || type === "irrigation")) p.set("category", category);
      if (brand && type === "irrigation") p.set("brand", brand);
      const qs = p.toString() ? `?${p}` : "";
      switch (type) {
        case "plant": return fetchJson(`${INVOICE_PICKER_BASE}/plants${qs}`, companyId, signal);
        case "hardscape": return fetchJson(`${INVOICE_PICKER_BASE}/hardscape${qs}`, companyId, signal);
        case "irrigation": return fetchJson(`${INVOICE_PICKER_BASE}/irrigation${qs}`, companyId, signal);
        case "labor": return fetchJson(`/api/invoices/${encodeURIComponent(invoiceId)}/labor-rates`, companyId, signal);
        default: return fetchJson(`${INVOICE_PICKER_BASE}/quick-items?kind=${type}${invoicePrefix ? `&prefix=${encodeURIComponent(invoicePrefix)}` : ""}`, companyId, signal);
      }
    },
  };
}

/** TJ2 ticket work reads: same invoice-authorized catalog endpoints, without labor (labor is the hours field). */
export function ticketPickerApi(canSaveToCatalog: boolean): PickerApi {
  return {
    cacheTag: "ticket-work",
    serviceCategoriesUrl: `${INVOICE_PICKER_BASE}/service-categories`,
    canSaveToCatalog,
    fetch: (type, { search, category, brand }, companyId, signal) => {
      if (type === "labor") return Promise.resolve({ items: [], governingContexts: [] });
      const p = new URLSearchParams();
      if (search) p.set("search", search);
      if (category && (type === "hardscape" || type === "irrigation")) p.set("category", category);
      if (brand && type === "irrigation") p.set("brand", brand);
      const qs = p.toString() ? `?${p}` : "";
      switch (type) {
        case "plant": return fetchJson(`${INVOICE_PICKER_BASE}/plants${qs}`, companyId, signal);
        case "hardscape": return fetchJson(`${INVOICE_PICKER_BASE}/hardscape${qs}`, companyId, signal);
        case "irrigation": return fetchJson(`${INVOICE_PICKER_BASE}/irrigation${qs}`, companyId, signal);
        default: return fetchJson(`${INVOICE_PICKER_BASE}/quick-items?kind=${type}`, companyId, signal);
      }
    },
  };
}

/** Projects one type's response into picker rows. `withFree` appends the Free-type row (picker only). */
export function pickerRows(type: EstimateLineType, d: unknown, o: { search: string; category: string | null; t: TFunction; lang: string; withFree?: boolean }): PickerProjection {
  const { t, lang, category } = o;
  const s = o.search.toLowerCase();
  let rows: PickerRow[] = []; let categories: string[] = []; let brands: string[] = [];
  const serviceCats: { id: string; name: string }[] = [];
  if (!d) return { rows, categories, brands, serviceCats };
  const free = (): PickerRow => ({ key: "__free", title: t("estimateBuilder.picker.freeType"), detail: t("estimateBuilder.picker.freeTypeHint"), free: true });
  if (type === "plant") {
    for (const v of d as PlantVariety[]) for (const sz of v.sizes.filter((x) => x.isActive !== false)) {
      let preview: PickerLinePreview | undefined;
      try {
        preview = {
          name: [v.commonName, sz.sizeLabel].filter(Boolean).join(" "), detail: ["Plant Library", v.category, sz.sizeLabel].filter(Boolean).join(" · "),
          unit: "EA", unitPriceCents: PLANT_DEFAULT_PRICE(sz.wholesaleCost, sz.salePrice),
          unitCostCents: sz.wholesaleCost === null ? null : moneyStringToCents(sz.wholesaleCost), umbrellaKey: "plants", priceSource: "catalog",
        };
      } catch { /* Keep the picker usable; the server reports unsupported catalog amounts. */ }
      rows.push({
        key: `${v.varietyKey}-${sz.productCode}`, title: v.commonName, detail: [v.botanicalName, sz.sizeLabel].filter(Boolean).join(" · "),
        meta: [t("estimateBuilder.picker.onHand", { count: sz.onHand }), plantDollars(sz.wholesaleCost, lang) && t("estimateBuilder.picker.cost", { amount: plantDollars(sz.wholesaleCost, lang) }),
          plantDollars(sz.salePrice, lang) && t("estimateBuilder.picker.price", { amount: plantDollars(sz.salePrice, lang) })].filter(Boolean).join(" · "),
        disabled: sz.id ? undefined : t("estimateBuilder.picker.noRef"),
        body: sz.id ? { plantCatalogItemId: sz.id } : undefined,
        preview,
      });
    }
  } else if (type === "hardscape" || type === "irrigation") {
    const r = d as HardscapeListResponse & Partial<IrrigationListResponse>;
    categories = r.categories ?? []; brands = r.brands ?? [];
    rows = r.items.filter((i) => i.isActive).map((i) => ({
      key: i.id, title: i.name, detail: [i.sku, i.description].filter(Boolean).join(" · "),
      meta: [unitLabel(i.unit, t), i.retailPriceCents != null && t("estimateBuilder.picker.price", { amount: formatCents(i.retailPriceCents, lang) }),
        i.wholesaleCostCents != null && t("estimateBuilder.picker.cost", { amount: formatCents(i.wholesaleCostCents, lang) })].filter(Boolean).join(" · "),
      body: type === "hardscape" ? { hardscapeCatalogItemId: i.id } : { irrigationCatalogItemId: i.id },
      preview: {
        name: i.name, detail: [i.category, type === "hardscape" ? i.sku : ("externalSku" in i ? i.externalSku : null)].filter(Boolean).join(" · "),
        unit: normalizeEstimateUnit(i.unit) ?? i.unit, unitPriceCents: i.retailPriceCents ?? 0, unitCostCents: i.wholesaleCostCents ?? null,
        umbrellaKey: UMBRELLAS.find(key => key === i.umbrellaKey) ?? (type === "hardscape" ? "landscape_materials" : "irrigation_materials"), priceSource: "catalog",
      },
    }));
  } else if (type === "labor") {
    // Customer-specific rate preview, filtered locally. Text-only rates stay pickable; unset rates stay disabled.
    rows = (d as RatesPreviewWithContext).items.filter((r) => !s || r.label.toLowerCase().includes(s) || r.rateKey.toLowerCase().includes(s)).map((r) => {
      const textOnly = r.rateCents == null && !!r.priceText?.trim();
      return {
        key: r.rateKey, title: r.label, detail: r.unit ? unitLabel(r.unit, t) : undefined,
        meta: moneyOrText(r.rateCents, null, lang) ?? undefined,
        badge: r.source === "unset" ? undefined : t(`estimateBuilder.line.source.${r.source}`),
        warn: textOnly ? t("estimateBuilder.picker.textRate", { text: r.priceText }) : undefined,
        disabled: r.source === "unset" || (r.rateCents == null && !textOnly) ? t("estimateBuilder.picker.unset") : undefined,
        body: { rateKey: r.rateKey },
        preview: r.source === "unset" ? undefined : {
          name: r.label, detail: r.priceText ?? null, unit: normalizeEstimateUnit(r.unit ?? "HR") ?? r.unit ?? "HR",
          unitPriceCents: r.rateCents ?? 0, unitCostCents: null, priceSource: r.source, termId: r.termId ?? null,
          umbrellaKey: r.line === "irrigation" ? "irrigation_labor" : "landscape_labor",
        },
      };
    });
  } else if (type === "service") {
    // Only active services in active categories; category chips filter client-side.
    const pickable = (d as QuickItem[]).filter((i) => i.kind === "service" && i.isActive && i.serviceCategoryId && i.serviceCategoryIsActive === true);
    for (const i of pickable) if (!serviceCats.some((c) => c.id === i.serviceCategoryId)) serviceCats.push({ id: i.serviceCategoryId!, name: i.serviceCategoryName ?? "" });
    serviceCats.sort((a, b) => a.name.localeCompare(b.name));
    rows = pickable.filter((i) => (!category || i.serviceCategoryId === category) && (!s || i.label.toLowerCase().includes(s)))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label))
      .map((i) => ({
        key: i.id, title: i.label,
        detail: [i.serviceCategoryName, unitLabel(i.defaultUnit, t)].filter(Boolean).join(" · "),
        meta: i.defaultRateCents != null ? formatCents(i.defaultRateCents, lang) : t("estimateBuilder.picker.noDefault"),
        body: { quickItemId: i.id },
        preview: quickPreview(i),
        group: { id: i.serviceCategoryId!, name: i.serviceCategoryName ?? "" },
      }));
    if (o.withFree) rows.push(free());
  } else if (type !== "custom") {
    type PickerQuickItem = QuickItem & { manualEntry?: boolean; defaultDetail?: string | null; invoiceCategory?: string };
    rows = (d as PickerQuickItem[]).filter((i) => i.isActive && (!s || i.label.toLowerCase().includes(s) || (i.defaultDetail?.toLowerCase().includes(s) ?? false)))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((i) => {
        if (i.manualEntry) {
          return {
            key: i.id,
            title: i.label,
            detail: i.defaultDetail || unitLabel(i.defaultUnit, t),
            meta: i.defaultRateCents != null ? formatCents(i.defaultRateCents, lang) : t("estimateBuilder.picker.noDefault"),
            body: {
              lineType: "custom",
              name: i.label,
              detail: i.defaultDetail ?? null,
              unit: i.defaultUnit,
              unitPriceCents: i.defaultRateCents ?? 0,
              umbrellaKey: i.invoiceCategory ?? i.umbrellaKey,
            },
            preview: {
              name: i.label,
              detail: i.defaultDetail ?? null,
              unit: normalizeEstimateUnit(i.defaultUnit) ?? i.defaultUnit,
              unitPriceCents: i.defaultRateCents ?? 0,
              unitCostCents: null,
              priceSource: "manual" as const,
              umbrellaKey: i.umbrellaKey,
            },
          };
        }
        return {
          key: i.id, title: i.label, detail: unitLabel(i.defaultUnit, t),
          meta: i.defaultRateCents != null ? formatCents(i.defaultRateCents, lang) : t("estimateBuilder.picker.noDefault"),
          body: { quickItemId: i.id },
          preview: quickPreview(i),
        };
      });
    if (o.withFree) rows.push(free());
  }
  return { rows, categories, brands, serviceCats };
}

function quickPreview(i: QuickItem): PickerLinePreview {
  return { name: i.label, detail: null, unit: normalizeEstimateUnit(i.defaultUnit) ?? i.defaultUnit, unitPriceCents: i.defaultRateCents ?? 0,
    unitCostCents: null, priceSource: "quick_list", umbrellaKey: i.umbrellaKey };
}

/** One group of section-search results: a catalog, or one service category within Services. */
export interface SearchGroup { id: string; type: SearchType; label?: string; rows: PickerRow[]; total: number }

export function groupSearchRows(type: SearchType, rows: PickerRow[], limit = SEARCH_GROUP_MAX): SearchGroup[] {
  const pickable = rows.filter((r) => !r.free);
  if (type !== "service") return pickable.length ? [{ id: type, type, rows: pickable.slice(0, limit), total: pickable.length }] : [];
  const by = new Map<string, SearchGroup>();
  for (const r of pickable) {
    const gid = r.group?.id ?? "__none";
    const g = by.get(gid) ?? { id: `service-${gid}`, type, label: r.group?.name, rows: [], total: 0 };
    g.total++; if (g.rows.length < limit) g.rows.push(r);
    by.set(gid, g);
  }
  return [...by.values()].sort((a, b) => (a.label ?? "").localeCompare(b.label ?? ""));
}

/** Injective DOM-safe id fragment: every char outside [A-Za-z0-9-] (including "_") becomes _<hex>_. */
export function idPart(s: string): string { return s.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.codePointAt(0)!.toString(16)}_`); }
