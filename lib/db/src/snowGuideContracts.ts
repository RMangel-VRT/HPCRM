/**
 * Shared definitions for the storm history / storm guide pack (SG1 onwards).
 * Browser-safe: no database imports.
 */
import { z } from "zod/v4";
import { computeLineAmountCents, priceIceMeltLine, priceServiceWorkLine, type PricingTermRate } from "./snowBillingPricing";

/** Measured inches only; never derived from snow_events.snow_range. */
export const SNOWFALL_BANDS = ["under_2", "2_4", "4_6", "6_plus"] as const;
export type SnowfallBand = typeof SNOWFALL_BANDS[number];
export function snowfallBand(inches: number): SnowfallBand {
  return inches < 2 ? "under_2" : inches < 4 ? "2_4" : inches < 6 ? "4_6" : "6_plus";
}

export const SNOW_SERVICE_LEVELS = ["light", "full"] as const;
export type SnowServiceLevel = typeof SNOW_SERVICE_LEVELS[number];

/** Hours, except ice_melt_lbs (pounds). Hand is person-hours; ice_melt is application hours. */
export const SNOW_WORK_MEASURES = ["hand", "snowblower", "atv", "plow", "skid", "ice_melt", "ice_melt_lbs"] as const;
export type SnowWorkMeasure = typeof SNOW_WORK_MEASURES[number];

export const SNOW_HISTORY_MATCH_STATUSES = ["auto", "confirmed", "needs_review", "excluded"] as const;
export type SnowHistoryMatchStatus = typeof SNOW_HISTORY_MATCH_STATUSES[number];
export const SNOW_HISTORY_LINE_KINDS = ["work", "check", "other"] as const;
export type SnowHistoryLineKind = typeof SNOW_HISTORY_LINE_KINDS[number];

/** Winter 2021 runs Oct 1, 2021 through May 31, 2022. */
export const SNOW_HISTORY_MIN_WINTER = 2015;
export function winterBounds(winter: number) {
  return { start: `${winter}-10-01`, end: `${winter + 1}-05-31` };
}
/** Winter an invoice date belongs to; June to September belong to none. */
export function winterOf(date: string): number | null {
  const year = Number(date.slice(0, 4)), month = Number(date.slice(5, 7));
  return month >= 10 ? year : month <= 5 ? year - 1 : null;
}
/** The winter in progress, or in summer the one that just finished. */
export function currentWinter(today: string): number {
  const year = Number(today.slice(0, 4));
  return Number(today.slice(5, 7)) >= 10 ? year : year - 1;
}
/** Last five finished winters plus the current one (in summer, the last five finished). */
export function defaultWinterRange(today: string) {
  const toWinter = currentWinter(today);
  const month = Number(today.slice(5, 7));
  return { fromWinter: month >= 6 && month <= 9 ? toWinter - 4 : toWinter - 5, toWinter };
}

const unset = (v: unknown) => (v === "" || v === null ? undefined : v);
const winter = z.preprocess(unset, z.number().int().min(SNOW_HISTORY_MIN_WINTER).max(9999).optional());
export const snowHistoryImportInput = z.object({ fromWinter: winter, toWinter: winter }).strict();
export const snowHistoryInvoicePatchInput = z.object({
  status: z.enum(["confirmed", "excluded", "needs_review"]),
  stormId: z.preprocess(unset, z.string().max(100).optional()),
}).strict();
export const snowHistoryLinkInput = z.object({
  customerId: z.preprocess(v => (v === "" ? null : v), z.string().max(100).nullable()),
}).strict();
export const snowHistoryInvoiceQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  customerId: z.preprocess(unset, z.string().max(100).optional()),
  winter: z.preprocess(unset, z.coerce.number().int().min(SNOW_HISTORY_MIN_WINTER).max(9999).optional()),
  status: z.preprocess(unset, z.enum(SNOW_HISTORY_MATCH_STATUSES).optional()),
});

