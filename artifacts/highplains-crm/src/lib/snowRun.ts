import type { QueryClient } from "@tanstack/react-query";
import type { SnowTeamWarning, TeamMethod } from "@/lib/snow";
import type { SnowPlanReadiness } from "@/lib/snowPlan";

/* SN5 client contracts. These restate lib/db/src/snowRunContracts.ts; the CRM bundle
   does not import @workspace/db. The server builder is the only owner of sheet logic. */

export const STORM_TIMINGS = ["overnight", "daytime", "weekend"] as const;
export type StormTiming = typeof STORM_TIMINGS[number];
export const STORM_ENTRY_MODES = ["run_sheets", "log"] as const;
export type StormEntryMode = typeof STORM_ENTRY_MODES[number];
export const ACCUMULATION_CHECK_SCOPES = ["unserviced", "all"] as const;
export type AccumulationCheckScope = typeof ACCUMULATION_CHECK_SCOPES[number];
export const DEFAULT_ACCUMULATION_CHECK_CENTS = 7500;
export const OUR_CREW_TEAM_ID = "our_crew";
export type RunStopStatus = "waiting" | "on_site" | "done" | "skipped";

export interface RunEvent {
  id: string; eventName: string | null; eventStartDateTime: string; timing: StormTiming;
  entryMode?: StormEntryMode;
  accumulationCheckEnabled?: boolean;
  accumulationCheckCents?: number | null;
  accumulationCheckScope?: AccumulationCheckScope;
  triggerInches: number | null; status: "draft" | "ready" | "locked"; seasonId: string | null;
}

export interface SnowBillingLine {
  id: string;
  companyId: string;
  snowEventId: string;
  customerId: string;
  termId: string | null;
  kind: "service" | "ice_melt" | "check" | "added";
  stopWorkId: string | null;
  stopId: string | null;
  method: TeamMethod | null;
  rateKey: string | null;
  description: string;
  detail: string | null;
  quantity: string;
  unit: string;
  rateCents: number | null;
  computedQuantity: string | null;
  computedRateCents: number | null;
  edited: boolean;
  included: boolean;
  flags: string[];
  sortOrder: number;
  amountCents: number | null;
  invoiced?: boolean;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  workPeople?: number | null;
  workHours?: number | null;
  workCorrectedFrom?: string | null;
}

export interface SnowBillingSettings {
  companyId: string;
  accumulationCheckCents: number;
  accumulationCheckDetail: string;
  accumulationCheckMemo: string;
  updatedById: string | null;
  updatedAt: string | null;
}

export interface CreateStormInvoicesResult {
  created: number;
  appended: number;
  invoiceIds: string[];
}

export interface SnowBillingCheckLine extends SnowBillingLine {
  customerName: string;
}

export interface SnowBillingCustomerGroup {
  customerId: string;
  customerName: string;
  termId: string | null;
  seasonLabel: string | null;
  termStatus: string | null;
  billingBasis: "time_and_materials" | "flat_rate" | "no_contract";
  serviced: boolean;
  teamSummary: string | null;
  primaryStopId?: string | null;
  lines: SnowBillingLine[];
  subtotalCents: number;
  missingServices?: SnowMissingService[];
  guide?: SnowBillingGuide | null;
}
/* SG3: restates SnowBillingGuideDto in lib/db/src/snowGuideContracts.ts. */
export type SnowGuideReason = "drifting" | "more_snow" | "ice" | "parked_cars" | "extra_areas" | "less_work" | "other";
export interface SnowBillingGuide {
  invoiced: boolean; seasonId: string; status: "in_range" | "above" | "below" | "no_guide" | "no_snowfall";
  band: "under_2" | "2_4" | "4_6" | "6_plus" | null; level: "light" | "full"; availableLevels: ("light" | "full")[];
  inches: number | null; stormsUsed: number | null; guideCents: number | null; lowCents: number | null;
  highCents: number | null; billCents: number; percentDiff: number | null; reason: SnowGuideReason | null;
  note: string | null; printOnInvoice: boolean; reasonNeeded: boolean; sentence: string | null;
}
export interface SnowGuideCheckInput {
  level?: "light" | "full"; reason?: SnowGuideReason | ""; note?: string; printOnInvoice?: boolean;
}
export interface SnowMissingService {
  stopId: string; method: TeamMethod; stopWorkId: string | null;
  suggestedHours: number | null; onlyService: boolean;
}

