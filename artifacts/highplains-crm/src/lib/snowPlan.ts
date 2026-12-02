import { TEAM_METHODS, type SnowTeam, type TeamMethod } from "@/lib/snow";
import type { CustomerDocumentDto } from "@/components/customer/documents/documentModel";

/* SN4 client contracts. These mirror lib/db/src/snowPlanContracts.ts (the server owner);
   the CRM bundle does not import @workspace/db, so the shapes are restated here. */

export type SnowMethod = TeamMethod;
export interface SnowPlanNeed {
  id: string; method: SnowMethod; teamId: string | null; triggerOverrideInches: number | null;
  overrideReason: string | null; scopeNote: string | null; effectiveTrigger: number | null; validTeam: boolean;
}
export type SnowPlanIssueCode = "missing_team" | "triggers" | "map" | "coverage";
export type SnowPriorityTag = "open_by_7am" | "daytime_traffic";
export interface SnowPlanProperty {
  id: string; name: string; street: string; city: string;
  contract: { agreementId: string; termId: string; label: string; snowTriggers: string | null; snowWalksInches: number | null; snowDrivesInches: number | null };
  areas: string[]; needs: SnowPlanNeed[];
  settings: { priorityTag: SnowPriorityTag | null; mapRequestedOn: string | null; notes: string | null };
  hasSnowMap: boolean; snowMapDocuments: CustomerDocumentDto[]; issues: { code: SnowPlanIssueCode; reason: string | null }[];
}
export interface SnowPlanReadiness { assignedNeeds: number; totalNeeds: number; missingTeam: number; triggers: number; map: number; equipment: number }
export type SnowPlanTeam = SnowTeam & { stops: { customerId: string; sortOrder: number }[] };
export interface SnowPlanResponse {
  asOf: string; today?: string; properties: SnowPlanProperty[]; teams: SnowPlanTeam[]; readiness: SnowPlanReadiness; unassignedPeople: { id: string; name: string }[];
}
export interface SnowNeedInput { method: SnowMethod; teamId: string | null; triggerOverrideInches: number | null; overrideReason: string | null; scopeNote: string | null }

export const snowPlanKey = (companyId: string | null | undefined, seasonId: string | null | undefined) => ["/api/snow/plan", companyId ?? null, seasonId ?? null] as const;

/* ---------- Readiness filters ---------- */
export type PlanTile = "all" | "team" | "trig" | "map" | "equip";
export const TILE_ISSUE: Partial<Record<PlanTile, SnowPlanIssueCode>> = { team: "missing_team", trig: "triggers", map: "map" };
export const passesIssue = (p: Pick<SnowPlanProperty, "issues">, tile: PlanTile | null) => {
  const code = tile ? TILE_ISSUE[tile] : undefined;
  return !code || p.issues.some(i => i.code === code);
};

/* ---------- Needs ---------- */
export const needsTeam = (n: Pick<SnowPlanNeed, "teamId" | "validTeam">) => !n.teamId || !n.validTeam;
export const methodOrder = (m: SnowMethod) => TEAM_METHODS.indexOf(m);
export const sortNeeds = <T extends { method: SnowMethod }>(needs: T[]) => [...needs].sort((a, b) => methodOrder(a.method) - methodOrder(b.method));

export function contractDepthFor(method: SnowMethod, c: { snowWalksInches: number | null; snowDrivesInches: number | null }): number | null {
  if (method === "ice_melt") return null;
  return method === "hand" || method === "snowblower" || method === "atv" ? c.snowWalksInches : c.snowDrivesInches;
}
/** null -> "?" (not stated), 0 -> "Any", else 2". The caller passes translated words. */
export function triggerLabel(v: number | null | undefined, words: { any: string; unknown: string }) {
  if (v == null) return words.unknown;
  if (v === 0) return words.any;
  return `${v}\u201d`;
}

export const needToInput = (n: SnowPlanNeed): SnowNeedInput => ({
  method: n.method, teamId: n.teamId, triggerOverrideInches: n.triggerOverrideInches, overrideReason: n.overrideReason, scopeNote: n.scopeNote,
});

/** Whole-card drop: one PUT carrying the property's full need set with `methods` moved to `teamId`. */
export function wholeCardPayload(p: Pick<SnowPlanProperty, "needs">, needIds: string[], teamId: string): { needs: SnowNeedInput[] } {
  const owned = new Set(p.needs.filter(n => n.teamId === teamId).map(n => n.method));
  return { needs: sortNeeds(p.needs).map(n => {
    const move = needIds.includes(n.id) && !owned.has(n.method);
    if (move) owned.add(n.method);
    return { ...needToInput(n), teamId: move ? teamId : n.teamId };
  }) };
}
/** Methods a whole card carries: from the queue, the ones needing a team; from a lane, the ones that team does. */
export function cardMethods(p: Pick<SnowPlanProperty, "needs">, from: string) {
  return sortNeeds(p.needs).filter(n => (from === "queue" ? needsTeam(n) : n.teamId === from)).map(n => n.id);
}
/** Whole card: every need on the property the destination team runs. When none fit, the dragged
    methods are sent unchanged so the server's 409 explains why. */
