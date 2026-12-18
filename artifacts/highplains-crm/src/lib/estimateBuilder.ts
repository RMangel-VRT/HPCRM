import { apiRequest } from "@/lib/queryClient";
import { ESTIMATE_UNITS } from "@shared/estimateSetup";
import { companyHeaders } from "@/lib/hardscapeCatalog";
import { isCalendarDate as validCalendarComponents } from "../../../../lib/db/src/estimateContracts";
import type {
  EstimateDetailDto, EstimateListItemDto, EstimateLineDto, EstimateSectionDto, EstimateUmbrella,
  EstimateRevisionIdMap,
} from "@shared/schema";
import type { RatePreviewRow } from "@/lib/estimateSettings";
import type { ActivationResponse } from "@/components/customerWizard/CustomerActivationDialog";

export type { EstimateDetailDto, EstimateListItemDto, EstimateLineDto, EstimateSectionDto, EstimateUmbrella };
export type EstimateLineType = EstimateLineDto["lineType"];
export type EstimatePriceSource = EstimateLineDto["priceSource"];
export type EstimateStatus = EstimateDetailDto["version"]["status"];

export const ESTIMATES_API = "/api/estimates";
export const ESTIMATE_BUILDER_PATH = "/dashboard/estimates/builder";
export const builderPath = (id: string, version?: number) =>
  `${ESTIMATE_BUILDER_PATH}/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`;

export const LINE_TYPES: EstimateLineType[] = ["plant", "hardscape", "irrigation", "labor", "service", "equipment", "fee", "custom"];
export const UMBRELLAS: EstimateUmbrella[] = ["plants", "landscape_materials", "irrigation_materials", "landscape_labor", "irrigation_labor", "fees_surcharges"];
export const FREE_UNITS = ESTIMATE_UNITS;
export const FREE_UNIT_TYPES: EstimateLineType[] = ["service", "equipment", "fee", "custom"];
export const DEFAULT_UMBRELLA: Record<"service" | "equipment" | "fee" | "custom", EstimateUmbrella> = {
  service: "landscape_labor", equipment: "landscape_labor", fee: "fees_surcharges", custom: "landscape_materials",
};

/** Mirrors estimateQuantitySchema exactly: never rounds. */
export function validQuantity(raw: string): string | null {
  const s = raw.trim();
  return /^\d{1,10}(?:\.\d{1,2})?$/.test(s) && /[1-9]/.test(s) ? s : null;
}

/** Rates preview with governing-term metadata (backward-compatible addition). */
export interface GoverningContext { line: string; termId: string | null; seasonLabel: string | null }
export interface RatesPreviewWithContext { items: RatePreviewRow[]; governingContexts?: GoverningContext[] }

/** Distinct contexts, never an arbitrary pick: one entry per distinct term (null = rate card). */
export function distinctContexts(ctx: GoverningContext[]): { termId: string | null; seasonLabel: string | null; lines: string[] }[] {
  const map = new Map<string, { termId: string | null; seasonLabel: string | null; lines: string[] }>();
  for (const c of ctx) {
    const k = c.termId ?? "__card";
    const cur = map.get(k) ?? { termId: c.termId, seasonLabel: c.seasonLabel, lines: [] };
    if (!cur.lines.includes(c.line)) cur.lines.push(c.line);
    map.set(k, cur);
  }
  return [...map.values()];
}

/** Plant library size rows; `id` is the size-row reference the line API requires. */
export interface PlantSize { id?: string; isActive?: boolean; productCode: string; sizeCode: string | null; sizeLabel: string; onHand: number; salePrice: string | null; wholesaleCost: string | null }
export interface PlantVariety { varietyKey: string; commonName: string; botanicalName: string | null; category: string; sizes: PlantSize[] }

export function isVersionLocked(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/^409: ([\s\S]*)$/);
  if (!m) return false;
  try { return JSON.parse(m[1])?.error === "VERSION_LOCKED"; } catch { return false; }
}
export function errorStatus(err: unknown): number | null {
  const m = (err instanceof Error ? err.message : String(err)).match(/^(\d{3}):/);
  return m ? Number(m[1]) : null;
}

export async function sendEstimate(method: string, url: string, companyId: string, body?: unknown, signal?: AbortSignal,
  resend?: boolean): Promise<EstimateDetailDto & ActivationResponse & { idMap?: EstimateRevisionIdMap; emailed?: boolean }> {
  const res = await apiRequest(method, url, body, { headers: { ...companyHeaders(companyId), ...(resend ? { "X-Estimate-Resend": "1" } : {}) }, signal });
  return res.json() as Promise<EstimateDetailDto>;
}