export interface SnowBillingReview {
  eventId: string;
  stormDate: string;
  eventStartDateTime?: string;
  eventEndDateTime?: string | null;
  weatherStatus?: "idle" | "running" | "done" | "failed";
  weatherStatusAt?: string | null;
  holiday: { isHoliday: boolean; name: string | null };
  accumulationCheck: {
    enabled: boolean;
    cents: number;
    scope: AccumulationCheckScope;
    defaultCents?: number;
    defaultDetail?: string;
    memo?: string;
  };
  customers: SnowBillingCustomerGroup[];
  checks: SnowBillingCheckLine[];
  summary: {
    includedTotalCents: number;
    servicedTotalCents: number;
    checksTotalCents: number;
    includedChecksCount: number;
    totalChecksCount: number;
    invoiceableCustomerCount: number;
    uninvoicedCustomerCount?: number;
    liveInvoiceCount?: number;
    billed?: boolean;
    missingRateCount: number;
    unparsedMinimumCount: number;
    holidayApplied: boolean;
    missingServiceCount?: number;
    guideReasonNeededCount?: number;
    guideTotalCents?: number;
  };
}
export interface StopWorkRow {
  id: string; method: TeamMethod; people: number; hours: number;
}
export interface RunStopBase {
  customerId: string; customerName: string; street: string | null; city: string | null;
  methods: TeamMethod[]; scopeNotes: Partial<Record<TeamMethod, string | null>>;
  priorityTag: string | null; siteNotes: string | null; unclearTrigger?: boolean;
}
export interface RunStop extends RunStopBase {
  id: string; teamId: string | null; sortOrder: number; status: RunStopStatus;
  arrivedAt: string | null; leftAt: string | null; enteredByOffice: boolean; skipReason: string | null;
  movedFromTeamId: string | null; oneOff: boolean; oneOffReason: string | null;
  iceMeltLbs: number | string | null; unclearTrigger: boolean;
  work?: StopWorkRow[]; suggestedHours?: number | null;
}
export interface RunProgress { total: number; done: number; onSite: number }
export interface RunTeam {
  id: string; name: string; color: string | null; kind: "crew" | "subcontractor" | "our_crew";
  /** Methods triggered on this storm's sheet (chips only). */
  methods: TeamMethod[];
  /** Methods the team can run this season: move destinations and one-off choices. */
  availableMethods?: TeamMethod[];
  warnings: SnowTeamWarning[]; subcontractor: { hasAppLogin: boolean } | null; hasAppLogin: boolean;
  stops: RunStop[]; belowTrigger: RunStopBase[]; progress: RunProgress;
}
export interface RunSheetsEnvelope {
  event: RunEvent; companyPhone: string | null; teams: RunTeam[]; propertyCount: number; progress: RunProgress;
}
export interface StormLogEntry { id: string; at: string; userId: string | null; text: string }
export interface SnowStormPhoto {
  id: string;
  companyId: string;
  snowEventId: string;
  customerId: string;
  mimeType: "image/jpeg";
  fileSize: number;
  originalFileName: string | null;
  caption: string | null;
  takenAt: string;
  uploadedById: string | null;
  createdAt: string;
  url: string;
  invoiceIssued: boolean;
}
export const SNOW_PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const SNOW_PHOTO_CAPTION_MAX = 240;

export function formatSnowPhotoFileName(originalFileName: string | null | undefined): string | null {
  const trimmed = originalFileName?.trim();
  if (!trimmed) return null;
  return /\.jpe?g$/i.test(trimmed) ? trimmed : `${trimmed} \u2192 JPG`;
}

export interface RunningResponse { event: RunEvent | null; sheets: RunSheetsEnvelope | null; readiness: SnowPlanReadiness | null }

export type RunStopAction =
  | { action: "arrive" } | { action: "leave" } | { action: "up" }
  | { action: "times"; arrivedAt: string; leftAt: string }
  | { action: "skip"; reason: string }
  | { action: "move"; toTeamId: string | null }
  | { action: "ice"; lbs: number }
  | { action: "work"; method: TeamMethod; people: number; hours: number }
  | { action: "services"; methods: TeamMethod[] }
  | { action: "remove" };

export const runSheetsKey = (companyId: string | null | undefined, eventId: string | null | undefined) =>
  ["/api/snow-events", eventId ?? null, "run-sheets", companyId ?? null] as const;
export const stormLogKey = (companyId: string | null | undefined, eventId: string | null | undefined) =>
  ["/api/snow-events", eventId ?? null, "log", companyId ?? null] as const;
export const stormPhotosKey = (companyId: string | null | undefined, eventId: string | null | undefined) =>
  ["/api/snow-events", eventId ?? null, "photos", companyId ?? null] as const;
export const stormEventKey = (companyId: string | null | undefined, eventId: string | null | undefined) =>
  ["/api/snow-events", eventId ?? null, "event", companyId ?? null] as const;
