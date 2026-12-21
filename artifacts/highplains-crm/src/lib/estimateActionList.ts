/** Pure list shaping for the Estimates action list. Classification is server-owned (nextAction). */
import { flattenActionBoard, isAction, type EstimateActionMessage, type EstimateActionTicket } from "@shared/schema";
export { ACTION_BUCKETS, isAction, compareRows, type ActionBucket } from "@shared/schema";
import { denverToday, formatCalendarDate, isCalendarDate } from "@/lib/estimateBuilder";
export { addDaysYmd } from "@/lib/schedulingStatus";

export interface ActionBoardResponse { stages: { key: string; tickets: EstimateActionTicket[] }[] }
export const SCOPES = ["urgent", "action", "waiting", "won", "all"] as const;
export type Scope = typeof SCOPES[number];
export const LIST_GROUPS = ["urgent", "action", "waiting", "other"] as const;
export type ListGroup = typeof LIST_GROUPS[number];
export const WON_WINDOW_DAYS = 30;

const ymdToUtc = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return Date.UTC(y, m - 1, d); };
export function daysBetweenYmd(from: string, to: string): number {
  return Math.round((ymdToUtc(to) - ymdToUtc(from)) / 86_400_000);
}

export function flattenBoard(data: ActionBoardResponse | undefined): EstimateActionTicket[] {
  return flattenActionBoard(data);
}

/** Project Center split of the board (client-side only; the server's stages are unchanged). */
export type BoardStageFilter = "requests" | "estimates";
export const BOARD_STAGE_FILTERS: Record<BoardStageFilter, readonly string[]> = {
  requests: ["new"],
  estimates: ["estimating", "proposal", "sent", "decision"],
};
export function parseBoardStage(search: string): BoardStageFilter | null {
  const v = new URLSearchParams(search).get("stage");
  return v === "requests" || v === "estimates" ? v : null;
}
/** Parse `?tab=` with default `"all"` when omitted or not in the allowed tabs. */
export function parseBoardTab(search: string, allowed: readonly Scope[] = SCOPES): Scope {
  const v = new URLSearchParams(search).get("tab");
  return v && (allowed as readonly string[]).includes(v) ? (v as Scope) : "all";
}
export function buildBoardTabUrl(search: string, tab: Scope, basePath = "/dashboard/estimates"): string {
  const params = new URLSearchParams(search);
  params.set("tab", tab);
  return `${basePath}?${params.toString()}`;
}
export type StagedRow = EstimateActionTicket & { stage: string };
/** Flatten while keeping each row's board stage key. */
export function flattenBoardWithStage(data: ActionBoardResponse | undefined): StagedRow[] {
  return flattenActionBoard({ stages: (data?.stages ?? []).map((s) => ({ tickets: s.tickets.map((t) => ({ ...t, stage: s.key })) })) });
}
export function inBoardStage(row: { stage: string }, filter: BoardStageFilter | null): boolean {
  return !filter || BOARD_STAGE_FILTERS[filter].includes(row.stage);
}

export function rowGroup(t: EstimateActionTicket): ListGroup {
  if (isAction(t.nextAction.bucket)) return t.nextAction.urgency === "red" ? "urgent" : "action";
  if (t.nextAction.bucket === "waiting") return "waiting";
  return "other";
}

export function groupRows(rows: readonly EstimateActionTicket[]): { key: ListGroup; rows: EstimateActionTicket[] }[] {
  const buckets: Record<ListGroup, EstimateActionTicket[]> = { urgent: [], action: [], waiting: [], other: [] };
  for (const r of rows) buckets[rowGroup(r)].push(r);
  return LIST_GROUPS.map((key) => ({ key, rows: buckets[key] })).filter((g) => g.rows.length > 0);
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const v = Date.parse(iso);
  return Number.isNaN(v) ? null : v;
}

function earliestDueYmd(t: EstimateActionTicket): string | null {
  const candidates: string[] = [];
  if (t.followUpDate && isCalendarDate(t.followUpDate)) candidates.push(t.followUpDate);
  if (t.estimate?.status === "sent" && t.estimate.validUntil && isCalendarDate(t.estimate.validUntil)) {
    candidates.push(t.estimate.validUntil);
  }
  if (!candidates.length) return null;
  candidates.sort();
  return candidates[0];
}

function idleOrStageDays(t: EstimateActionTicket, today: string): number {
  if (t.nextAction.bucket === "finish" && t.estimate?.draftEditedAt) {
    const editedMs = parseMs(t.estimate.draftEditedAt);
    if (editedMs !== null) return Math.max(0, daysBetweenYmd(denverToday(new Date(editedMs)), today));
  }
  return t.daysInStage;
}

function urgentOverdueDays(t: EstimateActionTicket, today: string): number {
  const due = earliestDueYmd(t);
  if (due !== null) return daysBetweenYmd(due, today);
  const { key, params } = t.nextAction.reason;
  if (key === "estimateActions.reason.overdue" && typeof params?.count === "number") return params.count;
  if (key === "estimateActions.reason.due") return 0;
  if (key === "estimateActions.reason.expires" && typeof params?.count === "number") return -params.count;
  return idleOrStageDays(t, today);
}