export function wholeCardMethods(p: Pick<SnowPlanProperty, "needs">, team: Pick<SnowTeam, "methods" | "id">, from: string) {
  const carried = cardMethods(p, from);
  const available = p.needs.filter(n => carried.includes(n.id)
    && !p.needs.some(other => other.method === n.method && other.teamId === team.id));
  const fit = available.filter(n => team.methods.includes(n.method));
  return (fit.length ? fit : available).map(n => n.id);
}
/** Keep only what the target runs; if nothing fits, keep all so the server's 409 message explains why. */
export function methodsForTeam(methods: SnowMethod[], team: Pick<SnowTeam, "methods">) {
  const fit = methods.filter(m => team.methods.includes(m));
  return fit.length ? fit : methods;
}

/* ---------- Stops ---------- */
export const orderedStopIds = (team: Pick<SnowPlanTeam, "stops">) => [...team.stops].sort((a, b) => a.sortOrder - b.sortOrder).map(s => s.customerId);
/** Exact full stop set (includes stored stops with no visible property) with `id` moved before `beforeId` (or to the end). */
export function moveStop(ids: string[], id: string, beforeId: string | null): string[] {
  if (!ids.includes(id) || beforeId === id) return ids;
  const rest = ids.filter(x => x !== id);
  const at = beforeId ? rest.indexOf(beforeId) : -1;
  if (at < 0) rest.push(id); else rest.splice(at, 0, id);
  return rest;
}
export const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/* ---------- Drawer drafts ---------- */
export interface TeamDraft { needId?: string; draftKey?: string; teamId: string; note: string }
let nextDraftKey = 0;
export const blankTeamDraft = (): TeamDraft => ({ draftKey: `draft-${++nextDraftKey}`, teamId: "", note: "" });
export const teamDraftKey = (method: SnowMethod, row: TeamDraft) => row.needId ?? row.draftKey ?? `${method}|${row.teamId}`;
export interface NeedDraft { method: SnowMethod; needed: boolean; trigger: string; reason: string; teams: TeamDraft[] }
export type NeedDrafts = Record<SnowMethod, NeedDraft>;

export function draftsFromProperty(p: Pick<SnowPlanProperty, "needs">): NeedDrafts {
  const out = {} as NeedDrafts;
  for (const m of TEAM_METHODS) {
    const rows = p.needs.filter(x => x.method === m);
    const n = rows[0];
    out[m] = {
      method: m, needed: !!n, teams: rows.length ? rows.map(row => ({ needId: row.id, teamId: row.teamId ?? "", note: row.scopeNote ?? "" })) : [blankTeamDraft()],
      trigger: n?.triggerOverrideInches != null ? String(n.triggerOverrideInches) : "",
      reason: n?.overrideReason ?? "",
    };
  }
  return out;
}

const TRIGGER_RE = /^\d{1,3}(\.\d)?$/;
/** Override depth for a draft row: null when blank or equal to the contract. undefined = not a valid number. */
export function overrideOf(d: NeedDraft, contract: { snowWalksInches: number | null; snowDrivesInches: number | null }): number | null | undefined {
  if (d.method === "ice_melt") return null;
  const raw = d.trigger.trim();
  if (!raw) return null;
  if (!TRIGGER_RE.test(raw)) return undefined;
  const v = Number(raw);
  return v === contractDepthFor(d.method, contract) ? null : v;
}
/** First problem as { method, key } (i18n key), or null. A problem blocks the save and keeps the draft. */
export function draftProblem(drafts: NeedDrafts, contract: { snowWalksInches: number | null; snowDrivesInches: number | null }) {
  for (const m of TEAM_METHODS) {
    const d = drafts[m];
    if (!d.needed) continue;
    const assigned = d.teams.filter(row => row.teamId);
    if (new Set(assigned.map(row => row.teamId)).size !== assigned.length)
      return { method: m, key: "snow.plan.drawer.duplicateTeam" };
    if (d.teams.length > 1 && d.teams.some(row => !row.teamId))
      return { method: m, key: "snow.plan.drawer.emptyTeam" };
    if (TEAM_METHODS.reduce((sum, method) => sum + (drafts[method].needed ? Math.max(1, drafts[method].teams.length) : 0), 0) > 30)
      return { method: m, key: "snow.plan.drawer.tooManyNeeds" };
    const o = overrideOf(d, contract);
    if (o === undefined) return { method: m, key: "snow.plan.drawer.badTrigger" };
    if (o != null && !d.reason.trim()) return { method: m, key: "snow.plan.drawer.reasonRequired" };
  }
  return null;
}
export function needsPayload(drafts: NeedDrafts, contract: { snowWalksInches: number | null; snowDrivesInches: number | null }): { needs: SnowNeedInput[] } {
  const needs: SnowNeedInput[] = [];
  for (const m of TEAM_METHODS) {
    const d = drafts[m];
    if (!d.needed) continue;
    const o = overrideOf(d, contract) ?? null;
    for (const row of d.teams.length ? d.teams : [{ teamId: "", note: "" }])
      needs.push({ method: m, teamId: row.teamId || null, triggerOverrideInches: o, overrideReason: o != null ? d.reason.trim() || null : null, scopeNote: row.note.trim() || null });
  }
  return { needs };
}
