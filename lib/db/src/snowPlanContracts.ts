import { z } from "zod/v4";
import { SNOW_METHODS, snowDate } from "./snowRosterContracts";
import type { CustomerDocumentDto } from "./customerDocumentContracts";

export type SnowMethod = typeof SNOW_METHODS[number];
const blankText = z.string().trim().max(10000).transform(v => v || null).nullable().optional();
export const snowNeedInput = z.object({
  method: z.enum(SNOW_METHODS),
  teamId: z.preprocess(v => v === "" ? null : v, z.string().min(1).nullable().optional()),
  triggerOverrideInches: z.preprocess(v => v === "" ? null : v, z.number().min(0).max(999.9).multipleOf(0.1).nullable().optional()),
  overrideReason: blankText, scopeNote: blankText,
}).strict().superRefine((v, ctx) => {
  if ((v.triggerOverrideInches != null) !== !!v.overrideReason)
    ctx.addIssue({ code: "custom", message: "An override requires a depth and a reason", path: ["overrideReason"] });
  if (v.method === "ice_melt" && v.triggerOverrideInches != null)
    ctx.addIssue({ code: "custom", message: "Ice melt runs with another method, not at a depth", path: ["triggerOverrideInches"] });
});
export const snowNeedsInput = z.object({ needs: z.array(snowNeedInput).max(30) }).strict().superRefine(({ needs }, ctx) => {
  for (const method of SNOW_METHODS) {
    const rows = needs.filter(n => n.method === method);
    const assigned = rows.filter(n => n.teamId);
    if (new Set(assigned.map(n => n.teamId)).size !== assigned.length)
      ctx.addIssue({ code: "custom", message: "A team can only be listed once for each service." });
    if (rows.length > 1 && rows.some(n => !n.teamId))
      ctx.addIssue({ code: "custom", message: "Pick a team or remove the empty row." });
    if (rows.some(n => (n.triggerOverrideInches ?? null) !== (rows[0].triggerOverrideInches ?? null)
      || (n.overrideReason ?? null) !== (rows[0].overrideReason ?? null)))
      ctx.addIssue({ code: "custom", message: "All teams on one service share the same trigger." });
  }
});
export const snowSitePatch = z.object({
  priorityTag: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(["open_by_7am", "daytime_traffic"]).optional()),
  mapRequestedOn: snowDate, notes: blankText,
}).strict();
export type SnowNeedInput = z.infer<typeof snowNeedInput>;
export const METHOD_AREAS: Record<SnowMethod, string[]> = {
  hand: ["snow_walks"], snowblower: ["snow_walks"], atv: ["snow_walks"],
  plow: ["snow_drives", "snow_alleys"], skid: ["snow_drives", "snow_alleys"], ice_melt: ["ice_melt"],
};
export function contractDepth(method: SnowMethod, term: { snowWalksInches: number | null; snowDrivesInches: number | null }) {
  return method === "ice_melt" ? null : ["hand", "snowblower", "atv"].includes(method) ? term.snowWalksInches : term.snowDrivesInches;
}
export function effectiveTrigger(need: { method: SnowMethod; triggerOverrideInches?: number | null }, term: { snowWalksInches: number | null; snowDrivesInches: number | null }) {
  return need.method === "ice_melt" ? null : need.triggerOverrideInches ?? contractDepth(need.method, term);
}
export function coverageMismatches(areas: string[], methods: SnowMethod[]) {
  return {
    uncoveredMethods: methods.filter(m => !METHOD_AREAS[m].some(a => areas.includes(a))),
    missingAreas: areas.filter(a => {
      if (!Object.values(METHOD_AREAS).some(keys => keys.includes(a))) return false;
      if (a === "ice_melt") return methods.length === 0;
      return !methods.some(m => METHOD_AREAS[m].includes(a));
    }),
  };
}
export interface SnowPlanNeed {
  id: string; method: SnowMethod; teamId: string | null; triggerOverrideInches: number | null;
  overrideReason: string | null; scopeNote: string | null; effectiveTrigger: number | null; validTeam: boolean;
}
export type SnowPlanIssueCode = "missing_team" | "triggers" | "map" | "coverage";
export interface SnowPlanProperty {
  id: string; name: string; street: string; city: string;
  contract: { agreementId: string; termId: string; label: string; snowTriggers: string | null; snowWalksInches: number | null; snowDrivesInches: number | null };
  areas: string[]; needs: SnowPlanNeed[];
  settings: { priorityTag: "open_by_7am" | "daytime_traffic" | null; mapRequestedOn: string | null; notes: string | null };
  hasSnowMap: boolean; snowMapDocuments: CustomerDocumentDto[]; issues: { code: SnowPlanIssueCode; reason: string | null }[];
}
export interface SnowPlanReadiness {
  assignedNeeds: number; totalNeeds: number; missingTeam: number; triggers: number; map: number; equipment: number;
}
