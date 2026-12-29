import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useSearch } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest } from "@/lib/queryClient";
import { SNOW_ROLES, type SnowRole } from "@shared/schema";

/* SN1 client contracts for the Snow section. Seasons are owned by the existing
   `seasons` table; the selected one lives only in the URL (?season=). */

export { SNOW_ROLES };
export type { SnowRole };

export const SNOW_VIEW_ROLES = ["admin", "office", "field_manager"] as const;
export const SNOW_EDIT_ROLES = ["admin", "office"] as const;

type ViewerLike = { activeRole?: string | null; accessRole?: string | null } | null | undefined;
export const canEditSnow = (u: ViewerLike) =>
  !!u && ((SNOW_EDIT_ROLES as readonly string[]).includes(u.activeRole ?? "") || (SNOW_EDIT_ROLES as readonly string[]).includes(u.accessRole ?? ""));

export const isSnowRole = (v: unknown): v is SnowRole => typeof v === "string" && (SNOW_ROLES as readonly string[]).includes(v);

export interface SnowSeason { id: string; name: string; startDate: string | null; endDate: string | null; [k: string]: unknown }
export interface SnowSeasonResponse { season: SnowSeason | null; seasons: SnowSeason[] }
export type SnowOwnership = "rental" | "subcontractor";
export interface SnowSeasonEquipmentRow {
  id: string; companyId: string; seasonId: string; name: string; makeModel: string | null; snowRole: SnowRole;
  ownership: SnowOwnership; rentalVendor: string | null; rentalRate: string | null; rentalFrom: string | null; rentalTo: string | null;
  subcontractorId: string | null; notes: string | null; createdAt?: string; updatedAt?: string;
}
export interface SnowEquipmentItem {
  id: string; name: string; equipmentType: string; status: string; make?: string | null; model?: string | null; snowRole?: SnowRole | null;
  year?: number | null; licensePlate?: string | null;
}