export const stormImpactsKey = (companyId: string | null | undefined, eventId: string | null | undefined) =>
  ["/api/snow-events", eventId ?? null, "impacts", companyId ?? null] as const;
export const stormBillingKey = (
  companyId: string | null | undefined,
  userId: string | null | undefined,
  eventId: string | null | undefined,
) => ["/api/snow-events", eventId ?? null, "billing", companyId ?? null, userId ?? null] as const;
export const stormInvoicesKey = (
  companyId: string | null | undefined,
  userId: string | null | undefined,
  eventId: string | null | undefined,
) => ["/api/snow-events", eventId ?? null, "invoices", companyId ?? null, userId ?? null] as const;
export const snowBillingSettingsKey = (
  companyId: string | null | undefined,
  userId: string | null | undefined,
) => ["/api/snow/billing-settings", companyId ?? null, userId ?? null] as const;
export const stormListKey = (companyId: string | null | undefined) => ["/api/snow-events", "list", companyId ?? null] as const;
export const customerSearchKey = (companyId: string | null | undefined, q: string) => ["/api/customers/search", companyId ?? null, q] as const;
/** The app's global staleTime is Infinity; live storm reads poll so crews' writes show up. */
export const LIVE_QUERY = { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true, refetchInterval: 15_000 } as const;
export const PREVIEW_QUERY = { staleTime: 30_000, refetchOnMount: true } as const;
export const runningKey = (companyId: string | null | undefined) => ["/api/snow/running", companyId ?? null] as const;
export const previewKey = (companyId: string | null | undefined, json: string) => ["/api/snow-events", "preview", companyId ?? null, json] as const;

/** Every run-sheet write touches event, impacts, sheets, log, the list and the Running card. */
export function invalidateStorm(qc: Pick<QueryClient, "invalidateQueries">) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ["/api/snow-events"] }),
    qc.invalidateQueries({ queryKey: ["/api/snow/running"] }),
  ]);
}

/** "" -> null, "3.5" -> 3.5, "abc" -> NaN */
export function parseInches(v: string | number | null | undefined): number | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : NaN;
}

export const isPaperTeam = (t: Pick<RunTeam, "kind" | "subcontractor">) => t.kind === "subcontractor" && !t.subcontractor?.hasAppLogin;
export const teamKindKey = (t: Pick<RunTeam, "kind" | "subcontractor">) =>
  t.kind === "our_crew" ? "snow.steps.ourCrewSubtitle" : t.kind === "crew" ? "snow.teams.kindCrew" : t.subcontractor?.hasAppLogin ? "snow.teams.kindSubApp" : "snow.teams.kindSubPaper";

export const nextStop = (t: Pick<RunTeam, "stops">) => t.stops.find(s => s.status === "on_site") ?? t.stops.find(s => s.status === "waiting") ?? null;
export const teamTriggeredMethods = (t: Pick<RunTeam, "stops">) => [...new Set(t.stops.flatMap(s => s.methods))];

export function stopHours(s: Pick<RunStop, "arrivedAt" | "leftAt">): number | null {
  if (!s.arrivedAt || !s.leftAt) return null;
  return Math.max(0, Date.parse(s.leftAt) - Date.parse(s.arrivedAt)) / 3600000;
}
export const clockTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";

/** datetime-local value in the browser's zone. */
export function toLocalInput(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export const teamAvailableMethods = (t: Pick<RunTeam, "availableMethods">): TeamMethod[] => t.availableMethods ?? [];
export function canMoveTo(methods: string[], team: Pick<RunTeam, "availableMethods">) {
  const can = teamAvailableMethods(team) as string[];
  return methods.every(m => m === "ice_melt" || can.includes(m));
}

export function formatCentsUsd(cents: number | null | undefined): string {
  if (cents == null) return "\u2014";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${(abs / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatQtyClean(qty: string | number | null | undefined): string {
  if (qty == null) return "";
  const s = String(qty).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return s;
  if (!s.includes(".")) return s;
  return s.replace(/\.?0+$/, "");
}

/** Plain text for texting a paper team. Labels come from i18n so this stays translatable. */
export function runSheetText(
  team: Pick<RunTeam, "name" | "stops">, eventName: string, phone: string | null,
  methodLabel: (m: TeamMethod) => string, textBack: (phone: string) => string,
) {
  const lines = team.stops.map((s, i) => {
    const what = s.methods.map(m => methodLabel(m) + (s.scopeNotes[m] ? ` (${s.scopeNotes[m]})` : "")).join(", ");
    return `${i + 1}. ${s.customerName}: ${what}${s.siteNotes ? ` - ${s.siteNotes}` : ""}`;
  });
  return [`${team.name} \u00b7 ${eventName}`, ...lines, ...(phone ? [textBack(phone)] : [])].join("\n");
}
