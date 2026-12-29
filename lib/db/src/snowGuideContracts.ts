/**
 * Shared definitions for the storm history / storm guide pack (SG1 onwards).
 * Browser-safe: no database imports.
 */
import { z } from "zod/v4";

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
}