export interface SnowHistoryImportCounts {
  invoices: number; storms: number; needsReview: number; skippedCrm: number; skippedZero: number; creditMemos: number;
}
export interface SnowHistoryImportDto {
  id: string; status: "running" | "done" | "failed"; fromWinter: number; toWinter: number;
  counts: SnowHistoryImportCounts | null; failedPart: "quickbooks" | "noaa" | "locations" | "save" | "restart" | null;
  error: string | null; startedAt: string; finishedAt: string | null;
}
export interface SnowHistoryStormDto {
  id: string; startDate: string; endDate: string; snowfallIn: number; lowIn: number; highIn: number; observerCount: number;
}
export interface SnowHistorySummaryDto {
  latestImport: SnowHistoryImportDto | null;
  lastLoadedAt: string | null;
  lastDone: SnowHistoryImportDto | null;
  canImport: boolean;
  minWinter: number; currentWinter: number; defaults: { fromWinter: number; toWinter: number };
  winters: { winter: number; invoices: number; properties: number; totalCents: number }[];
  needsReview: number; suggested: number;
  storms: SnowHistoryStormDto[];
  properties: { id: string; name: string }[];
  unlinked: { qboCustomerId: string; name: string; invoices: number; totalCents: number; customerId: string | null }[];
  otherLines: { id: string; docNumber: string; invoiceDate: string; qboCustomerName: string; itemName: string; description: string; amountCents: number }[];
}
export interface SnowHistoryInvoiceDto {
  id: string; docNumber: string; invoiceDate: string; qboCustomerId: string; qboCustomerName: string;
  customerId: string | null; customerName: string | null; matchStatus: SnowHistoryMatchStatus;
  storm: SnowHistoryStormDto | null; amountCents: number;
  services: { kind: SnowHistoryLineKind; measure: SnowWorkMeasure | null; itemName: string; quantity: number | null }[];
}
export interface SnowHistoryInvoicePage { items: SnowHistoryInvoiceDto[]; total: number; page: number; pageSize: number }
/** One row per property per storm; what later slices read. */
export interface SnowHistoryRow {
  customerId: string; source: "quickbooks" | "crm"; stormDate: string; snowfallIn: number;
  quantities: Partial<Record<SnowWorkMeasure, number>>; amountCents: number; invoiceNumbers: string[];
  /** The CRM storm, for source "crm" only. */
  eventId?: string;
}

/* ---------------- SG2: storm guide ---------------- */

/** A cell (level + band) needs this many storms before anything is suggested. */
export const SNOW_GUIDE_MIN_STORMS = 3;
/** Default light/full cutoff: this share of the 75th percentile of hand person-hours. */
export const SNOW_GUIDE_LIGHT_SHARE = 0.4;
/** An approved value further than this from today's suggestion is flagged. */
export const SNOW_GUIDE_CHANGE_SHARE = 0.1;
export const SNOW_GUIDE_TOLERANCE = { min: 5, max: 50, default: 20 } as const;
export const SNOW_GUIDE_SOURCES = ["history", "manual"] as const;
export type SnowGuideSource = typeof SNOW_GUIDE_SOURCES[number];

export type SnowQuantities = Partial<Record<SnowWorkMeasure, number>>;
export interface SnowGuideValue { level: SnowServiceLevel; band: SnowfallBand; measure: SnowWorkMeasure; quantity: number }
export interface SnowGuideStandard extends SnowGuideValue { source: SnowGuideSource; stormsUsed: number | null }

export const guideCellKey = (level: SnowServiceLevel, band: SnowfallBand) => `${level}|${band}` as const;
export const guideValueKey = (v: Pick<SnowGuideValue, "level" | "band" | "measure">) => `${v.level}|${v.band}|${v.measure}` as const;

export function cellQuantities(values: readonly SnowGuideValue[], level: SnowServiceLevel, band: SnowfallBand): SnowQuantities {
  return Object.fromEntries(values.filter(v => v.level === level && v.band === band).map(v => [v.measure, v.quantity]));
}
/** A cell has a guide only when it has at least one standard above 0. */
export const hasGuide = (quantities: SnowQuantities) => Object.values(quantities).some(q => (q ?? 0) > 0);

/** Linear interpolation between the two nearest storms (PostgreSQL percentile_cont). */
function percentile(values: number[], share: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * share, low = Math.floor(at), high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}
const roundTo = (value: number, step: number) => Math.round(value / step) * step;

export interface SnowGuideCellHistory {
  storms: number;
  /** Null with fewer than SNOW_GUIDE_MIN_STORMS storms. Only measures above 0 are listed. */
  suggestion: SnowQuantities | null;
}

