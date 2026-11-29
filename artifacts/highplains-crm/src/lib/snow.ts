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

export type SnowRailKey = "events" | "plan" | "teams" | "people" | "equipment";
export const SNOW_FIXED = ["plan", "teams", "people", "equipment"] as const;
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
}
export function seasonEquipmentPayload(d: SeasonEquipmentDraft) {
  const rental = d.ownership === "rental";
  return {
    name: d.name.trim(), makeModel: blank(d.makeModel), snowRole: d.snowRole, ownership: d.ownership,
    rentalVendor: rental ? blank(d.rentalVendor) : null, rentalRate: rental ? blank(d.rentalRate) : null,
    rentalFrom: rental ? blank(d.rentalFrom) : null, rentalTo: rental ? blank(d.rentalTo) : null,
    subcontractorId: null,
  };
}
