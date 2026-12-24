import { SEARCH_TYPES, type SearchType } from "../../../../lib/db/src/globalSearch";

/**
 * Recently opened records, per company. Type and ID only (never names, numbers or
 * gate codes), newest first, five of each type.
 */
export interface RecentRef { type: SearchType; id: string }
const PER_TYPE = 5;
const key = (companyId: string) => `recentItems:${companyId}`;
/** The earlier customer-only list, read until the first write replaces it. */
const oldKey = (companyId: string) => `recentCustomerIds:${companyId}`;

function parse(raw: string | null): unknown[] {
  try { const value: unknown = JSON.parse(raw ?? "[]"); return Array.isArray(value) ? value : []; }
  catch { return []; }
}
function bounded(refs: RecentRef[]): RecentRef[] {
  const seen = new Set<string>(), count = new Map<SearchType, number>();
  return refs.filter(({ type, id }) => {
    if (seen.has(`${type}:${id}`) || (count.get(type) ?? 0) >= PER_TYPE) return false;
    seen.add(`${type}:${id}`); count.set(type, (count.get(type) ?? 0) + 1);
    return true;
  });
}

export function getRecentItems(companyId: string | null | undefined): RecentRef[] {
  if (!companyId) return [];
  try {
    const stored = window.localStorage.getItem(key(companyId));
    const refs: RecentRef[] = stored !== null
      ? parse(stored).flatMap(value => {
        const { type, id } = (value ?? {}) as Partial<RecentRef>;
        return type && SEARCH_TYPES.includes(type) && typeof id === "string" && id ? [{ type, id }] : [];
      })
      : parse(window.localStorage.getItem(oldKey(companyId)))
        .flatMap(id => typeof id === "string" && id ? [{ type: "customer" as const, id }] : []);
    return bounded(refs);
  } catch { return []; }
}
function write(companyId: string, refs: RecentRef[]) {
  try {
    window.localStorage.setItem(key(companyId), JSON.stringify(bounded(refs)));
    window.localStorage.removeItem(oldKey(companyId));
  } catch { /* Browsing must still work when storage is unavailable. */ }
}
export function recordRecentItem(companyId: string | null | undefined, type: SearchType, id: string) {
  if (!companyId || !id) return;
  write(companyId, [{ type, id }, ...getRecentItems(companyId)]);
}

export const getRecentCustomerIds = (companyId: string | null | undefined): string[] =>
  getRecentItems(companyId).filter(ref => ref.type === "customer").map(ref => ref.id);
export const recordRecentCustomer = (companyId: string | null | undefined, id: string) =>
  recordRecentItem(companyId, "customer", id);
export function removeRecentCustomer(companyId: string | null | undefined, id: string) {
  if (!companyId) return;
  write(companyId, getRecentItems(companyId).filter(ref => ref.type !== "customer" || ref.id !== id));
}