function compareOldestCreated(a: EstimateActionTicket, b: EstimateActionTicket): number {
  const ca = parseMs(a.createdAt), cb = parseMs(b.createdAt);
  if (ca !== null && cb !== null) return ca - cb;
  if (ca !== null) return -1;
  if (cb !== null) return 1;
  return b.daysInStage - a.daysInStage;
}

function activityMs(t: EstimateActionTicket): number {
  const vals = [t.updatedAt, t.estimate?.acceptedAt, t.estimate?.draftEditedAt, t.estimate?.sentAt, t.createdAt]
    .map(parseMs)
    .filter((v): v is number => v !== null);
  return vals.length ? Math.max(...vals) : 0;
}

function compareRowNumber(a: EstimateActionTicket, b: EstimateActionTicket): number {
  const na = a.estimate?.number ?? a.estimateNumber ?? a.id;
  const nb = b.estimate?.number ?? b.estimateNumber ?? b.id;
  return na.localeCompare(nb, undefined, { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id);
}

/**
 * Project Center action-list ordering (used in All and every sub-tab):
 * 1. Urgent: most overdue first.
 * 2. Needs action: soonest due or most overdue first, then oldest created.
 * 3. Waiting on customer: oldest sent first (longest wait on top).
 * 4. Everything else: newest activity first.
 * Ties are broken stably by estimate or ticket number.
 */
export function compareActionListRows(a: EstimateActionTicket, b: EstimateActionTicket, today: string = denverToday()): number {
  const ga = rowGroup(a), gb = rowGroup(b);
  if (ga !== gb) return LIST_GROUPS.indexOf(ga) - LIST_GROUPS.indexOf(gb);
  if (ga === "urgent") {
    return urgentOverdueDays(b, today) - urgentOverdueDays(a, today)
      || compareOldestCreated(a, b)
      || compareRowNumber(a, b);
  }
  if (ga === "action") {
    const da = earliestDueYmd(a), db = earliestDueYmd(b);
    if (da !== null && db !== null) {
      const cmp = da.localeCompare(db);
      if (cmp !== 0) return cmp;
    } else if (da !== null || db !== null) {
      return da !== null ? -1 : 1;
    }
    return compareOldestCreated(a, b) || compareRowNumber(a, b);
  }
  if (ga === "waiting") {
    const sa = parseMs(a.estimate?.sentAt), sb = parseMs(b.estimate?.sentAt);
    if (sa !== null && sb !== null && sa !== sb) return sa - sb;
    if (sa !== null && sb === null) return -1;
    if (sa === null && sb !== null) return 1;
    return b.daysInStage - a.daysInStage || compareOldestCreated(a, b) || compareRowNumber(a, b);
  }
  return activityMs(b) - activityMs(a) || compareRowNumber(a, b);
}

/** Accepted within the last 30 Colorado calendar days (inclusive of today). */
export function isRecentlyWon(t: EstimateActionTicket, today: string = denverToday()): boolean {
  if (t.nextAction.bucket !== "won") return false;
  const at = t.estimate?.acceptedAt;
  if (!at) return false;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return false;
  const diff = daysBetweenYmd(denverToday(d), today);
  return diff >= 0 && diff < WON_WINDOW_DAYS;
}

export function inScope(t: EstimateActionTicket, scope: Scope, today?: string): boolean {
  const { bucket, urgency } = t.nextAction;
  switch (scope) {
    case "urgent": return isAction(bucket) && urgency === "red";
    case "action": return isAction(bucket);
    case "waiting": return bucket === "waiting";
    case "won": return isRecentlyWon(t, today);
    case "all": return true;
  }
}

export interface Filters { search: string; assignee: string }
export function matchesFilters(t: EstimateActionTicket, f: Filters): boolean {
  if (f.assignee === "unassigned" ? !!t.assignee : f.assignee !== "everyone" && t.assignee?.id !== f.assignee) return false;
  const q = f.search.trim().toLowerCase();
  if (!q) return true;
  return [t.customer?.name, t.title, t.estimate?.number, t.estimateNumber].some(v => !!v && v.toLowerCase().includes(q));
}

export function assigneesOf(rows: EstimateActionTicket[]): { id: string; name: string }[] {
  const map = new Map<string, string>();
  for (const r of rows) if (r.assignee) map.set(r.assignee.id, r.assignee.name);
  return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Customer-facing total after discounts (gross subtotal only for older payloads). */
export const subtotal = (t: EstimateActionTicket) => t.estimate?.totalCents ?? t.estimate?.subtotalCents ?? 0;

export function canQuickSend(t: EstimateActionTicket): boolean {
  const e = t.estimate;
  return t.nextAction.bucket === "finish" && !!e && e.status === "draft" && e.lineCount > 0 && e.linesNeedingPrice === 0 && (e.subtotalCents ?? 0) > 0;
}

/** Message params with calendar dates formatted client-side. */
export function messageParams(m: EstimateActionMessage, lang: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(m.params ?? {})) out[k] = k === "date" && typeof v === "string" && isCalendarDate(v) ? formatCalendarDate(v, lang) : v;
  return out;
}
