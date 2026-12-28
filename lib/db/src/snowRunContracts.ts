import { z } from "zod/v4";
import { SNOW_METHODS } from "./snowRosterContracts";
import type { SnowMethod, SnowPlanProperty } from "./snowPlanContracts";

export const STORM_TIMINGS = ["overnight", "daytime", "weekend"] as const;
export type StormTiming = typeof STORM_TIMINGS[number];
export const STORM_ENTRY_MODES = ["run_sheets", "log"] as const;
export type StormEntryMode = typeof STORM_ENTRY_MODES[number];
export const OUR_CREW_TEAM_ID = "our_crew";
export const stormDepth = z.number().finite().min(0).max(999.9).multipleOf(0.1);
export const stormTiming = z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(STORM_TIMINGS).optional());
export const stormEntryMode = z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(STORM_ENTRY_MODES).optional());
const unique = (values: string[]) => new Set(values).size === values.length;
/** One ticked service when adding a stop. People defaults to 1 in the writer. */
export const stopServiceInput = z.object({
  method: z.enum(SNOW_METHODS),
  people: z.number().int().min(1).max(99).optional(),
  hours: z.number().finite().min(0).max(99).optional(),
}).strict();
export const runStopAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("services"), methods: z.array(z.enum(SNOW_METHODS)).min(1).max(6).refine(unique, "Services cannot repeat") }).strict(),
  z.object({ action: z.literal("remove") }).strict(),
  z.object({ action: z.literal("arrive") }).strict(),
  z.object({ action: z.literal("leave") }).strict(),
  z.object({ action: z.literal("times"), arrivedAt: z.iso.datetime({ offset: true }), leftAt: z.iso.datetime({ offset: true }) }).strict()
    .refine(v => Date.parse(v.leftAt) >= Date.parse(v.arrivedAt), "Leave time must follow arrival"),
  z.object({ action: z.literal("skip"), reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ action: z.literal("move"), toTeamId: z.string().min(1).nullable() }).strict(),
  z.object({ action: z.literal("up") }).strict(),
  z.object({ action: z.literal("ice"), lbs: z.number().finite().min(0).max(100000) }).strict(),
  z.object({ action: z.literal("work"), method: z.enum(SNOW_METHODS), people: z.number().int().min(1).max(99), hours: z.number().finite().min(0).max(99) }).strict(),
]);
export const oneOffStopInput = z.object({
  customerId: z.string().min(1),
  teamId: z.preprocess(v => v === "" ? null : v, z.string().min(1).nullable().optional()),
  method: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(SNOW_METHODS).optional()),
  reason: z.preprocess(v => typeof v === "string" && !v.trim() ? undefined : v, z.string().trim().min(1).max(2000).optional()),
  addAnyway: z.boolean().optional(),
  services: z.array(stopServiceInput).min(1).max(6).refine(v => unique(v.map(s => s.method)), "Services cannot repeat").optional(),
  iceMeltLbs: z.number().finite().min(0).max(100000).optional(),
}).strict()
  .refine(v => v.addAnyway || v.method || v.services, "A method is required")
  .refine(v => !(v.method && v.services), "Send either method or services")
  .refine(v => !v.addAnyway || (!v.services && v.iceMeltLbs === undefined), "Add anyway takes no services or pounds")
  .refine(v => v.iceMeltLbs === undefined || !!v.services?.some(s => s.method === "ice_melt"), "Pounds require the ice melt service");
export const METHOD_SERVICES: Record<SnowMethod, string> = {
  hand: "Hand Shovel", snowblower: "Snowblower", atv: "ATV", plow: "Plow", skid: "Skid Loader", ice_melt: "Ice Melt",
};
const METHOD_SHORT: Record<SnowMethod, string> = {
  hand: "Hand", snowblower: "Snowblower", atv: "ATV", plow: "Plow", skid: "Skid", ice_melt: "Ice melt",
};
export interface ServiceRecordStop {
  methods: readonly string[];
  work?: readonly { method: string; hours: number | string }[];
  iceMeltLbs?: number | string | null;
}
/** A service is recorded once it has hours; ice melt is also recorded by pounds alone. */
export function isServiceRecorded(stop: Omit<ServiceRecordStop, "methods">, method: string) {
  if (stop.work?.some(w => w.method === method && Number(w.hours) > 0)) return true;
  return method === "ice_melt" && Number(stop.iceMeltLbs ?? 0) > 0;
}
/** Services that would silently drop off the bill. Shared by server and client. */
export function unrecordedServices<T extends ServiceRecordStop>(stop: T): T["methods"][number][] {
  return stop.methods.filter(m => !isServiceRecorded(stop, m));
}
export function computeSuggestedHours(arrivedAt: Date | string | null, leftAt: Date | string | null, workCount: number): number | null {
  if (workCount > 0 || !arrivedAt || !leftAt) return null;
  const raw = Math.max(0, (+new Date(leftAt) - +new Date(arrivedAt)) / 3600000);
  return Math.round(raw * 4) / 4;
}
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
export interface StopWorkSummary { method: SnowMethod; people: number; hours: number | string }
function fmtWorkHours(h: number | string): string {
  const n = Number(h);
  if (!Number.isFinite(n)) return String(h);
  return String(Math.round(n * 100) / 100);
}
export function runImpactTotals(
  stops: { methods: string[]; status: string; arrivedAt: Date | string | null; leftAt: Date | string | null; iceMeltLbs: string | number | null; work?: StopWorkSummary[] }[],
) {
  const workRows = stops.flatMap(s => s.work ?? []);
  const hours = stops.reduce((sum, s) => sum + (s.status === "done" && s.arrivedAt && s.leftAt
    ? Math.max(0, +new Date(s.leftAt) - +new Date(s.arrivedAt)) / 3600000 : 0), 0);
  const ice = stops.filter(s => s.iceMeltLbs != null);
  const totalIce = ice.reduce((sum, s) => sum + Number(s.iceMeltLbs), 0);
  const serviceTypes = [...new Set([
    ...stops.flatMap(s => s.methods.map(m => METHOD_SERVICES[m as SnowMethod])),
    ...workRows.map(w => METHOD_SERVICES[w.method]),
    ...(totalIce > 0 ? [METHOD_SERVICES.ice_melt] : []),
  ])];
  const laborHours = workRows.length
    ? workRows.map(w => `${METHOD_SHORT[w.method]} ${w.people > 1 ? `${w.people}\u00d7` : ""}${fmtWorkHours(w.hours)} hr`).join(", ")
    : String(Math.round(hours * 100) / 100);
  const materialUsed = workRows.length
    ? (totalIce > 0 ? `Ice melt ${Math.round(totalIce * 100) / 100} lb` : null)
    : (ice.length ? `${totalIce} lbs` : null);
  return { serviceTypes, laborHours, materialUsed };
}
export function runStopsComplete(stops: { status: string }[]) {
  return stops.every(s => s.status === "done" || s.status === "skipped");
}