/** Same convention as qboJson: requests carry the initiating company so a switch mid-flight is rejected server-side. */
export async function snowJson<T>(method: string, url: string, companyId: string | null | undefined, body?: unknown): Promise<T> {
  const res = await apiRequest(method, url, body, { headers: companyId ? { "X-Company-Id": companyId } : {} });
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Snow reads are projections of facts other actors edit (and of the Colorado date), so never cache forever. */
export const SNOW_QUERY_OPTIONS = { staleTime: 30_000, refetchOnMount: true } as const;

/** Equipment saves change the Snow projection; equipment rows themselves live under the /api/equipment prefix. */
export function invalidateEquipmentProjections(qc: Pick<QueryClient, "invalidateQueries">) {
  void qc.invalidateQueries({ queryKey: ["/api/equipment"] });
  void qc.invalidateQueries({ queryKey: ["/api/snow/equipment"] });
  void qc.invalidateQueries({ queryKey: ["/api/snow/teams"] });
  void qc.invalidateQueries({ queryKey: ["/api/snow/plan"] });
}
/** Header carrying the initiating company, same convention as snowJson/qboJson. */
export const companyHeaders = (companyId: string | null | undefined) => (companyId ? { headers: { "X-Company-Id": companyId } } : undefined);

export const snowSeasonKey = (companyId: string | null | undefined, param: string | null) => ["/api/snow/season", companyId ?? null, param ?? ""] as const;
export const snowEquipmentKey = (companyId: string | null | undefined) => ["/api/snow/equipment", companyId ?? null] as const;
export const seasonEquipmentKey = (companyId: string | null | undefined, seasonId: string | null | undefined) =>
  ["/api/snow/season-equipment", companyId ?? null, seasonId ?? null] as const;

export function seasonParamFrom(search: string): string | null {
  const v = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("season");
  return v && v.trim() ? v : null;
}
/** Explicit season from the URL; null means "use the server default". */
export function useSnowSeasonParam(): string | null {
  return seasonParamFrom(useSearch());
}
/** Append the explicit season (if any) to a Snow href. */
export function withSeason(href: string, season: string | null | undefined): string {
  if (!season) return href;
  const [path, q = ""] = href.split("?");
  const p = new URLSearchParams(q);
  p.set("season", season);
  return `${path}?${p.toString()}`;
}

export function useSnowSeason() {
  const { user } = useAuth();
  const param = useSnowSeasonParam();
  const companyId = user?.activeCompanyId ?? null;
  const q = useQuery<SnowSeasonResponse>({
    queryKey: snowSeasonKey(companyId, param),
    queryFn: () => snowJson("GET", param ? `/api/snow/season?season=${encodeURIComponent(param)}` : "/api/snow/season", companyId),
    enabled: !!companyId,
    ...SNOW_QUERY_OPTIONS,
  });
  return { ...q, param, companyId };
}

export type SnowRailKey = "events" | "plan" | "teams" | "people" | "equipment" | "history" | "guide";
export const SNOW_FIXED = ["plan", "teams", "people", "equipment", "history", "guide"] as const;
export function snowRailKey(path: string): SnowRailKey | null {
  const m = path.split(/[?#]/)[0].match(/^\/dashboard\/snow(?:\/(.*))?$/);
  if (!m) return null;
  const seg = m[1]?.split("/")[0];
  if (seg && (SNOW_FIXED as readonly string[]).includes(seg)) return seg as SnowRailKey;
  return "events";
}

/** "2027-02-28" -> "02/28" */
export const shortDate = (d: string | null | undefined) => (d ? d.slice(5, 10).replace("-", "/") : "");
export const endsBeforeSeason = (row: Pick<SnowSeasonEquipmentRow, "ownership" | "rentalTo">, season: SnowSeason | null | undefined) =>
  row.ownership === "rental" && !!row.rentalTo && !!season?.endDate && row.rentalTo.slice(0, 10) < season.endDate.slice(0, 10);

const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v.trim());
export interface SeasonEquipmentDraft {
  name: string; makeModel: string; snowRole: SnowRole | ""; ownership: SnowOwnership;
  rentalVendor: string; rentalRate: string; rentalFrom: string; rentalTo: string;
  subcontractorId: string; notes: string;
}
export function seasonEquipmentPayload(d: SeasonEquipmentDraft) {
  const rental = d.ownership === "rental";
  return {
    name: d.name.trim(), makeModel: blank(d.makeModel), snowRole: d.snowRole, ownership: d.ownership,
    rentalVendor: rental ? blank(d.rentalVendor) : null, rentalRate: rental ? blank(d.rentalRate) : null,
    rentalFrom: rental ? blank(d.rentalFrom) : null, rentalTo: rental ? blank(d.rentalTo) : null,
    subcontractorId: rental ? null : blank(d.subcontractorId), notes: blank(d.notes),
  };
}

export const emptySeasonEquipmentDraft = (): SeasonEquipmentDraft => ({
  name: "", makeModel: "", snowRole: "", ownership: "rental", rentalVendor: "", rentalRate: "", rentalFrom: "", rentalTo: "", subcontractorId: "", notes: "",
});
/** Client-side checks shared by the Equipment dialog and the inline add on Teams. Returns an i18n key or null. */
export function seasonEquipmentProblem(d: SeasonEquipmentDraft): string | null {
  if (!d.name.trim()) return "snow.equip.nameRequired";
  if (!d.snowRole) return "snow.equip.roleRequired";
  if (d.ownership === "rental" && d.rentalFrom && d.rentalTo && d.rentalTo < d.rentalFrom) return "snow.equip.datesOrder";
  if (d.ownership === "subcontractor" && !d.subcontractorId) return "snow.equip.subRequired";
  return null;
}

/* ---------------- SN2: subcontractors, snow people, snow teams ---------------- */

export const PERSON_ROLES = ["shoveler", "truck_driver", "skid_driver", "atv_driver"] as const;
export type PersonRole = typeof PERSON_ROLES[number];
export const TEAM_METHODS = ["hand", "snowblower", "atv", "plow", "skid", "ice_melt"] as const;
export type TeamMethod = typeof TEAM_METHODS[number];
/** Chip colours from the mockup's --sv-* tokens. */
export const METHOD_COLORS: Record<TeamMethod, string> = {
  hand: "#a65a00", snowblower: "#8a5a2b", atv: "#0e7c86", plow: "#2f5fd0", skid: "#6d28d9", ice_melt: "#5b6470",
};
export const TEAM_COLORS = ["#2f5fd0", "#2f8f4e", "#d4571c", "#b8860b", "#7c3aed", "#0e7c86", "#5b6470"] as const;
export const SUB_HANDLES = ["Snow shoveling", "Plowing", "Skid loader", "Ice melt", "Landscape install", "Irrigation", "Tree work"] as const;

export type InsuranceStatus = "missing" | "expired" | "expiring" | "valid";
export interface SubcontractorRow {
  id: string; companyId: string; name: string; contactName: string | null; phone: string | null; email: string | null;
  handles: string[]; hasAppLogin: boolean; userId: string | null; coiExpiresOn: string | null; coiFilePath: string | null;
  isActive: boolean; notes: string | null; createdAt?: string; updatedAt?: string; insuranceStatus: InsuranceStatus;
  equipment: { id: string; name: string; seasonId: string }[]; teams: { id: string; name: string; seasonId: string }[];
}
export interface SnowTeamRef { id: string; name: string; color: string | null; leaderPersonId: string | null }
export interface SnowPerson {
  id: string; companyId: string; name: string; phone: string | null; roles: PersonRole[]; userId: string | null; isActive: boolean;
  team: SnowTeamRef | null;
}
export type TeamEquipmentOwnership = "owned" | "rental" | "subcontractor";
export interface SnowTeamEquipment {
  id: string; equipmentId: string | null; seasonEquipmentId: string | null; name: string; snowRole: SnowRole | null; status: string;
  ownership: TeamEquipmentOwnership; rentalTo: string | null;
  year?: number | null; make?: string | null; model?: string | null; licensePlate?: string | null;
}
export const TEAM_WARNING_CODES = [
  "missing_plow_truck", "missing_skid_loader", "missing_atv", "equipment_in_repair", "equipment_out_of_service", "rental_ends_early",
  "insurance_missing", "insurance_expired", "insurance_expiring",
] as const;
export interface SnowTeamWarning { code: string; name?: string }
export interface SnowTeam {
  id: string; companyId: string; seasonId: string; name: string; color: string | null; kind: "crew" | "subcontractor";
  leaderPersonId: string | null; subcontractorId: string | null; methods: TeamMethod[]; sortOrder: number;
  members: SnowPerson[]; equipment: SnowTeamEquipment[];
  subcontractor: { id: string; name: string; hasAppLogin: boolean; coiExpiresOn: string | null; coiFilePath: string | null } | null;
  warnings: SnowTeamWarning[]; propertyCount: number;
}
export interface TeamMember { id: string; name: string; email?: string | null; role?: string | null }

export const subcontractorsKey = (companyId: string | null | undefined) => ["/api/subcontractors", companyId ?? null] as const;
export const snowPeopleKey = (companyId: string | null | undefined, seasonId: string | null | undefined) => ["/api/snow/people", companyId ?? null, seasonId ?? null] as const;
export const snowTeamsKey = (companyId: string | null | undefined, seasonId: string | null | undefined) => ["/api/snow/teams", companyId ?? null, seasonId ?? null] as const;
export const teamMembersKey = (companyId: string | null | undefined) => ["/api/team-members", companyId ?? null] as const;

/** Team, people, subcontractor and season-equipment reads all project the same assignments. */
export function invalidateSnowRoster(qc: Pick<QueryClient, "invalidateQueries">, companyId: string) {
  for (const k of ["/api/snow/teams", "/api/snow/people", "/api/subcontractors", "/api/snow/season-equipment", "/api/snow/plan"]) void qc.invalidateQueries({ queryKey: [k, companyId] });
}

/** "409: {\"message\":\"...\"}" -> "..." */
export function apiErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  const body = raw.replace(/^\d{3}:\s*/, "");
  try { const j = JSON.parse(body); if (j && typeof j.message === "string") return j.message; if (j && typeof j.error === "string") return j.error; } catch { /* plain text */ }
  return body;
}
export const isConflict = (e: unknown) => e instanceof Error && /^409\b/.test(e.message);

/** Where each owned / season equipment item sits this season, from GET teams. */
export function teamAssignments(teams: SnowTeam[] | undefined) {
  const byEquipment = new Map<string, SnowTeam>(), bySeasonEquipment = new Map<string, SnowTeam>();
  for (const t of teams ?? []) for (const e of t.equipment) {
    if (e.equipmentId) byEquipment.set(e.equipmentId, t);
    if (e.seasonEquipmentId) bySeasonEquipment.set(e.seasonEquipmentId, t);
  }
  return { byEquipment, bySeasonEquipment };
}

/** "2027-03-31" -> "03/31/27" */
export const shortDateYear = (d: string | null | undefined) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(2, 4)}` : "");

export interface TeamDraft {
  name: string; color: string; kind: "crew" | "subcontractor"; leaderPersonId: string; subcontractorId: string; methods: TeamMethod[];
  personIds: string[]; equipmentIds: string[]; seasonEquipmentIds: string[];
}
export function teamPayload(d: TeamDraft) {
  const crew = d.kind === "crew";
  const personIds = crew ? Array.from(new Set([...(d.leaderPersonId ? [d.leaderPersonId] : []), ...d.personIds])) : [];
  return {
    name: d.name.trim(), color: d.color || null, kind: d.kind,
    leaderPersonId: crew ? d.leaderPersonId || null : null, subcontractorId: crew ? null : d.subcontractorId || null,
    methods: TEAM_METHODS.filter(m => d.methods.includes(m)), personIds,
    equipmentIds: d.equipmentIds, seasonEquipmentIds: d.seasonEquipmentIds,
  };
}

/* ---- Leader replacements: taking another crew's leader needs a new leader for that crew in the same save ---- */
export interface LeaderReplacement { teamId: string; personId: string }
type PersonLike = Pick<SnowPerson, "id" | "isActive" | "team">;

/** Target crew's full person set (leader included). Subcontractor teams take no people. */
export const targetPersonIds = (d: Pick<TeamDraft, "kind" | "leaderPersonId" | "personIds">) =>
  new Set(d.kind === "crew" ? [...(d.leaderPersonId ? [d.leaderPersonId] : []), ...d.personIds] : []);

/** Keep an existing assignment visible for removal even after its owner clears the snow role. */
export function teamEquipmentChoices<T extends Pick<SnowEquipmentItem, "id" | "snowRole">>(items: T[], existingIds: string[]): T[] {
  return items.filter(item => !!item.snowRole || existingIds.includes(item.id));
}

/** Other crews whose current leader the draft takes. */
export function displacedLeaderTeams(d: Pick<TeamDraft, "kind" | "leaderPersonId" | "personIds">, editingId: string | null, people: PersonLike[]): SnowTeamRef[] {
  const target = targetPersonIds(d);
  const out = new Map<string, SnowTeamRef>();
  for (const p of people) if (target.has(p.id) && p.team && p.team.id !== editingId && p.team.leaderPersonId === p.id) out.set(p.team.id, p.team);
  return [...out.values()];
}

/** Active people who can lead `teamId` after the save: not joining the target, not picked for another crew,
    and not leading an unrelated crew (the edited team's own former leader is fine — they're leaving it). */
export function replacementCandidates<P extends PersonLike>(teamId: string, d: Pick<TeamDraft, "kind" | "leaderPersonId" | "personIds">, editingId: string | null, people: P[], picks: Record<string, string>): P[] {
  const target = targetPersonIds(d);
  const affected = new Set(displacedLeaderTeams(d, editingId, people).map(t => t.id));
  const taken = new Set(Object.entries(picks).filter(([k]) => k !== teamId && affected.has(k)).map(([, v]) => v));
  return people.filter(p => p.isActive && !target.has(p.id) && !taken.has(p.id)
    && !(p.team && p.team.id !== editingId && p.team.id !== teamId && p.team.leaderPersonId === p.id));
}

/** Only currently affected crews with a still-valid pick. */
export function leaderReplacementsPayload(d: Pick<TeamDraft, "kind" | "leaderPersonId" | "personIds">, editingId: string | null, people: PersonLike[], picks: Record<string, string>): LeaderReplacement[] {
  const out: LeaderReplacement[] = [];
  for (const tm of displacedLeaderTeams(d, editingId, people)) {
    const pid = picks[tm.id];
    if (pid && replacementCandidates(tm.id, d, editingId, people, picks).some(p => p.id === pid)) out.push({ teamId: tm.id, personId: pid });
  }
  return out;
}