/** Everything the guide derives from past storms. Computed on read; never stored. */
export function analyzeGuideHistory<T extends Pick<SnowHistoryRow, "snowfallIn" | "quantities">>(rows: readonly T[], customCutoff: number | null) {
  const hand = rows.map(r => r.quantities.hand ?? 0);
  const hasShoveling = hand.some(h => h > 0);
  const defaultCutoff = hasShoveling ? Math.round(percentile(hand, 0.75) * SNOW_GUIDE_LIGHT_SHARE * 100) / 100 : null;
  const cutoff = hasShoveling ? customCutoff ?? defaultCutoff : null;
  const storms = rows.map(row => ({
    ...row,
    level: (cutoff != null && (row.quantities.hand ?? 0) < cutoff ? "light" : "full") as SnowServiceLevel,
    band: snowfallBand(row.snowfallIn),
  }));
  const cells = {} as Record<`${SnowServiceLevel}|${SnowfallBand}`, SnowGuideCellHistory>;
  for (const level of SNOW_SERVICE_LEVELS) for (const band of SNOWFALL_BANDS) {
    const mine = storms.filter(s => s.level === level && s.band === band);
    let suggestion: SnowQuantities | null = null;
    if (mine.length >= SNOW_GUIDE_MIN_STORMS) {
      suggestion = {};
      for (const measure of SNOW_WORK_MEASURES) {
        const median = percentile(mine.map(s => s.quantities[measure] ?? 0), 0.5);
        const rounded = roundTo(median, measure === "ice_melt_lbs" ? 25 : 0.5);
        if (rounded > 0) suggestion[measure] = rounded;
      }
    }
    cells[guideCellKey(level, band)] = { storms: mine.length, suggestion };
  }
  return { hasShoveling, defaultCutoff, cutoff, storms, cells };
}

/** Measures where the suggestion is more than 10% away from the approved value (no suggestion, no change). */
export function changedMeasures(approved: SnowQuantities, suggestion: SnowQuantities | null): SnowWorkMeasure[] {
  if (!suggestion) return [];
  return SNOW_WORK_MEASURES.filter(measure => {
    const was = approved[measure] ?? 0, now = suggestion[measure] ?? 0;
    return was === 0 ? now > 0 : Math.abs(now - was) > was * SNOW_GUIDE_CHANGE_SHARE + 1e-9;
  });
}

export interface SnowGuidePrice {
  /** Null when there is nothing to price, a rate is missing, or the property is not billed by the hour. */
  cents: number | null;
  missingRate: boolean;
}

/** One measure priced exactly as a bill would price it (hand is one person for the person-hours). */
export function priceGuideMeasure(measure: SnowWorkMeasure, quantity: number, rates: readonly PricingTermRate[], date: string) {
  return measure === "ice_melt_lbs"
    ? priceIceMeltLine({ pounds: quantity.toFixed(2), rates })
    : priceServiceWorkLine({ method: measure, people: 1, hours: quantity.toFixed(2), rates, stormDate: date });
}

/** Standard work times current contract rates. Never stored. */
export function priceGuide(quantities: SnowQuantities, rates: readonly PricingTermRate[] | null, date: string): SnowGuidePrice {
  if (!rates || !hasGuide(quantities)) return { cents: null, missingRate: false };
  let cents = 0;
  for (const measure of SNOW_WORK_MEASURES) {
    const quantity = quantities[measure] ?? 0;
    if (quantity <= 0) continue;
    const line = priceGuideMeasure(measure, quantity, rates, date);
    const amount = computeLineAmountCents(line.quantity, line.rateCents);
    if (amount == null) return { cents: null, missingRate: true };
    cents += amount;
  }
  return { cents, missingRate: false };
}

export const snowGuideSaveInput = z.object({
  /** Left out keeps the saved cutoff; null or blank returns to the default. */
  lightMaxHandHours: z.preprocess(v => (v === "" ? null : v), z.number().min(0).max(999999).nullable().optional()),
  standards: z.array(z.object({
    level: z.enum(SNOW_SERVICE_LEVELS),
    band: z.enum(SNOWFALL_BANDS),
    measure: z.enum(SNOW_WORK_MEASURES),
    quantity: z.number().min(0).max(999999),
  }).strict()).max(SNOW_SERVICE_LEVELS.length * SNOWFALL_BANDS.length * SNOW_WORK_MEASURES.length)
    .refine(list => new Set(list.map(guideValueKey)).size === list.length, "Each standard may be listed once"),
  approve: z.boolean().optional(),
}).strict();
export type SnowGuideSaveInput = z.infer<typeof snowGuideSaveInput>;

