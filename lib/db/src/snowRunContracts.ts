import { z } from "zod/v4";
import { SNOW_METHODS } from "./snowRosterContracts";
import type { SnowMethod, SnowPlanProperty } from "./snowPlanContracts";

export const STORM_TIMINGS = ["overnight", "daytime", "weekend"] as const;
export type StormTiming = typeof STORM_TIMINGS[number];
export const stormDepth = z.number().finite().min(0).max(999.9).multipleOf(0.1);
export const stormTiming = z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(STORM_TIMINGS).optional());
export const runStopAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("arrive") }).strict(),
  z.object({ action: z.literal("leave") }).strict(),
  z.object({ action: z.literal("times"), arrivedAt: z.iso.datetime({ offset: true }), leftAt: z.iso.datetime({ offset: true }) }).strict()
    .refine(v => Date.parse(v.leftAt) >= Date.parse(v.arrivedAt), "Leave time must follow arrival"),
  z.object({ action: z.literal("skip"), reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ action: z.literal("move"), toTeamId: z.string().min(1) }).strict(),
  z.object({ action: z.literal("up") }).strict(),
  z.object({ action: z.literal("ice"), lbs: z.number().finite().min(0).max(100000) }).strict(),
]);
export const oneOffStopInput = z.object({
  customerId: z.string().min(1), teamId: z.string().min(1),
  method: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(SNOW_METHODS).optional()), reason: z.string().trim().min(1).max(2000),
  addAnyway: z.boolean().optional(),
}).strict().refine(v => v.addAnyway || v.method, "A method is required");
export const METHOD_SERVICES: Record<SnowMethod, string> = {
  hand: "Hand Shovel", snowblower: "Snowblower", atv: "ATV", plow: "Plow", skid: "Skid Loader", ice_melt: "Ice Melt",
};
export interface RunCandidate {
  customerId: string; methods: SnowMethod[]; unclearTrigger: boolean;
  scopeNotes: Partial<Record<SnowMethod, string | null>>;
  priorityTag: string | null; siteNotes: string | null;
}
export function triggeredMethods(needs: Pick<SnowPlanProperty["needs"][number], "method" | "effectiveTrigger">[], depth: number) {
  const snow = needs.filter(n => n.method !== "ice_melt");
  const triggered = snow.filter(n => n.effectiveTrigger == null || n.effectiveTrigger <= depth);
  const methods = triggered.map(n => n.method);
  if (needs.some(n => n.method === "ice_melt") && (triggered.length || !snow.length)) methods.push("ice_melt");
  return { methods, unclearTrigger: triggered.some(n => n.effectiveTrigger == null) };
}
/** Shared by preview and writes. Stable ties retain the saved route order. */
export function planRunSheet(properties: SnowPlanProperty[], order: { customerId: string }[], teamId: string, depth: number, timing: StormTiming) {
  const rank = (p: SnowPlanProperty) => timing === "weekend" ? (p.settings.priorityTag === "open_by_7am" ? 1 : 0)
    : p.settings.priorityTag === (timing === "overnight" ? "open_by_7am" : "daytime_traffic") ? 0 : 1;
  const ordered = order.flatMap(s => properties.filter(p => p.id === s.customerId))
    .map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i);
  const stops: RunCandidate[] = [], belowTrigger: RunCandidate[] = [];
  for (const { p } of ordered) {
    const needs = p.needs.filter(n => n.teamId === teamId && n.validTeam);
    if (!needs.length) continue;
    const result = triggeredMethods(needs, depth);
    const candidate = { customerId: p.id, ...result, scopeNotes: Object.fromEntries(needs.map(n => [n.method, n.scopeNote])),
      priorityTag: p.settings.priorityTag, siteNotes: p.settings.notes };
    (result.methods.length ? stops : belowTrigger).push(result.methods.length ? candidate : { ...candidate, methods: needs.map(n => n.method) });
  }
  return { stops, belowTrigger };
}
export function canMoveRunStop(methods: string[], teamMethods: string[]) {
  return methods.every(m => m === "ice_melt" || teamMethods.includes(m));
}
export function additiveMethods(existing: string[], incoming: string[]) {
  return [...new Set([...existing, ...incoming])];
}
export function runImpactTotals(stops: { methods: string[]; status: string; arrivedAt: Date | string | null; leftAt: Date | string | null; iceMeltLbs: string | number | null }[]) {
  const hours = stops.reduce((sum, s) => sum + (s.status === "done" && s.arrivedAt && s.leftAt
    ? Math.max(0, +new Date(s.leftAt) - +new Date(s.arrivedAt)) / 3600000 : 0), 0);
  const ice = stops.filter(s => s.iceMeltLbs != null);
  return { serviceTypes: [...new Set(stops.flatMap(s => s.methods.map(m => METHOD_SERVICES[m as SnowMethod])))],
    laborHours: String(Math.round(hours * 100) / 100),
    materialUsed: ice.length ? `${ice.reduce((sum, s) => sum + Number(s.iceMeltLbs), 0)} lbs` : null };
}
export function runStopsComplete(stops: { status: string }[]) {
  return stops.every(s => s.status === "done" || s.status === "skipped");
}
