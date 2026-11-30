/** Pure list shaping for the RFPs action list. Classification is server-owned (nextAction). */
import { isRfpAction, type EstimateActionMessage, type RfpActionTicket } from "@shared/schema";
import { daysBetweenYmd, messageParams } from "@/lib/estimateActionList";
import { denverToday, isCalendarDate } from "@/lib/estimateBuilder";
export { RFP_ACTION_BUCKETS, isRfpAction, compareRfpRows, flattenRfpBoard, hasLiveRfpContract, rfpOnboardingDone, RFP_ONBOARDING_KEYS } from "@shared/schema";
export type { RfpActionBucket, RfpActionTicket } from "@shared/schema";

export interface RfpBoardResponse { stages: { key: string; tickets: RfpActionTicket[] }[] }
export const RFP_SCOPES = ["urgent", "action", "waiting", "all"] as const;
export type RfpScope = typeof RFP_SCOPES[number];
export type RfpCardBucket = "start" | "review" | "draft" | "follow_up" | "onboard";

export function inRfpScope(t: RfpActionTicket, scope: RfpScope): boolean {
  const { bucket, urgency } = t.nextAction;
  switch (scope) {
    case "urgent": return isRfpAction(bucket) && urgency === "red";
    case "action": return isRfpAction(bucket);
    case "waiting": return bucket === "waiting";
    case "all": return true;
  }
}

/** Known seeded values are translated; custom answers remain exactly as entered. */
export function rfpAnswerKey(kind: "service" | "source", value: string | null | undefined): string {
  const keys: Record<string, string> = kind === "service" ? {
    "Maintenance only": "maintenance", "Snow Removal Only": "snow", "Maintenance & Snow Removal": "both", Custom: "custom",
  } : { Email: "email", Phone: "phone", Referral: "referral", "Property Manager": "propertyManager", City: "city", Website: "website", Other: "other" };
  return keys[value ?? ""] ? `rfpActions.answers.${kind}.${keys[value!]}` : "";
}
export interface RfpFilters { search: string; assignee: string; serviceLabel?: string }
export function matchesRfpFilters(t: RfpActionTicket, f: RfpFilters): boolean {
  if (f.assignee === "unassigned" ? !!t.assignee : f.assignee !== "everyone" && t.assignee?.id !== f.assignee) return false;
  const q = f.search.trim().toLowerCase();
  if (!q) return true;
  return [t.customer?.name, t.title, t.answers?.service_request_type, f.serviceLabel].some(v => !!v && v.toLowerCase().includes(q));
}

