import { and, eq, inArray } from "drizzle-orm";
import { customers, snowPlanNeeds, snowSiteSettings, snowTeamStops, snowTeams } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { lockSnowCompany, requireSnowSeason, SnowError } from "./snowTeams";
import { snowPlanCoverage } from "./snowPlanRead";
import type { SnowNeedInput } from "../../../../lib/db/src/snowPlanContracts";

const needScope = (company: string, season: string, customer?: string) => and(eq(snowPlanNeeds.companyId, company),
  eq(snowPlanNeeds.seasonId, season), customer ? eq(snowPlanNeeds.customerId, customer) : undefined);
/** Sole membership writer. Caller holds the same company lock used by roster edits.
 * Existing stops keep their order; gaining a first need appends, losing the last removes.
 */
export async function reconcileTeamStops(tx: AppTransaction, companyId: string, seasonId: string, customerId: string) {
  const teams = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId)));
  const needs = await tx.select().from(snowPlanNeeds).where(needScope(companyId, seasonId, customerId));
  const wanted = new Set(needs.flatMap(n => n.teamId ? [n.teamId] : []));
  for (const team of teams) {
    const scope = and(eq(snowTeamStops.companyId, companyId), eq(snowTeamStops.teamId, team.id));
    const stops = await tx.select().from(snowTeamStops).where(scope);
    const exists = stops.some(s => s.customerId === customerId);
    if (wanted.has(team.id) && !exists) await tx.insert(snowTeamStops).values({
      companyId, teamId: team.id, customerId, sortOrder: Math.max(-1, ...stops.map(s => s.sortOrder)) + 1,
    });
    if (!wanted.has(team.id) && exists) await tx.delete(snowTeamStops).where(and(scope, eq(snowTeamStops.customerId, customerId)));
  }
}
async function requireCovered(tx: AppTransaction, companyId: string, seasonId: string, customerId: string) {
  const coverage = await snowPlanCoverage(tx, companyId, seasonId);
  if (!coverage.properties.some(p => p.property.id === customerId)) throw new SnowError(404, "Property has no contract snow coverage on the planning date");
}
export async function validateNeedTeams(tx: AppTransaction, companyId: string, seasonId: string, needs: SnowNeedInput[]) {
  const teams = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId)));
  for (const need of needs) if (need.teamId) {
    const team = teams.find(t => t.id === need.teamId);
    if (!team) throw new SnowError(409, "Team does not belong to this company and season");
    if (!team.methods.includes(need.method)) throw new SnowError(409, `This team does not run ${need.method}. Choose a team that runs that method.`);
  }
}
async function replaceNeeds(tx: AppTransaction, companyId: string, seasonId: string, customerId: string, needs: SnowNeedInput[]) {
  await validateNeedTeams(tx, companyId, seasonId, needs);
  const old = await tx.select().from(snowPlanNeeds).where(needScope(companyId, seasonId, customerId))
    .orderBy(snowPlanNeeds.createdAt, snowPlanNeeds.id);
  const remaining = new Set(old);
  const matches = needs.map(n => {
    const exact = [...remaining].find(o => o.method === n.method && o.teamId === (n.teamId ?? null));
    if (exact) remaining.delete(exact);
    return exact;
  });
  needs.forEach((n, i) => {
    if (matches[i]) return;
    const current = [...remaining].find(o => o.method === n.method);
    if (current) { matches[i] = current; remaining.delete(current); }
  });
  // Exact destinations are reserved first; leftover destinations cannot collide
  // with retained rows. Remove unmatched rows before updating or inserting.
  const removed = [...remaining].map(n => n.id);
  if (removed.length) await tx.delete(snowPlanNeeds).where(and(needScope(companyId, seasonId, customerId), inArray(snowPlanNeeds.id, removed)));
  for (const [i, n] of needs.entries()) {
    const values = { teamId: n.teamId ?? null, triggerOverrideInches: n.triggerOverrideInches ?? null,
      overrideReason: n.overrideReason ?? null, scopeNote: n.scopeNote ?? null, updatedAt: new Date() };
    const current = matches[i];
    if (current) await tx.update(snowPlanNeeds).set(values).where(and(needScope(companyId, seasonId, customerId), eq(snowPlanNeeds.id, current.id)));
    else await tx.insert(snowPlanNeeds).values({ ...values, companyId, seasonId, customerId, method: n.method });
  }
  await reconcileTeamStops(tx, companyId, seasonId, customerId);
}
export async function savePropertyNeeds(companyId: string, seasonId: string, customerId: string, needs: SnowNeedInput[]) {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireCovered(tx, companyId, seasonId, customerId);
    await replaceNeeds(tx, companyId, seasonId, customerId, needs);
  });
}
export async function assignSnowNeed(companyId: string, id: string, teamId: string | null) {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const [need] = await tx.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, companyId), eq(snowPlanNeeds.id, id)));
    if (!need) throw new SnowError(404, "Snow need not found");
    await requireCovered(tx, companyId, need.seasonId, need.customerId);
    await validateNeedTeams(tx, companyId, need.seasonId, [{ method: need.method, teamId }]);
    const siblings = await tx.select().from(snowPlanNeeds).where(needScope(companyId, need.seasonId, need.customerId));
    if (siblings.some(n => n.id !== id && n.method === need.method && (n.teamId === teamId || teamId === null)))
      throw new SnowError(409, teamId ? "That team already does this service here." : "Pick a team or remove the empty row.");
    await tx.update(snowPlanNeeds).set({ teamId, updatedAt: new Date() }).where(and(eq(snowPlanNeeds.companyId, companyId), eq(snowPlanNeeds.id, id)));
    await reconcileTeamStops(tx, companyId, need.seasonId, need.customerId);
  });
}
export function exactStopSet(current: string[], sent: string[]) {
  return current.length === sent.length && new Set(sent).size === sent.length && current.every(id => sent.includes(id));
}
export async function reorderSnowStops(companyId: string, teamId: string, customerIds: string[]) {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const [team] = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.id, teamId)));
    if (!team) throw new SnowError(404, "Team not found");
    await requireSnowSeason(tx, companyId, team.seasonId);
    const scope = and(eq(snowTeamStops.companyId, companyId), eq(snowTeamStops.teamId, teamId));
    const stops = await tx.select().from(snowTeamStops).where(scope);
    if (!exactStopSet(stops.map(s => s.customerId), customerIds)) throw new SnowError(409, "Send exactly the team's current stops. Reload and try again.");
    for (const [sortOrder, customerId] of customerIds.entries())
      await tx.update(snowTeamStops).set({ sortOrder }).where(and(scope, eq(snowTeamStops.customerId, customerId)));
  });
}
export async function saveSnowSite(companyId: string, customerId: string, changes: {
  priorityTag?: "open_by_7am" | "daytime_traffic" | null; mapRequestedOn?: string | null; notes?: string | null;
}) {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const [property] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
    if (!property) throw new SnowError(404, "Property not found");
    const values = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    await tx.insert(snowSiteSettings).values({ companyId, customerId, ...values })
      .onConflictDoUpdate({ target: [snowSiteSettings.companyId, snowSiteSettings.customerId], set: { ...values, updatedAt: new Date() } });
  });
}
export async function copySnowPlan(companyId: string, seasonId: string, from: string) {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const target = await requireSnowSeason(tx, companyId, seasonId), source = await requireSnowSeason(tx, companyId, from);
    if (source.startDate! >= target.startDate!) throw new SnowError(409, "Copy from an earlier season");
    if ((await tx.select({ id: snowPlanNeeds.id }).from(snowPlanNeeds).where(needScope(companyId, seasonId))).length)
      throw new SnowError(409, "Copy is only available for a season without needs");
    const covered = await snowPlanCoverage(tx, companyId, seasonId);
    const sourceNeeds = await tx.select().from(snowPlanNeeds).where(needScope(companyId, from))
      .orderBy(snowPlanNeeds.createdAt, snowPlanNeeds.id);
    const teams = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), inArray(snowTeams.seasonId, [from, seasonId])));
    const mapped = new Map<string, string>();
    for (const old of teams.filter(t => t.seasonId === from)) {
      const matches = teams.filter(t => t.seasonId === seasonId && t.name === old.name);
      if (matches.length > 1) throw new SnowError(409, "Team names must be unambiguous before copying the plan");
      if (matches[0]) mapped.set(old.id, matches[0].id);
    }
    for (const { property } of covered.properties) {
      const needs = sourceNeeds.filter(n => n.customerId === property.id).map(n => ({
        method: n.method, teamId: n.teamId ? mapped.get(n.teamId) ?? null : null,
        triggerOverrideInches: n.triggerOverrideInches, overrideReason: n.overrideReason, scopeNote: n.scopeNote,
      }));
      const seen = new Set<string>();
      const deduped = needs.filter(n => {
        // An assigned row supersedes any blank row for the same service.
        if (!n.teamId && needs.some(other => other.method === n.method && other.teamId)) return false;
        const key = JSON.stringify([n.method, n.teamId]);
        if (seen.has(key)) return false;
        seen.add(key); return true;
      });
      if (deduped.length) await replaceNeeds(tx, companyId, seasonId, property.id, deduped);
    }
    const oldStops = await tx.select().from(snowTeamStops).where(eq(snowTeamStops.companyId, companyId))
      .orderBy(snowTeamStops.sortOrder, snowTeamStops.customerId);
    for (const [oldTeam, newTeam] of mapped) {
      const scope = and(eq(snowTeamStops.companyId, companyId), eq(snowTeamStops.teamId, newTeam));
      const current = await tx.select().from(snowTeamStops).where(scope);
      const ordered = oldStops.filter(s => s.teamId === oldTeam && current.some(c => c.customerId === s.customerId));
      const ids = [...ordered.map(s => s.customerId), ...current.filter(c => !ordered.some(s => s.customerId === c.customerId)).map(c => c.customerId)];
      for (const [sortOrder, customerId] of ids.entries())
        await tx.update(snowTeamStops).set({ sortOrder }).where(and(scope, eq(snowTeamStops.customerId, customerId)));
    }
  });
}