export const LIST_STATUSES = ["open", "sent", "accepted", "declined", "void"] as const;
export type ListStatusFilter = typeof LIST_STATUSES[number];

/** The list's `?status=`; anything unknown means all. */
export function parseListStatus(search: string): ListStatusFilter | null {
  const v = new URLSearchParams(search).get("status");
  return (LIST_STATUSES as readonly string[]).includes(v ?? "") ? v as ListStatusFilter : null;
}
/** Project Center menu key for a list filter; void and all highlight the Estimates step itself. */
export const LIST_STATUS_RAIL_KEY: Record<ListStatusFilter, string> = {
  open: "est_drafts", sent: "est_sent", accepted: "est_accepted", declined: "est_declined", void: "estimates",
};
/** Sub-view label keys for the band title ("Estimates · Sent, waiting"). */
export const LIST_STATUS_SUB_LABEL: Partial<Record<ListStatusFilter, string>> = {
  open: "projectCenter.subs.estDrafts", sent: "projectCenter.subs.estSent",
  accepted: "projectCenter.subs.estAccepted", declined: "projectCenter.subs.estDeclined",
};

/** `status` is optional; an explicit "void" filter includes void estimates regardless of includeVoid (server rule). */
export function listUrl(search: string, includeVoid: boolean, status?: ListStatusFilter | null): string {
  const q = new URLSearchParams();
  if (search) q.set("search", search);
  if (includeVoid) q.set("includeVoid", "true");
  if (status) q.set("status", status);
  const s = q.toString();
  return s ? `${ESTIMATES_API}?${s}` : ESTIMATES_API;
}

export function formatDate(iso: string | null | undefined, lang: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(lang === "es" ? "es-US" : "en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Distinct tints per line type (HSL triplets). */
export const LINE_TINT: Record<EstimateLineType, string> = {
  plant: "142 45% 34%", hardscape: "25 45% 40%", irrigation: "199 70% 38%", labor: "262 35% 45%", service: "78 55% 28%",
  equipment: "38 80% 36%", fee: "340 50% 42%", custom: "210 10% 40%",
};

export const SENT_METHODS = ["email", "hard_copy", "portal", "other"] as const;
export const ACCEPT_METHODS = ["email_approval", "signed_pdf", "phone", "portal", "other"] as const;
export const DECLINE_CHIPS = ["price", "timing", "competitor", "notNeeded", "other"] as const;
export type SentMethod = typeof SENT_METHODS[number];
export type AcceptMethod = typeof ACCEPT_METHODS[number];

/** Structured 409/4xx body from apiRequest's "NNN: {json}" error message. */
export interface LifecycleConflict { status: number; error: string; versionId?: string; lineIds?: string[]; from?: string; action?: string; idMap?: EstimateRevisionIdMap; emailed?: true; recoveryAvailable?: boolean }
export function conflictOf(err: unknown): LifecycleConflict | null {
  const m = (err instanceof Error ? err.message : String(err)).match(/^(\d{3}): ([\s\S]*)$/);
  if (!m) return null;
  try {
    const b = JSON.parse(m[2]);
    if (!b || typeof b.error !== "string") return null;
    return {
      status: Number(m[1]), error: b.error,
      versionId: typeof b.versionId === "string" ? b.versionId : undefined,
      idMap: b.idMap,
      lineIds: Array.isArray(b.lineIds) ? b.lineIds.filter((x: unknown): x is string => typeof x === "string") : undefined,
      ...(b.emailed === true ? { emailed: true, recoveryAvailable: b.recoveryAvailable === true } : {}),
      from: typeof b.from === "string" ? b.from : undefined, action: typeof b.action === "string" ? b.action : undefined,
    };
  } catch { return null; }
}

/** Today in America/Denver as exact YYYY-MM-DD components. */
export function denverToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
/** True only for a real calendar date in YYYY-MM-DD form. */
export function isCalendarDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && validCalendarComponents(s);
}
/** Formats a calendar date from its components (never shifts across time zones). */
export function formatCalendarDate(ymd: string | null | undefined, lang: string): string {
  if (!ymd || !isCalendarDate(ymd)) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  return date.toLocaleDateString(lang === "es" ? "es-US" : "en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}