export type SnowGuideBillingBasis = "time_and_materials" | "flat_rate" | "no_contract";
export type SnowGuideStatus = "approved" | "draft" | "not_set";
export interface SnowGuideSeasonRef { id: string; name: string }
/** Why the customer sheet (SG4) can't be made; null when it can. */
export type SnowSheetBlock = "no_contract" | "flat_rate" | "not_approved" | "no_price";
export interface SnowGuideListRow {
  customerId: string; name: string; storms: number; billingBasis: SnowGuideBillingBasis; status: SnowGuideStatus;
  enoughHistory: boolean; changeSuggested: boolean; fullPrices: Record<SnowfallBand, SnowGuidePrice>;
  sheetBlock: SnowSheetBlock | null;
}
export interface SnowGuideListDto { season: SnowGuideSeasonRef; asOf: string; tolerancePct: number; properties: SnowGuideListRow[] }
export interface SnowGuideDetailDto {
  season: SnowGuideSeasonRef; asOf: string;
  customer: { id: string; name: string };
  billingBasis: SnowGuideBillingBasis;
  contract: { agreementId: string; termId: string; label: string } | null;
  /** Null unless billed by the hour. */
  rates: PricingTermRate[] | null;
  storms: SnowHistoryRow[];
  guide: { lightMaxHandHours: number | null; approvedAt: string | null; approvedByName: string | null; standards: SnowGuideStandard[] } | null;
  /** The latest earlier season's approved guide. */
  previous: { season: SnowGuideSeasonRef; lightMaxHandHours: number | null; standards: SnowGuideStandard[] } | null;
  sheetBlock: SnowSheetBlock | null;
}

/* ---------------- SG3: bills checked against the guide ---------------- */

/** One list for both directions. `wording` is what the customer reads; null never prints. */
export const SNOW_GUIDE_REASONS = [
  { key: "drifting", label: "Heavy drifting", wording: "heavy drifting" },
  { key: "more_snow", label: "Snow fell again after the first pass", wording: "snow continuing after the first pass" },
  { key: "ice", label: "Ice or refreeze", wording: "ice and refreezing" },
  { key: "parked_cars", label: "Parked cars blocked areas", wording: "parked cars blocking areas" },
  { key: "extra_areas", label: "Customer asked for extra areas", wording: "additional areas you asked us to clear" },
  { key: "less_work", label: "Less work or a faster crew", wording: null },
  /** The note is the wording. */
  { key: "other", label: "Other", wording: null },
] as const;
export type SnowGuideReason = typeof SNOW_GUIDE_REASONS[number]["key"];
export const SNOW_GUIDE_REASON_KEYS = SNOW_GUIDE_REASONS.map(r => r.key) as [SnowGuideReason, ...SnowGuideReason[]];
export const SNOW_GUIDE_NOTE_MAX = 200;
export const SNOW_GUIDE_SENTENCE_START = "This storm ran above the usual range for your property because of ";

/** The one sentence that can go on an invoice, or null when this reason has nothing to print. */
export function snowGuideSentence(reason: SnowGuideReason | null, note: string | null): string | null {
  const wording = reason === "other"
    ? note?.replace(/\s+/g, " ").replace(/[\s.!?;,:]+$/, "").trim()
    : SNOW_GUIDE_REASONS.find(r => r.key === reason)?.wording;
  return wording ? `${SNOW_GUIDE_SENTENCE_START}${wording}.` : null;
}

export type SnowGuideCheckStatus = "in_range" | "above" | "below" | "no_guide" | "no_snowfall";
export interface SnowBillingGuideDto {
  /** True once invoiced: the values saved with the invoice, read-only. */
  invoiced: boolean;
  seasonId: string;
  status: SnowGuideCheckStatus;
  band: SnowfallBand | null;
  level: SnowServiceLevel;
  availableLevels: SnowServiceLevel[];
  inches: number | null;
  stormsUsed: number | null;
  guideCents: number | null;
  lowCents: number | null;
  highCents: number | null;
  billCents: number;
  percentDiff: number | null;
  reason: SnowGuideReason | null;
  note: string | null;
  printOnInvoice: boolean;
  reasonNeeded: boolean;
  /** The exact sentence that prints when "tell the customer" is on. */
  sentence: string | null;
}

/** Left out keeps the saved value; "" or null clears it. */
const clearable = <T extends z.ZodType>(schema: T) => z.preprocess(v => (v === "" ? null : v), schema.nullable().optional());
export const snowGuideCheckInput = z.object({
  level: clearable(z.enum(SNOW_SERVICE_LEVELS)),
  reason: clearable(z.enum(SNOW_GUIDE_REASON_KEYS)),
  note: clearable(z.string().trim().max(SNOW_GUIDE_NOTE_MAX)),
  printOnInvoice: z.boolean().optional(),
}).strict();
export type SnowGuideCheckInput = z.infer<typeof snowGuideCheckInput>;