export function rfpAssigneesOf(rows: RfpActionTicket[]): { id: string; name: string }[] {
  const map = new Map<string, string>();
  for (const r of rows) if (r.assignee) map.set(r.assignee.id, r.assignee.name);
  return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

const LIVE = (s: string) => s !== "lost" && s !== "cancelled";
/** Cards total all linked seasons; only the header is restricted to sent. */
export const linkedContractCents = (t: RfpActionTicket) =>
  t.contracts.reduce((s, c) => s + (c.annualPriceCents ?? 0), 0);
export const hasPricedContract = (t: RfpActionTicket) => t.contracts.some(c => c.annualPriceCents != null);
/** Annual price out with property managers (contracts in sent status). */
export const sentContractCents = (t: RfpActionTicket) =>
  t.contracts.filter(c => c.displayStatus === "sent").reduce((s, c) => s + (c.annualPriceCents ?? 0), 0);
/** The contract the row summarizes: first live, else first. */
export const primaryContract = (t: RfpActionTicket) => t.contracts.find(c => LIVE(c.displayStatus)) ?? t.contracts[0] ?? null;
export const draftContract = (t: RfpActionTicket) => t.contracts.find(c => c.displayStatus === "draft") ?? null;

/** Days from today to the Response due date (negative = past). null when unset or malformed. */
export function responseDueIn(t: Pick<RfpActionTicket, "answers">, today: string): number | null {
  const d = t.answers?.proposal_due_date;
  return d && isCalendarDate(d) ? daysBetweenYmd(today, d) : null;
}

/** Whole-dollar amount, as the approved action-center reference shows contract prices. */
export function formatDollars(cents: number, lang: string): string {
  return new Intl.NumberFormat(lang === "es" ? "es-US" : "en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Math.round(cents / 100));
}

/** "Dec 19" within the current Colorado year, "Jan 2, 2027" otherwise. Built from date components only. */
export function formatRfpDate(ymd: string | null | undefined, lang: string, today: string = denverToday()): string {
  if (!ymd || !isCalendarDate(ymd)) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  return date.toLocaleDateString(lang === "es" ? "es-US" : "en-US", {
    timeZone: "UTC", month: "short", day: "numeric", ...(String(y) === today.slice(0, 4) ? {} : { year: "numeric" }),
  });
}

/** The Colorado calendar day of a stored timestamp (history rows are instants, not dates). */
export function coloradoDayOf(timestamp: string): string | null {
  const at = new Date(timestamp);
  return Number.isNaN(at.getTime()) ? null : denverToday(at);
}

/** Translate a server message; responseDue picks past/today/future wording from its signed count. */
export function rfpMessage(m: EstimateActionMessage, lang: string): [string, Record<string, string | number>] {
  const params = messageParams(m, lang);
  if (typeof m.params?.date === "string" && isCalendarDate(m.params.date)) params.date = formatRfpDate(m.params.date, lang);
  if (m.key === "rfpActions.reason.responseDue" && typeof m.params?.count === "number") {
    const c = m.params.count;
    if (c < 0) return ["rfpActions.reason.responseDuePast", { ...params, count: -c }];
    if (c === 0) return ["rfpActions.reason.responseDueToday", params];
  }
  return [m.key, params];
}

/* ── Session restore ─────────────────────────────────────────────── */
export const RFP_LIST_STATE_KEY = "highplains.rfps.list.v1";
export const RFP_LIST_STATE_TTL_MS = 30 * 60_000;
const MAX_OPEN = 50;
export interface RfpListState { scope: RfpScope; bucket: RfpCardBucket | null; search: string; assignee: string; open: string[]; scrollY: number }
interface Stored extends RfpListState { v: 1; owner: string; savedAt: number }
const CARD_BUCKETS: readonly string[] = ["start", "review", "draft", "follow_up", "onboard"];

export function saveRfpListState(owner: string, s: RfpListState, now = Date.now()) {
  try {
    const body: Stored = { v: 1, owner, savedAt: now, scope: s.scope, bucket: s.bucket, search: s.search.slice(0, 200),
      assignee: s.assignee.slice(0, 200), open: s.open.slice(0, MAX_OPEN), scrollY: Math.max(0, Math.round(s.scrollY) || 0) };
    sessionStorage.setItem(RFP_LIST_STATE_KEY, JSON.stringify(body));
  } catch { /* storage unavailable: nothing to remember */ }
}

/** Reads state saved by the same company/user/role within 30 minutes. Anything malformed is dropped. */
export function loadRfpListState(owner: string, now = Date.now()): RfpListState | null {
  try {
    const raw = sessionStorage.getItem(RFP_LIST_STATE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Stored>;
    if (!v || v.v !== 1 || v.owner !== owner || typeof v.savedAt !== "number") return null;
    if (now - v.savedAt >= RFP_LIST_STATE_TTL_MS || v.savedAt > now + 60_000) { sessionStorage.removeItem(RFP_LIST_STATE_KEY); return null; }
    return {
      scope: (RFP_SCOPES as readonly string[]).includes(v.scope as string) ? v.scope as RfpScope : "action",
      bucket: CARD_BUCKETS.includes(v.bucket as string) ? v.bucket as RfpCardBucket : null,
      search: typeof v.search === "string" ? v.search.slice(0, 200) : "",
      assignee: typeof v.assignee === "string" && v.assignee ? v.assignee.slice(0, 200) : "everyone",
      open: Array.isArray(v.open) ? v.open.filter((x): x is string => typeof x === "string").slice(0, MAX_OPEN) : [],
      scrollY: typeof v.scrollY === "number" && v.scrollY > 0 ? v.scrollY : 0,
    };
  } catch { return null; }
}
